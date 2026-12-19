'use client';

import { parseNotes } from '@studiq/server/services/ai-utils';
import { AlertCircle, FileText } from 'lucide-react';
import { memo } from 'react';
import { type DeckTarget, FlashcardBlock } from '@/components/ai/flashcard-block';
import type { FlashcardData } from '@/components/ai/generated-cards';
import { NotesBlock } from '@/components/ai/notes-block';
import { QuestionsBlock } from '@/components/ai/questions-block';
import { QuestionBlock } from '@/components/ai/question-block';
import { ToolApprovalBlock } from '@/components/ai/tool-approval-block';
import { ToolCallBlock } from '@/components/ai/tool-call-block';
import { MarkdownRenderer } from '@/components/shared/markdown-renderer';
import type { ChatMessage as ChatMessageType } from '@/hooks/use-ai-chat';
import { notesFromToolOutput } from '@/lib/ai-notes';
import { questionsFromToolOutput } from '@/lib/ai-questions';
import { cn } from '@/lib/utils';

interface ChatMessageProps {
  message: ChatMessageType;
  onAnswer?: (text: string) => void;
  onApproval?: (id: string, approved: boolean) => void;
  deckTarget?: DeckTarget | null;
}

/** The props comparison the memoized message row uses. */
export function chatMessagePropsEqual(
  prevProps: ChatMessageProps,
  nextProps: ChatMessageProps,
): boolean {
  if (prevProps.onAnswer !== nextProps.onAnswer) return false;
  if (prevProps.onApproval !== nextProps.onApproval) return false;
  if (prevProps.deckTarget?.id !== nextProps.deckTarget?.id) return false;
  const a = prevProps.message;
  const b = nextProps.message;
  return (
    a.id === b.id &&
    a.content === b.content &&
    a.status === b.status &&
    a.role === b.role &&
    a.toolName === b.toolName &&
    a.label === b.label &&
    a.error === b.error &&
    a.args === b.args &&
    a.toolResult === b.toolResult &&
    a.approval?.id === b.approval?.id &&
    a.approval?.decision === b.approval?.decision &&
    a.approval?.reason === b.approval?.reason &&
    a.question?.id === b.question?.id &&
    a.question?.question === b.question?.question &&
    a.question?.answered === b.question?.answered
  );
}

/** The chat payload is `unknown` until it has been shaped like a card. */
function isFlashcardData(value: unknown): value is FlashcardData {
  if (typeof value !== 'object' || value === null) return false;
  if (!('front' in value) || typeof value.front !== 'string') return false;
  if (!('back' in value) || typeof value.back !== 'string') return false;
  return true;
}

function toFlashcardData(value: unknown): FlashcardData[] {
  const items: unknown[] = Array.isArray(value) ? value : [];
  return items.filter(isFlashcardData);
}

export const ChatMessage = memo(function ChatMessageContent({
  message,
  onAnswer,
  onApproval,
  deckTarget,
}: ChatMessageProps) {
  const isUser = message.role === 'user';
  const isToolCall = message.role === 'tool_call';

  if (
    isToolCall &&
    (message.toolName === 'finish' ||
      message.toolName === 'ask_user' ||
      message.toolName === 'generate_flashcards')
  ) {
    return null;
  }

  // The notes and questions blocks show what the tool wrote, so the raw call is hidden once it
  // succeeded. While it runs (writing takes a while) and when it failed, the call stays visible.
  if (isToolCall && message.status === 'complete') {
    const shown =
      (message.toolName === 'generate_notes' && notesFromToolOutput(message.toolResult)) ||
      (message.toolName === 'generate_questions' && questionsFromToolOutput(message.toolResult));
    if (shown) return null;
  }

  if (isToolCall) {
    if (
      message.approval &&
      (message.status === 'awaiting_approval' ||
        message.status === 'cancelled' ||
        (message.status === 'running' && message.approval.decision === 'approved'))
    ) {
      return (
        <ToolApprovalBlock
          summary={message.label || ''}
          approval={message.approval}
          onApproval={onApproval}
        />
      );
    }
    return (
      <ToolCallBlock
        toolName={message.toolName || ''}
        label={message.label || ''}
        status={
          message.status === 'running' || message.status === 'error' ? message.status : 'complete'
        }
        args={message.args}
        result={message.toolResult}
      />
    );
  }

  // Generated questions are a card of their own, with their own header, so they take the full
  // width of the column instead of sitting in an assistant bubble that would only frame them.
  // Their message is synthetic (`content: ''`); one that carries text keeps the bubble.
  if (!isUser && message.result?.type === 'questions' && !message.content) {
    const generated = questionsFromToolOutput(message.result.data);
    if (generated) return <QuestionsBlock generated={generated} />;
  }

  const isStreaming = message.status === 'streaming';
  const isError = message.status === 'error';

  const isFlashcardResult = message.result?.type === 'flashcards';
  const result = message.result;
  const flashcardCards = toFlashcardData(result?.data);
  const isComplete = message.status === 'complete';

  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          isUser
            ? 'max-w-[80%] space-y-2 rounded-2xl rounded-br-md bg-primary px-4 py-3 text-sm text-primary-foreground'
            : 'min-w-0 w-full space-y-4 text-foreground',
        )}
      >
        {message.file && (
          <div className="flex items-center gap-1.5 text-xs text-primary-foreground/80">
            <FileText className="h-3.5 w-3.5" />
            <span>{message.file.name}</span>
          </div>
        )}

        {isUser ? (
          <div className="whitespace-pre-wrap break-words">{message.content}</div>
        ) : (
          <div className="typeset typeset-docs">
            {isStreaming ? (
              <div className="whitespace-pre-wrap break-words">
                {message.content}
                <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-primary" />
              </div>
            ) : (
              <MarkdownRenderer content={message.content} typography="typeset" />
            )}
          </div>
        )}

        {isFlashcardResult &&
          result &&
          Array.isArray(result.data) &&
          (flashcardCards.length === 0 ? (
            <FlashcardBlock
              loading
              count={result.count}
              deckName={typeof result.deckName === 'string' ? result.deckName : undefined}
              readOnly={result.readOnly}
              targetDeck={deckTarget}
            />
          ) : (
            <FlashcardBlock
              flashcards={flashcardCards}
              deckName={typeof result.deckName === 'string' ? result.deckName : undefined}
              readOnly={result.readOnly}
              targetDeck={deckTarget}
            />
          ))}

        {message.question && isComplete && onAnswer && (
          <QuestionBlock question={message.question} onAnswer={onAnswer} />
        )}

        {result?.type === 'notes' && (
          <NotesBlock notes={parseNotes(result.data)} targetDeck={deckTarget} />
        )}

        {result?.type === 'questions' &&
          (() => {
            const generated = questionsFromToolOutput(result.data);
            return generated ? <QuestionsBlock generated={generated} /> : null;
          })()}

        {isError && message.error && (
          <div className="mt-1 flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{message.error}</span>
          </div>
        )}
      </div>
    </div>
  );
}, chatMessagePropsEqual);
