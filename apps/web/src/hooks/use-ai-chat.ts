'use client';

import { useChat } from '@ai-sdk/react';
import type { AiUsageWindows, AiWindowRef } from '@studiq/server/lib/limit-windows';
import { useQueryClient } from '@tanstack/react-query';
import { DefaultChatTransport, type UIMessage } from 'ai';
import { useCallback, useMemo } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiQuery } from '@/hooks/use-api';
import { parseAiChatError, type AiChatError } from '@/lib/ai-chat-error';
import { apiUploadFile } from '@/lib/api';
import { resetChat } from '@/lib/ai-chat-reset';
import type { StoredAiKey } from '@/lib/ai-byok';
import { materialFileName, materialPartText } from '@/lib/ai-material';
import { notesFromToolOutput } from '@/lib/ai-notes';
import { questionsFromToolOutput } from '@/lib/ai-questions';
import { aiKeys } from '@/lib/query-keys';
import { countOf, isRecord, recordsOf } from '@/lib/unknown-value';

interface ChatPart {
  type: string;
  text?: string;
  toolCallId?: string;
  state?: string;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
}

interface UiMessageRaw {
  id: string;
  role: string;
  content?: string;
  parts?: ChatPart[];
}

/**
 * One `UIMessage` part in the loose shape the transcript mapper works with: the
 * mapper switches on `part.type` and reads the fields that belong to that kind.
 * Dynamic tool parts are folded into the `tool-<name>` type so both spellings
 * take the same branch.
 */
function toChatPart(part: UIMessage['parts'][number]): ChatPart {
  const rawType: unknown = Reflect.get(part, 'type');
  const type = typeof rawType === 'string' ? rawType : '';

  let resolvedType = type;
  if (type === 'dynamic-tool') {
    const toolName: unknown = Reflect.get(part, 'toolName');
    resolvedType = `tool-${typeof toolName === 'string' ? toolName : ''}`;
  }

  // The per-part fields are read as `unknown`: the SDK types this as a union of
  // per-tool shapes, so only the value itself says which fields are present.
  const chatPart: ChatPart = { type: resolvedType };

  const text: unknown = Reflect.get(part, 'text');
  if (typeof text === 'string') chatPart.text = text;

  const toolCallId: unknown = Reflect.get(part, 'toolCallId');
  if (typeof toolCallId === 'string') chatPart.toolCallId = toolCallId;

  const state: unknown = Reflect.get(part, 'state');
  if (typeof state === 'string') chatPart.state = state;

  const input: unknown = Reflect.get(part, 'input');
  if (isRecord(input)) chatPart.input = input;

  const output: unknown = Reflect.get(part, 'output');
  if (isRecord(output)) chatPart.output = output;

  return chatPart;
}

function toUiMessageRaw(message: UIMessage): UiMessageRaw {
  return {
    id: message.id,
    role: message.role,
    parts: message.parts.map(toChatPart),
  };
}

export interface QuestionData {
  id: string;
  question: string;
  options?: { label: string; value: string }[];
  answered?: boolean;
}

/** The `ask_user` tool output as a question card, when it carries one. */
function toQuestionData(value: unknown): QuestionData | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.question !== 'string') {
    return undefined;
  }

  const question: QuestionData = { id: value.id, question: value.question };

  const options: { label: string; value: string }[] = [];
  for (const option of recordsOf(value.options)) {
    if (typeof option.label === 'string' && typeof option.value === 'string') {
      options.push({ label: option.label, value: option.value });
    }
  }
  if (options.length > 0) question.options = options;

  if (typeof value.answered === 'boolean') question.answered = value.answered;

  return question;
}

/** What an assistant message can carry besides text; the renderer switches on it. */
export type ChatResultType = 'flashcards' | 'notes' | 'questions';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool_call';
  content: string;
  result?: {
    type: ChatResultType;
    data: unknown;
    deckName?: string;
    count?: number;
    readOnly?: boolean;
  };
  status: 'sending' | 'streaming' | 'complete' | 'error' | 'running';
  error?: string;
  file?: { name: string; mimeType: string; data: string };
  question?: QuestionData;
  toolName?: string;
  label?: string;
  args?: unknown;
  toolResult?: unknown;
}

export interface UsageInfo {
  /** The effective primary plan, or `null` when the caller holds none. */
  plan: string | null;
  /** The limit this reading is about; the copy is selected by this key. */
  limitKey: string;
  /** The window that bounds this caller first, or `null` when all are unlimited. */
  binding: AiWindowRef | null;
  member: AiUsageWindows;
  pool: (AiUsageWindows & { poolId: string }) | null;
}

export interface UseAiChatReturn {
  messages: ChatMessage[];
  usage: UsageInfo | null;
  isStreaming: boolean;
  sendMessage: (text: string, file?: File) => Promise<void>;
  sendLocalResponse: (userText: string, assistantText: string) => void;
  clearChat: () => void;
  abort: () => void;
  /** The last failed send's code and, for a usage refusal, its window. */
  error: AiChatError | null;
  /** `true` whenever the last send failed, including errors without a parseable code. */
  hasError: boolean;
  clearError: () => void;
  /** Dismiss the error and re-send the last user message. */
  retry: () => void;
}

function toolLabel(toolName: string): string {
  const labels: Record<string, string> = {
    ask_user: '❓ Asking you a question...',
    fetch_material: '📝 Generating material...',
    webfetch: '🌐 Fetching content...',
    extract_concepts: '🔍 Extracting key concepts...',
    evaluate_quality: '✅ Grading the answer...',
    generate_flashcards: '📇 Generating flashcards...',
    generate_notes: '📝 Writing notes...',
    generate_questions: '❓ Writing questions...',
    list_decks: '📚 Looking up decks...',
    get_deck: '📚 Reading the deck...',
    list_flashcards: '🃏 Looking up flashcards...',
    get_flashcard: '🃏 Reading the flashcard...',
    list_question_banks: '📚 Looking up question banks...',
    list_questions: '❓ Looking up questions...',
    get_question: '❓ Reading the question...',
    reveal_question: '🔑 Revealing the answer...',
    finish: '🏁 Finishing up...',
  };
  return labels[toolName] || `🛠️ Using ${toolName}...`;
}

const TOOL_ERROR_LABELS: Record<string, string> = {
  generate_notes: '❌ The notes could not be written',
  generate_questions: '❌ The questions could not be written',
  list_decks: '❌ The decks could not be read',
  get_deck: '❌ The deck could not be read',
  list_flashcards: '❌ The flashcards could not be read',
  get_flashcard: '❌ The flashcard could not be read',
  list_question_banks: '❌ The question banks could not be read',
  list_questions: '❌ The questions could not be read',
  get_question: '❌ The question could not be read',
  reveal_question: '❌ The answer could not be revealed',
};

function toolErrorLabel(toolName: string): string {
  return TOOL_ERROR_LABELS[toolName] ?? `❌ ${toolName} failed`;
}

function toolResultLabel(toolName: string, output: unknown): string {
  const o = isRecord(output) ? output : undefined;
  switch (toolName) {
    case 'fetch_material':
      return `📝 Generated ${typeof o?.length === 'number' ? o.length : 0} characters of material`;
    case 'webfetch':
      return `🌐 Fetched ${typeof o?.length === 'number' ? o.length : 0} chars`;
    case 'extract_concepts':
      return `🔍 Found ${countOf(o?.terms)} key concepts`;
    case 'evaluate_quality':
      return o?.passed
        ? '✅ Answer graded: correct'
        : `❌ Answer graded: ${typeof o?.verdict === 'string' ? o.verdict : 'not passed'}`;
    case 'generate_flashcards':
      return `📇 Generated ${countOf(o?.flashcards)} flashcards`;
    case 'generate_notes':
      return `📝 Wrote notes with ${countOf(o?.sections)} sections`;
    case 'generate_questions':
      return `❓ Wrote ${countOf(o?.questions)} questions`;
    case 'list_decks':
      return `📚 Found ${countOf(o?.decks)}${o?.hasMore === true ? '+' : ''} decks`;
    case 'get_deck': {
      const deck = isRecord(o?.deck) ? o.deck : undefined;
      return typeof deck?.name === 'string' ? `📚 Read deck: ${deck.name}` : '📚 Read one deck';
    }
    case 'list_flashcards':
      return `🃏 Found ${countOf(o?.flashcards)}${o?.hasMore === true ? '+' : ''} flashcards`;
    case 'get_flashcard':
      return '🃏 Read one flashcard';
    case 'list_question_banks':
      return `📚 Found ${countOf(o?.questionBanks)}${o?.hasMore === true ? '+' : ''} question banks`;
    case 'list_questions':
      return `❓ Found ${countOf(o?.questions)}${o?.hasMore === true ? '+' : ''} questions`;
    case 'get_question':
      return '❓ Read one question';
    case 'reveal_question':
      return '🔑 Revealed the answer';
    default:
      return `🏁 ${toolName} completed`;
  }
}

/**
 * `output-error` (a truncated or rejected call) and a tool's own `{ type: 'error' }` are failures.
 */
function toolCallStatus(state: string, output: unknown): 'running' | 'complete' | 'error' {
  if (state === 'input-streaming' || state === 'input-available') return 'running';
  if (state === 'output-error') return 'error';
  return isRecord(output) && output.type === 'error' ? 'error' : 'complete';
}

export function useAiChat({
  enabled = true,
  byok = null,
}: {
  enabled?: boolean;
  /** The staging credential to send with each request; `null` keeps the paid path. */
  byok?: StoredAiKey | null;
} = {}): UseAiChatReturn {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  // Daily AI token budget (#379) — the server enforces this on
  // `POST /api/v1/ai/chat`; fetch it so `UsageBadge` can render it.
  // `staleTime: 0` + the global `refetchOnWindowFocus` keeps the number fresh
  // after a plan change or a tab focus; streaming completion invalidates it.
  // A BYOK request spends no plan tokens, so it has no counter to read.
  const { data: usageData } = useApiQuery<UsageInfo>({
    queryKey: aiKeys.usage,
    url: '/api/v1/ai/usage',
    staleTime: 0,
    // Usage is resolved per user (and active org); fetching before
    // `/api/v1/auth/me` resolves would cache a 401 as the anonymous entry (#458).
    // A locked page (#375) never chats, so it must not spend a request either.
    enabled: enabled && !!user && !byok,
  });

  const chat = useChat({
    transport: new DefaultChatTransport({
      api: '/api/v1/ai/chat',
      // The staging credential rides with the request only; the server uses it in
      // memory and this client keeps it in `localStorage`, never in a query cache.
      body: () =>
        byok
          ? {
              byok: {
                apiKey: byok.apiKey,
                ...(byok.baseUrl ? { baseUrl: byok.baseUrl } : {}),
                ...(byok.model ? { model: byok.model } : {}),
                ...(byok.reasoningEffort ? { reasoningEffort: byok.reasoningEffort } : {}),
              },
            }
          : {},
    }),
    onFinish: () => {
      // The chat route awaits `trackTokenUsage` before the stream closes, so
      // refetching here reads the post-message totals (#379). The SDK calls
      // `onFinish` from a `finally`, so a rejected send refetches too. A BYOK
      // turn writes no counter.
      if (byok) return;
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
  const {
    sendMessage: sendChatMessage,
    setMessages,
    stop,
    status,
    error: chatError,
    clearError,
    regenerate,
  } = chat;

  // The transcript mapper below works on a loose part shape (`tool-<name>`,
  // optional `text`/`input`/`output`); convert the SDK's typed messages once here.
  const uiMessages = useMemo(() => chat.messages.map(toUiMessageRaw), [chat.messages]);

  const messages: ChatMessage[] = useMemo(() => {
    const mapped: ChatMessage[] = [];
    const isStreaming = status === 'streaming';
    const lastMsg = uiMessages[uiMessages.length - 1];
    const isLastAssistant = lastMsg?.role === 'assistant';

    for (const m of uiMessages) {
      if (m.role === 'user') {
        // An attachment travels as a second text part (`materialPartText`): the bubble shows the
        // user's own text and a file chip, not the file's text.
        const texts = (m.parts || []).filter((p) => p.type === 'text').map((p) => p.text || '');
        const fileName = texts.map(materialFileName).find((name) => name !== null);
        const own = texts.find((text) => materialFileName(text) === null) ?? '';
        mapped.push({
          id: m.id,
          role: 'user',
          content: own,
          status: 'complete',
          ...(fileName ? { file: { name: fileName, mimeType: 'text/plain', data: '' } } : {}),
        });
        continue;
      }

      const parts = m.parts || [];
      let pendingCards: Array<Record<string, unknown>> | null = null;
      // The model's own deck name, if it gave one; the block applies the localized default (#1212).
      let pendingDeckName: string | undefined;
      let finalFlashcardsProcessed = false;

      for (const [i, part] of parts.entries()) {
        if (part.type === 'text') {
          const isLast = i === parts.length - 1;
          const isActiveStream = isStreaming && isLastAssistant && m === lastMsg && isLast;
          mapped.push({
            id: `${m.id}-text-${i}`,
            role: 'assistant',
            content: part.text || '',
            status: isActiveStream ? 'streaming' : 'complete',
          });
          continue;
        }

        if (part.type.startsWith('tool-')) {
          const toolName = part.type.slice(5);
          const state = part.state || 'output-available';
          const toolStatus = toolCallStatus(state, part.output);
          // A check that did not pass (`evaluate_quality`) keeps its result label but not the green tick.
          const checkFailed = isRecord(part.output) && part.output.passed === false;
          const input = part.input;

          mapped.push({
            id: part.toolCallId || `${m.id}-tool-${toolName}-${i}`,
            role: 'tool_call',
            content: '',
            toolName,
            label:
              toolStatus === 'running'
                ? toolLabel(toolName)
                : toolStatus === 'error'
                  ? toolErrorLabel(toolName)
                  : toolResultLabel(toolName, part.output),
            args: input,
            toolResult: state === 'output-available' ? part.output : undefined,
            status: checkFailed ? 'error' : toolStatus,
          });

          if (toolName === 'generate_flashcards') {
            if (state === 'output-error') {
              mapped.push({
                id: `${part.toolCallId || `${m.id}-tool-${toolName}-${i}`}-error`,
                role: 'tool_call',
                content: '',
                toolName,
                label: `❌ ${toolName} failed`,
                status: 'error' as const,
              });
              continue;
            }

            const outputMap: Record<string, unknown> | undefined = part.output;
            const inputMap: Record<string, unknown> | undefined = part.input;
            const flashcardArray = recordsOf(outputMap?.flashcards);
            const isComplete = state === 'output-available';

            if (process.env.NODE_ENV !== 'production') {
              console.info('tool-generate-flashcards', {
                state,
                hasOutput: !!outputMap,
                hasInput: !!inputMap,
                outputCards: flashcardArray.length,
                inputCount: inputMap?.count,
              });
            }

            if (isComplete) {
              pendingCards = flashcardArray;
              pendingDeckName =
                typeof outputMap?.deckName === 'string' ? outputMap.deckName : undefined;
            }
          }

          if (state === 'output-available' && toolName === 'generate_questions') {
            if (questionsFromToolOutput(part.output)) {
              mapped.push({
                id: `${m.id}-questions-${i}`,
                role: 'assistant',
                content: '',
                status: 'complete',
                result: { type: 'questions', data: part.output },
              });
            }
          }

          if (state === 'output-available' && toolName === 'generate_notes') {
            const notes = notesFromToolOutput(part.output);
            if (notes) {
              mapped.push({
                id: `${m.id}-notes-${i}`,
                role: 'assistant',
                content: '',
                status: 'complete',
                result: { type: 'notes', data: notes },
              });
            }
          }

          if (state === 'output-available' && toolName === 'ask_user') {
            if (pendingCards && !finalFlashcardsProcessed) {
              mapped.push({
                id: `${m.id}-preview-${i}`,
                role: 'assistant',
                content: '',
                status: 'complete',
                result: {
                  type: 'flashcards',
                  data: pendingCards,
                  deckName: pendingDeckName,
                  count: pendingCards.length,
                  readOnly: true,
                },
              });
              pendingCards = null;
            }
            const outputMap: Record<string, unknown> | undefined = part.output;
            const question = toQuestionData(outputMap?.question);
            if (outputMap?.type === 'question' && question) {
              // The card needs a message of its own: `ChatMessage` hides the `ask_user` call row,
              // so a question attached to it would never render.
              mapped.push({
                id: `${part.toolCallId || `${m.id}-tool-${toolName}-${i}`}-question`,
                role: 'assistant',
                content: '',
                status: 'complete',
                question,
              });
            }
          }

          if (state === 'output-available' && toolName === 'finish') {
            const outputMap: Record<string, unknown> | undefined = part.output;
            if (outputMap?.type === 'flashcards') {
              const cards =
                pendingCards && pendingCards.length > 0
                  ? pendingCards
                  : recordsOf(outputMap.flashcards);
              mapped.push({
                id: `${m.id}-cards-${i}`,
                role: 'assistant',
                content: '',
                status: 'complete',
                result: {
                  type: 'flashcards',
                  data: cards,
                  deckName: pendingDeckName,
                  count: cards.length,
                  readOnly: false,
                },
              });
              finalFlashcardsProcessed = true;
            }
            const text =
              outputMap?.type === 'chat' && typeof outputMap.content === 'string'
                ? outputMap.content
                : '';
            if (text) {
              mapped.push({
                id: `${m.id}-finish-${i}`,
                role: 'assistant',
                content: text,
                status: 'complete',
              });
            }
          }
        }
      }

      if (pendingCards && !finalFlashcardsProcessed) {
        mapped.push({
          id: `${m.id}-buffered-cards`,
          role: 'assistant',
          content: '',
          status: 'complete',
          result: {
            type: 'flashcards',
            data: pendingCards,
            deckName: pendingDeckName,
            count: pendingCards.length,
            readOnly: false,
          },
        });
      }
    }

    return mapped;
  }, [uiMessages, status]);

  const handleSend = useCallback(
    async (text: string, file?: File) => {
      if (!file) {
        await sendChatMessage({ text });
        return;
      }
      // The file is read on the server and dropped: only its text reaches the model, as a second
      // part of the user's message. A file that cannot be read throws before anything is sent.
      const material = await apiUploadFile<{ name: string; content: string }>(
        '/api/v1/ai/material/upload',
        file,
      );
      await sendChatMessage({
        parts: [
          { type: 'text', text },
          { type: 'text', text: materialPartText(material.name, material.content) },
        ],
      });
    },
    [sendChatMessage],
  );

  const sendLocalResponse = useCallback(
    (userText: string, assistantText: string) => {
      const stamp = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setMessages((prev) => [
        ...prev,
        { id: `${stamp}-user`, role: 'user', parts: [{ type: 'text', text: userText }] },
        {
          id: `${stamp}-assistant`,
          role: 'assistant',
          parts: [{ type: 'text', text: assistantText }],
        },
      ]);
    },
    [setMessages],
  );

  const clearChat = useCallback(() => {
    // Aborts an in-flight answer and drops the error state before greeting (#378).
    resetChat({
      status,
      stop: () => void stop(),
      resetMessages: () => setMessages(() => []),
      clearError,
    });
  }, [status, stop, setMessages, clearError]);

  const retry = useCallback(() => {
    // `regenerate()` re-sends the last user message when the failed request
    // produced no assistant message, which is exactly the 429/rate-limit case.
    clearError();
    void regenerate();
  }, [clearError, regenerate]);

  return {
    messages,
    usage: usageData ?? null,
    isStreaming: status === 'streaming',
    sendMessage: handleSend,
    sendLocalResponse,
    clearChat,
    abort: () => void stop(),
    error: parseAiChatError(chatError),
    hasError: chatError !== undefined,
    clearError,
    retry,
  };
}
