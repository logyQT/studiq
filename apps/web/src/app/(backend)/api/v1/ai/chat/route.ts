import type { RequestContext } from '@studiq/authz';
import { partialList, partialObject, partialText } from '@studiq/server/lib/partial-result';
import { systemPrompt, tutorSystemPrompt } from '@studiq/server/agents/system';
import { askUserTool } from '@studiq/server/agents/tools/generic/ask-user.tool';
import { evaluateQualityTool } from '@studiq/server/agents/tools/generic/evaluate-quality.tool';
import { extractConceptsTool } from '@studiq/server/agents/tools/generic/extract-concepts.tool';
import { fetchMaterialTool } from '@studiq/server/agents/tools/generic/fetch-material.tool';
import { finishTool } from '@studiq/server/agents/tools/generic/finish.tool';
import { generateFlashcardsTool } from '@studiq/server/agents/tools/generic/generate-flashcards.tool';
import { generateNotesTool } from '@studiq/server/agents/tools/generic/generate-notes.tool';
import { generateQuestionsTool } from '@studiq/server/agents/tools/generic/generate-questions.tool';
import {
  DOWNLOAD_MAX_BYTES,
  guardedDownloadFetch,
} from '@studiq/server/agents/tools/generic/safe-fetch';
import { assertSafeExternalUrl } from '@studiq/server/agents/tools/generic/url-guard';
import { webfetchTool } from '@studiq/server/agents/tools/generic/webfetch.tool';
import { getDeckTool } from '@studiq/server/agents/tools/read/get-deck.tool';
import { getFlashcardTool } from '@studiq/server/agents/tools/read/get-flashcard.tool';
import { getQuestionTool } from '@studiq/server/agents/tools/read/get-question.tool';
import { listDecksTool } from '@studiq/server/agents/tools/read/list-decks.tool';
import { listFlashcardsTool } from '@studiq/server/agents/tools/read/list-flashcards.tool';
import { listQuestionBanksTool } from '@studiq/server/agents/tools/read/list-question-banks.tool';
import { listQuestionsTool } from '@studiq/server/agents/tools/read/list-questions.tool';
import { listTopicsTool } from '@studiq/server/agents/tools/read/list-topics.tool';
import { revealQuestionTool } from '@studiq/server/agents/tools/read/reveal-question.tool';
import { addFlashcardsTool } from '@studiq/server/agents/tools/write/add-flashcards.tool';
import { addQuestionsTool } from '@studiq/server/agents/tools/write/add-questions.tool';
import { createDeckTool } from '@studiq/server/agents/tools/write/create-deck.tool';
import { createQuestionBankTool } from '@studiq/server/agents/tools/write/create-question-bank.tool';
import { createTopicTool } from '@studiq/server/agents/tools/write/create-topic.tool';
import { deleteDeckTool } from '@studiq/server/agents/tools/write/delete-deck.tool';
import { deleteFlashcardsTool } from '@studiq/server/agents/tools/write/delete-flashcards.tool';
import { deleteQuestionBankTool } from '@studiq/server/agents/tools/write/delete-question-bank.tool';
import { deleteQuestionsTool } from '@studiq/server/agents/tools/write/delete-questions.tool';
import { moveFlashcardsTool } from '@studiq/server/agents/tools/write/move-flashcards.tool';
import { moveQuestionTool } from '@studiq/server/agents/tools/write/move-question.tool';
import { isWriteToolName } from '@studiq/server/agents/tools/write/names';
import { updateDeckTool } from '@studiq/server/agents/tools/write/update-deck.tool';
import { updateFlashcardTool } from '@studiq/server/agents/tools/write/update-flashcard.tool';
import { updateFlashcardTopicsTool } from '@studiq/server/agents/tools/write/update-flashcard-topics.tool';
import { updateQuestionBankTool } from '@studiq/server/agents/tools/write/update-question-bank.tool';
import { updateQuestionTool } from '@studiq/server/agents/tools/write/update-question.tool';
import {
  modelName,
  providerName,
  reasoningEffort,
  resolveChatModel,
  toSessionId,
} from '@studiq/server/ai/model';
import {
  estimateModelPromptTokens,
  estimatePromptTokens,
  exceedsReservation,
  hasUnboundedFilePart,
  outputAllowance,
  promptFits,
  REQUEST_TOKEN_CAP,
  shouldRunTools,
  stepOutputAllowance,
} from '@studiq/server/ai/token-budget';
import {
  commandInstruction,
  commandOfLastMessage,
  forcedToolOf,
} from '@studiq/server/lib/ai/commands';
import { tutorInstruction, tutorSessionOf } from '@studiq/server/lib/ai/tutor';
import {
  BYOK_REASONING_EFFORTS,
  conversationStorage,
  type ByokCredential,
  type ByokReasoningEffort,
  type RequestBudget,
} from '@studiq/server/lib/conversation-context';
import { requireEntitlement } from '@studiq/server/lib/entitlements';
import { isStagingEnv } from '@studiq/server/lib/app-env';
import { AppError } from '@studiq/server/lib/errors';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { warn } from '@studiq/server/lib/log';
import { createRateLimiter } from '@studiq/server/lib/rate-limiter';
import { providerStatus, redactSecrets } from '@studiq/server/lib/redact';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { withAuth } from '@studiq/server/lib/with-auth';
import {
  limitsResolver,
  AI_TOKENS_LIMIT_KEY,
  type BudgetReservation,
} from '@studiq/server/services/limits';
import { hasBoundedWindow, spentWindow } from '@studiq/server/lib/limit-windows';
import { safeValidateUIMessages, type UIMessage } from 'ai';
import { convertToModelMessages, createDownload, hasToolCall, stepCountIs, streamText } from 'ai';
import { type NextRequest, NextResponse } from 'next/server';
import { hasControlCharacter } from '@/lib/control-characters';
import { isRecord } from '@/lib/unknown-value';

const rateLimiter = createRateLimiter(60_000, 20);

/**
 * The body shape a staging caller may send to use its own provider credential.
 * The key, endpoint, model and effort are used for this request only; they are
 * never stored, logged or traced. An invalid value falls back to the ordinary
 * paid path.
 */
const BYOK_MAX_KEY_LENGTH = 4096;
const BYOK_MAX_BASE_URL_LENGTH = 2048;
const BYOK_MAX_MODEL_LENGTH = 200;
const BYOK_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;

function isByokEffort(value: string): value is ByokReasoningEffort {
  return (BYOK_REASONING_EFFORTS as readonly string[]).includes(value);
}

/**
 * A trace-safe view of one tool input. Write tools carry user content (card or
 * question text, deck or bank names and descriptions), so their trace keeps
 * IDs, counts and field-presence flags only. Read and generic tool inputs stay
 * as they are.
 */
function traceToolInput(toolName: string, input: unknown): string {
  if (!isWriteToolName(toolName)) return JSON.stringify(input).slice(0, 500);
  const o = isRecord(input) ? input : {};
  const summary: Record<string, unknown> = {};
  for (const key of [
    'deckId',
    'sourceDeckId',
    'targetDeckId',
    'flashcardId',
    'bankId',
    'questionId',
    'targetBankId',
  ]) {
    const value = o[key];
    if (typeof value === 'string') summary[key] = value;
  }
  if (toolName === 'add_flashcards') summary.count = Array.isArray(o.cards) ? o.cards.length : 0;
  if (toolName === 'add_questions') {
    summary.count = Array.isArray(o.questions) ? o.questions.length : 0;
  }
  if (toolName === 'update_flashcard_topics') {
    summary.count = Array.isArray(o.flashcardIds) ? o.flashcardIds.length : 0;
    summary.topicCount = Array.isArray(o.topicIds) ? o.topicIds.length : 0;
    if (typeof o.operation === 'string') summary.operation = o.operation;
  }
  if (toolName === 'move_flashcards' || toolName === 'delete_flashcards') {
    summary.count = Array.isArray(o.flashcardIds) ? o.flashcardIds.length : 0;
  }
  if (toolName === 'delete_questions') {
    summary.count = Array.isArray(o.questionIds) ? o.questionIds.length : 0;
  }
  if (toolName === 'update_question') {
    summary.answerCount = Array.isArray(o.answers) ? o.answers.length : 0;
  }
  for (const key of [
    'name',
    'description',
    'front',
    'back',
    'topicIds',
    'type',
    'content',
    'answers',
    'explanation',
    'modelAnswer',
  ]) {
    if (o[key] !== undefined) summary[`has${key.charAt(0).toUpperCase()}${key.slice(1)}`] = true;
  }
  return JSON.stringify(summary).slice(0, 500);
}

async function parseByok(body: unknown): Promise<ByokCredential | null> {
  if (!isRecord(body) || !isRecord(body.byok)) return null;
  const raw = body.byok;

  const rawKey = raw.apiKey;
  if (typeof rawKey !== 'string') return null;
  const apiKey = rawKey.trim();
  if (!apiKey || apiKey.length > BYOK_MAX_KEY_LENGTH) return null;
  if (hasControlCharacter(apiKey)) return null;

  let baseUrl: string | undefined;
  if (raw.baseUrl !== undefined && raw.baseUrl !== null) {
    if (typeof raw.baseUrl !== 'string') return null;
    const trimmed = raw.baseUrl.trim();
    if (trimmed) {
      if (trimmed.length > BYOK_MAX_BASE_URL_LENGTH || hasControlCharacter(trimmed)) return null;
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        return null;
      }
      if (
        parsed.protocol !== 'https:' ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash
      ) {
        return null;
      }
      const normalized = trimmed.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
      try {
        await assertSafeExternalUrl(normalized);
      } catch {
        return null;
      }
      baseUrl = normalized;
    }
  }

  let model: string | undefined;
  if (raw.model !== undefined && raw.model !== null) {
    if (typeof raw.model !== 'string') return null;
    const trimmed = raw.model.trim();
    if (trimmed) {
      if (
        trimmed.length > BYOK_MAX_MODEL_LENGTH ||
        hasControlCharacter(trimmed) ||
        !BYOK_MODEL_PATTERN.test(trimmed)
      ) {
        return null;
      }
      model = trimmed;
    }
  }

  let effort: ByokReasoningEffort | undefined;
  if (raw.reasoningEffort !== undefined && raw.reasoningEffort !== null) {
    if (typeof raw.reasoningEffort !== 'string') return null;
    const trimmed = raw.reasoningEffort.trim();
    if (trimmed) {
      if (!isByokEffort(trimmed)) return null;
      effort = trimmed;
    }
  }

  return {
    apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
  };
}

/** Remove the request's own key before any provider text reaches a trace. */
function redactRequestKey(text: string, apiKey: string): string {
  return redactSecrets(apiKey ? text.split(apiKey).join('[redacted]') : text);
}

/**
 * The longest a stream may live. It stays below the reservation's 15-minute
 * TTL, so a live stream cannot outlive its hold: a crashed one expires instead
 * of blocking the budget (#1712).
 */
const STREAM_TIMEOUT_MS = 600_000;

/** The turn ends on an explicit tool, or after 30 steps. A hold adds one more. */
const DEFAULT_STOP_CONDITIONS = [hasToolCall('finish'), hasToolCall('ask_user'), stepCountIs(30)];

/**
 * The closing instruction when a step can no longer afford a tool round trip.
 * Constant, not UI copy: the model says plainly that the remaining steps could
 * not run.
 */
const BUDGET_NOTE =
  'No more tools can run for this request: the token budget is almost spent. ' +
  'Answer the user now with the content you already have, in one short paragraph, ' +
  'and say plainly that the remaining steps could not run.';

/** The SDK's asset download: the SSRF guard on every URL and a one-MiB cap. */
const guardedDownload = createDownload({
  maxBytes: DOWNLOAD_MAX_BYTES,
  fetch: guardedDownloadFetch,
});

const chatTools = {
  ask_user: askUserTool,
  fetch_material: fetchMaterialTool,
  webfetch: webfetchTool,
  extract_concepts: extractConceptsTool,
  evaluate_quality: evaluateQualityTool,
  generate_flashcards: generateFlashcardsTool,
  generate_notes: generateNotesTool,
  generate_questions: generateQuestionsTool,
  list_decks: listDecksTool,
  get_deck: getDeckTool,
  list_topics: listTopicsTool,
  list_flashcards: listFlashcardsTool,
  get_flashcard: getFlashcardTool,
  list_question_banks: listQuestionBanksTool,
  list_questions: listQuestionsTool,
  get_question: getQuestionTool,
  reveal_question: revealQuestionTool,
  create_deck: createDeckTool,
  update_deck: updateDeckTool,
  delete_deck: deleteDeckTool,
  create_topic: createTopicTool,
  add_flashcards: addFlashcardsTool,
  update_flashcard: updateFlashcardTool,
  update_flashcard_topics: updateFlashcardTopicsTool,
  move_flashcards: moveFlashcardsTool,
  delete_flashcards: deleteFlashcardsTool,
  create_question_bank: createQuestionBankTool,
  update_question_bank: updateQuestionBankTool,
  delete_question_bank: deleteQuestionBankTool,
  add_questions: addQuestionsTool,
  update_question: updateQuestionTool,
  move_question: moveQuestionTool,
  delete_questions: deleteQuestionsTool,
  finish: finishTool,
};

/** A tutoring session asks and grades: nothing that writes flashcards, notes or question sets. */
const TUTOR_TOOLS: (keyof typeof chatTools)[] = ['ask_user', 'evaluate_quality'];

/** A command names its tool as a string (the registry has no imports); this gives it its type. */
function isChatTool(name: string): name is keyof typeof chatTools {
  return Object.hasOwn(chatTools, name);
}

/**
 * The `messages` of the chat request, validated against the UI-message schema the
 * SDK streams back. `undefined` covers both a malformed body and an empty list.
 */
async function parseMessages(body: unknown): Promise<UIMessage[] | undefined> {
  if (!isRecord(body)) return undefined;
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return undefined;

  const result = await safeValidateUIMessages({ messages });
  return result.success ? result.data : undefined;
}

/**
 * The client-visible error for a failed BYOK stream. A rejected or expired key
 * gets its own code, so the chat says that instead of a generic failure; every
 * other provider fault stays generic. The provider's own text is redacted and
 * traced, never returned: it can quote the request.
 */
function byokStreamError(
  conversationId: string,
  error: unknown,
  apiKey: string,
  model: string,
): string {
  const status = providerStatus(error);
  enqueueTrace({
    conversationId,
    agentName: 'general',
    eventType: 'step',
    label: status === undefined ? 'stream error' : 'provider error',
    data: {
      byok: true,
      provider: providerName,
      model,
      status,
      message: redactRequestKey(
        error instanceof Error ? error.message : String(error),
        apiKey,
      ).slice(0, 500),
    },
  });

  const code = status === 401 || status === 403 ? 'AI_KEY_REJECTED' : 'INTERNAL_SERVER';
  return JSON.stringify({ success: false, error: code });
}

export async function POST(req: NextRequest) {
  return withAuth(req, async (ctx) => {
    // A caller-supplied key is accepted only on a staging deployment whose
    // account carries the server-set `app_metadata.ai_byok` flag. Anywhere else
    // the `byok` field is never read.
    const byokAllowed = isStagingEnv() && ctx.byokEnabled === true;
    // Non-staging keeps today's order exactly (ADR-0015 §7): the entitlement
    // gate runs before rate limiting, body parsing and the usage check, so a
    // caller without `ai.chat` gets 403 rather than 429/400. A BYOK-capable
    // caller defers the gate until the body says whether it brings its own key.
    if (!byokAllowed) await requireEntitlement(ctx, 'ai.chat');

    const rateLimit = rateLimiter.check(ctx.userId);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { success: false, error: 'RATE_LIMITED', retryAfterMs: rateLimit.retryAfterMs },
        { status: 429 },
      );
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return toNextResponse({ success: false, statusCode: 400, error: 'BAD_REQUEST' });
    }

    const messages = await parseMessages(body);
    if (!messages) {
      return toNextResponse({ success: false, statusCode: 400, error: 'BAD_REQUEST' });
    }

    // Only a BYOK-capable caller pays attention to the field; any other posture
    // ignores it before it is read.
    const byok = byokAllowed ? await parseByok(body) : null;
    if (byokAllowed && !byok) await requireEntitlement(ctx, 'ai.chat');

    // A file part the provider fetches itself, or a provider-side file the
    // estimate never sees, is refused before the usage read (#1712 R6-B1). The
    // rule reads the raw body: `safeValidateUIMessages` drops
    // `providerReference` from a `reasoning-file` part (#1712 R3-F1).
    if (hasUnboundedFilePart(isRecord(body) ? body.messages : undefined)) {
      throw new AppError('AI_REQUEST_TOO_LARGE');
    }

    if (byok) {
      const conversationId = messages[0]?.id || crypto.randomUUID();
      return runAgentChat(
        ctx,
        req.signal,
        conversationId,
        messages,
        null,
        estimatePromptTokens(messages),
        byok,
      );
    }

    const usage = await limitsResolver.getUsage(ctx, AI_TOKENS_LIMIT_KEY);
    // Every window bounds the request: the member's month, week and 5-hour
    // block, and the seat pool's three (#1721). The refusal names the window
    // that ran out, so the chat can say which one it is.
    const spent = spentWindow(usage);
    if (spent) throw new AppError('USAGE_LIMIT_EXCEEDED', spent);

    // The gate above is a read: between it and the charge a second stream can
    // read the same headroom (#1712). A bounded caller reserves its budget now,
    // and the reservation is settled with the true usage after the stream. A
    // caller with no bounded window needs no hold.
    const bounded = hasBoundedWindow(usage);
    // The prompt and the answer share one hold (#1712 F3). A hold that cannot
    // pay for the prompt is not a bound on the request, so an oversized prompt
    // is refused before the model call, where the remaining budget can still
    // answer a smaller request.
    const promptTokens = estimatePromptTokens(messages);
    if (bounded && !promptFits(REQUEST_TOKEN_CAP, promptTokens)) {
      throw new AppError('AI_REQUEST_TOO_LARGE');
    }
    // The reserve takes the member's monthly cap; the pool, the shares and the
    // per-member capacity are derived inside the function from the actor's seat.
    const reservation = bounded
      ? await limitsResolver.reserveAiBudget(ctx, usage.member.month.limit, promptTokens)
      : null;
    if (bounded && !reservation) {
      // Zero rows: the budget was spent between the gate and the hold, the
      // 3-open-hold cap refused, or the remainder is under 1 024 tokens. Read
      // once more to name the window; a caller with no spent window (the hold
      // cap) gets the generic copy.
      const after = await limitsResolver.getUsage(ctx, AI_TOKENS_LIMIT_KEY);
      const spentAfter = spentWindow(after);
      throw spentAfter
        ? new AppError('USAGE_LIMIT_EXCEEDED', spentAfter)
        : new AppError('USAGE_LIMIT_EXCEEDED');
    }

    const conversationId = messages[0]?.id || crypto.randomUUID();

    return runAgentChat(ctx, req.signal, conversationId, messages, reservation, promptTokens);
  });
}

async function runAgentChat(
  ctx: RequestContext,
  signal: AbortSignal,
  conversationId: string,
  messages: UIMessage[],
  reservation: BudgetReservation | null,
  promptTokens: number,
  byok: ByokCredential | null = null,
) {
  const byokModel = byok?.model ?? modelName;
  const effectiveReasoningEffort = byok ? byok.reasoningEffort : reasoningEffort;
  enqueueTrace({
    conversationId,
    agentName: 'general',
    eventType: 'step',
    label: 'streamText start',
    data: {
      messageCount: messages.length,
      lastRole: messages[messages.length - 1]?.role,
      ...(byok ? { byok: true, provider: providerName, model: byokModel } : {}),
    },
  });

  let settled = false;
  /** The provider was reached: `experimental_onStepStart` ran for a step. */
  let providerStarted = false;
  /**
   * Characters the stream delivered, reasoning included. The only evidence that
   * output reached the provider when the step did not finish: an abort rejects
   * `result.usage` and skips `onFinish`.
   */
  let deliveredOutputChars = 0;
  /** The request's hold and the spend tools add to it. One object per stream. */
  const budget: RequestBudget = {
    reserved: reservation?.reserved ?? null,
    stepPrompt: 0,
    spent: 0,
    nested: { input: 0, output: 0 },
    committed: 0,
  };
  /** The authenticated caller, captured once: the settle is not the request's. */
  const actorId = ctx.userId;
  /**
   * Release the hold at most once with the stream's true usage. The SQL delete
   * is also scoped to the actor, so a second call charges nothing even across
   * processes. A failure is logged and swallowed: the TTL releases the hold, and
   * a failed write must not break a finished response.
   */
  async function settleOnce(inputTokens: number, outputTokens: number): Promise<void> {
    if (!reservation || settled) return;
    settled = true;
    try {
      const settlement = await limitsResolver.settleAiBudget(
        actorId,
        reservation.reservationId,
        inputTokens,
        outputTokens,
      );
      if (settlement && settlement.overrun > 0) {
        warn('POST /api/v1/ai/chat: the stream exceeded its token reservation', {
          conversationId: toSessionId(conversationId),
          provider: providerName,
          reserved: settlement.reserved,
          overrun: settlement.overrun,
        });
      }
    } catch (error) {
      enqueueTrace({
        conversationId,
        agentName: 'general',
        eventType: 'step',
        label: 'settleAiBudget failed',
        data: {
          error: redactRequestKey(
            error instanceof Error ? error.message : String(error),
            byok?.apiKey ?? '',
          ),
        },
      });
    }
  }

  /**
   * Charge the whole hold for a stream that reached the provider and did not
   * finish normally (#1712 F1). The provider bills the prompt and the output it
   * generated — reasoning included, which the client never sees — so the hold is
   * the only honest charge. A request that never reached the provider releases
   * the hold at 0, and the split is the prompt estimate plus the rest, so the
   * member row and the roster show a deterministic input/output pair.
   */
  async function settleAborted(): Promise<void> {
    if (!reservation) return;
    if (!providerStarted) {
      await settleOnce(0, 0);
      return;
    }
    await settleOnce(promptTokens, Math.max(reservation.reserved - promptTokens, 0));
  }

  /**
   * The reported usage plus the nested calls the tools made: one charge, one
   * hold (#1712 R3-F2). It reads the captured object, not the store, so a lost
   * async context cannot lose the nested total.
   */
  async function settleReported(inputTokens: number, outputTokens: number): Promise<void> {
    await settleOnce(inputTokens + budget.nested.input, outputTokens + budget.nested.output);
  }

  // A slash command in the message being answered becomes an instruction for the model. It is derived
  // from the stored transcript on every request, so a retry behaves like the first send, and the
  // transcript itself still shows what the user typed.
  const command = commandOfLastMessage(messages);
  // A tutoring session is read off the whole transcript, not the last message: it lasts over
  // many turns, and a retry or a reload lands in the same session at the same question.
  const tutor = tutorSessionOf(messages);
  const forced = !tutor && command ? forcedToolOf(command) : null;
  const forcedTool = forced && isChatTool(forced) ? forced : null;
  if (command) {
    enqueueTrace({
      conversationId,
      agentName: 'general',
      eventType: 'step',
      label: `slash command /${command.command.name}`,
      data: { command: command.command.name, hasArguments: command.args.length > 0 },
    });
  }

  const store = { conversationId, requestContext: ctx, budget, ...(byok ? { byok } : {}) };
  return conversationStorage.run(store, async () => {
    // Hoisted: the budget step guard re-sends this instruction with the note.
    const systemText = tutor
      ? `${tutorSystemPrompt}

${tutorInstruction(tutor)}`
      : command
        ? `${systemPrompt}

${commandInstruction(command)}`
        : systemPrompt;
    // `maxOutputTokens` applies per step, so the stop condition is the second
    // guard a tool loop needs: a 30-step loop cannot spend 30 × the allowance.
    const maxOutputTokens = reservation
      ? outputAllowance(reservation.reserved, promptTokens)
      : undefined;
    // The backstop ends the loop before a call the hold cannot pay for. Log the
    // one case so an operator can see why the turn stopped early (#1712 R6-B2).
    const hold = reservation?.reserved;
    const reservationStop =
      hold === undefined
        ? null
        : exceedsReservation(hold, () => budget.nested.input + budget.nested.output);
    // Once per request, even if the SDK evaluates the conditions again.
    let stopLogged = false;
    const stopWhen = reservationStop
      ? [
          (options: Parameters<typeof reservationStop>[0]) => {
            const stop = reservationStop(options);
            if (stop && hold !== undefined && !stopLogged) {
              stopLogged = true;
              warn('POST /api/v1/ai/chat: loop stopped: reservation exhausted', {
                conversationId: toSessionId(conversationId),
                provider: providerName,
                reserved: hold,
              });
              enqueueTrace({
                conversationId,
                agentName: 'general',
                eventType: 'step',
                label: 'loop stopped: reservation exhausted',
                data: { reserved: hold },
              });
            }
            return stop;
          },
          ...DEFAULT_STOP_CONDITIONS,
        ]
      : DEFAULT_STOP_CONDITIONS;

    try {
      const result = streamText({
        model: resolveChatModel(),
        system: systemText,
        messages: await convertToModelMessages(messages),
        tools: chatTools,
        // The tutor sees only the tools it needs, so it cannot reach for the flashcard or note paths.
        activeTools: tutor ? TUTOR_TOOLS : undefined,
        // A command that drives a tool forces it on the first step only; a top-level `toolChoice`
        // would apply to every step and loop until the step cap.
        prepareStep: ({ stepNumber, messages: stepMessages, steps }) => {
          const forcedStep =
            forcedTool && stepNumber === 0
              ? { toolChoice: { type: 'tool' as const, toolName: forcedTool } }
              : {};
          if (!reservation) return forcedStep;
          // A tool result produced during the stream becomes this step's prompt.
          // Re-estimate it, cap the step's output at what the hold can pay, and
          // withhold the tools when a follow-up no longer fits (#1712 R6-B2). The
          // nested calls the tools made spend the same hold (#1712 R3-F2).
          const nested = budget.nested.input + budget.nested.output;
          const spent =
            steps.reduce(
              (total, step) =>
                total + (step.usage.inputTokens ?? 0) + (step.usage.outputTokens ?? 0),
              0,
            ) + nested;
          const nextPrompt = estimateModelPromptTokens(stepMessages);
          budget.stepPrompt = nextPrompt;
          const allowance = stepOutputAllowance(reservation.reserved, spent, nextPrompt);
          const tools = shouldRunTools(reservation.reserved, spent, nextPrompt, allowance);
          return {
            ...(tools ? forcedStep : {}),
            ...(tools ? {} : { activeTools: [], instructions: `${systemText}\n\n${BUDGET_NOTE}` }),
            maxOutputTokens: allowance,
          };
        },
        stopWhen,
        maxOutputTokens,
        // Defence in depth behind the refusal: a remote part that ever reaches
        // the SDK is fetched through the SSRF guard and a one-MiB cap.
        experimental_download: guardedDownload,
        abortSignal: signal,
        // The hold's TTL is 15 minutes; the stream must end first.
        timeout: { totalMs: STREAM_TIMEOUT_MS },
        ...(effectiveReasoningEffort
          ? { providerOptions: { [providerName]: { reasoningEffort: effectiveReasoningEffort } } }
          : {}),

        experimental_onStepStart: ({ stepNumber, messages: stepMessages }) => {
          providerStarted = true;
          const lastMsg = stepMessages[stepMessages.length - 1];
          const raw = lastMsg?.content;
          const preview =
            typeof raw === 'string' ? raw : Array.isArray(raw) ? JSON.stringify(raw[0]) : '';
          enqueueTrace({
            conversationId,
            agentName: 'general',
            eventType: 'step',
            label: `step ${stepNumber} start`,
            data: {
              stepNumber,
              messageCount: stepMessages.length,
              lastRole: lastMsg?.role,
              promptPreview: preview.slice(-300),
            },
          });
        },

        onStepFinish: (step) => {
          const usage = partialObject(step.usage);
          budget.spent += (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
          // Per step: the turn total hides a missing step, because it adds up the others.
          if (usage.inputTokens === undefined || usage.outputTokens === undefined) {
            warn('POST /api/v1/ai/chat: a model step reported no token usage', {
              // The client supplies this id, so it never reaches the log as it is.
              conversationId: toSessionId(conversationId),
              provider: providerName,
              stepNumber: step.stepNumber,
              finishReason: step.finishReason,
            });
          }
          const toolCalls = partialList(step.toolCalls);
          if (toolCalls.length) {
            for (const tc of toolCalls) {
              enqueueTrace({
                conversationId,
                agentName: 'general',
                eventType: 'tool_call',
                label: `step ${step.stepNumber} tool: ${tc.toolName}`,
                data: {
                  stepNumber: step.stepNumber,
                  toolName: tc.toolName,
                  toolInput: traceToolInput(tc.toolName, tc.input),
                  inputTokens: usage.inputTokens,
                  outputTokens: usage.outputTokens,
                  totalTokens: usage.totalTokens,
                  finishReason: step.finishReason,
                },
              });
            }
          } else {
            enqueueTrace({
              conversationId,
              agentName: 'general',
              eventType: 'step',
              label: `step ${step.stepNumber} response`,
              data: {
                stepNumber: step.stepNumber,
                textLength: partialText(step.text).length,
                reasoningLength: step.reasoningText?.length ?? 0,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                totalTokens: usage.totalTokens,
                finishReason: step.finishReason,
              },
            });
          }
        },

        // Every delivered chunk, including the reasoning text the client never
        // receives. It is the only evidence of output when the step aborts: an
        // abort rejects `result.usage` and skips `onFinish` (#1712 F1). Cheap and
        // synchronous on purpose: the stream pauses until it returns.
        onChunk: ({ chunk }) => {
          if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
            deliveredOutputChars += chunk.text.length;
          }
        },

        onFinish: async (finish) => {
          const totalUsage = partialObject(finish.totalUsage);
          enqueueTrace({
            conversationId,
            agentName: 'general',
            eventType: 'step',
            label: 'streamText finish',
            data: {
              totalSteps: partialList(finish.steps).length,
              totalInputTokens: totalUsage.inputTokens,
              totalOutputTokens: totalUsage.outputTokens,
              totalTokens: totalUsage.totalTokens,
              finishReason: finish.finishReason,
              finalTextLength: partialText(finish.text).length,
            },
          });
          // Awaited: `streamText` awaits `onFinish` before the stream closes, so
          // the write lands before the client's `useChat` `onFinish` refetches
          // the usage counter (#379). Errors stay swallowed so a failed write
          // cannot break an otherwise finished response.
          if (reservation) {
            if (totalUsage.inputTokens === undefined && totalUsage.outputTokens === undefined) {
              // No count after output was delivered is a provider fault: fail
              // closed and charge the hold, never the answer for free. With no
              // output the nested spend is still known spend and is charged.
              if (deliveredOutputChars > 0) await settleAborted();
              else await settleReported(0, 0);
            } else {
              await settleReported(totalUsage.inputTokens ?? 0, totalUsage.outputTokens ?? 0);
            }
          } else if (!byok) {
            try {
              await limitsResolver.trackTokenUsage(
                ctx,
                (totalUsage.inputTokens ?? 0) + budget.nested.input,
                (totalUsage.outputTokens ?? 0) + budget.nested.output,
              );
            } catch (error) {
              enqueueTrace({
                conversationId,
                agentName: 'general',
                eventType: 'step',
                label: 'trackTokenUsage failed',
                data: { error: error instanceof Error ? error.message : String(error) },
              });
            }
          }
        },
      });

      // The paths `onFinish` does not cover: an abort with no completed step, a
      // client disconnect through `signal`, the timeout, and a provider call
      // that throws before any step. A normal finish settles in `onFinish`
      // first: the SDK resolves `usage` after it starts `onFinish`, so `onFinish`
      // takes the once-guard. The SQL scoped delete refuses a second charge
      // across processes either way. An abort after a finished step still
      // resolves `usage`; a request that reached the provider and did not finish
      // normally owes its hold (#1712 F1).
      void result.usage.then(
        (usage) => {
          if (signal.aborted) return settleAborted();
          // No reported count after output was delivered is a provider fault:
          // fail closed and charge the hold, never the answer for free. The
          // normal finish settles in `onFinish`; this is the exit that runs when
          // it is skipped (#1712 F1).
          if (
            usage.inputTokens === undefined &&
            usage.outputTokens === undefined &&
            deliveredOutputChars > 0
          ) {
            return settleAborted();
          }
          return settleReported(usage.inputTokens ?? 0, usage.outputTokens ?? 0);
        },
        // A provider fault lands here with no `onFinish`. A stream that reached
        // the provider owes its hold whether or not a delta arrived; a request
        // that never reached it settles 0 (#1712 F1).
        () => settleAborted(),
      );

      // The model's reasoning stays server-side: showing it leaks prompt text and
      // turns the chat into a chain-of-thought viewer instead of a study tool.
      // A BYOK stream maps its own failure: the provider's text can quote the
      // key, so only a reviewed code reaches the client and the trace carries a
      // redacted message.
      return result.toUIMessageStreamResponse({
        sendReasoning: false,
        ...(byok
          ? {
              // Tool errors keep their own text: only the stream's provider
              // error is remapped, so a BYOK turn does not change tool history.
              redactToolErrors: false,
              onError: (error: unknown) =>
                byokStreamError(conversationId, error, byok.apiKey, byokModel),
            }
          : {}),
      });
    } catch (error) {
      // A throw before the stream starts must not leak the hold to the TTL.
      await settleOnce(0, 0);
      throw error;
    }
  });
}
