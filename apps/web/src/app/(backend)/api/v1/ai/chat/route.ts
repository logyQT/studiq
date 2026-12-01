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
import { webfetchTool } from '@studiq/server/agents/tools/generic/webfetch.tool';
import { chatModel, providerName, reasoningEffort, toSessionId } from '@studiq/server/ai/model';
import {
  commandInstruction,
  commandOfLastMessage,
  forcedToolOf,
} from '@studiq/server/lib/ai/commands';
import { tutorInstruction, tutorSessionOf } from '@studiq/server/lib/ai/tutor';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { requireEntitlement } from '@studiq/server/lib/entitlements';
import { AppError } from '@studiq/server/lib/errors';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { warn } from '@studiq/server/lib/log';
import { createRateLimiter } from '@studiq/server/lib/rate-limiter';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { withAuth } from '@studiq/server/lib/with-auth';
import { limitsResolver, AI_TOKENS_LIMIT_KEY } from '@studiq/server/services/limits';
import { safeValidateUIMessages, type UIMessage } from 'ai';
import { convertToModelMessages, hasToolCall, stepCountIs, streamText } from 'ai';
import { type NextRequest, NextResponse } from 'next/server';
import { isRecord } from '@/lib/unknown-value';

const rateLimiter = createRateLimiter(60_000, 20);

const chatTools = {
  ask_user: askUserTool,
  fetch_material: fetchMaterialTool,
  webfetch: webfetchTool,
  extract_concepts: extractConceptsTool,
  evaluate_quality: evaluateQualityTool,
  generate_flashcards: generateFlashcardsTool,
  generate_notes: generateNotesTool,
  generate_questions: generateQuestionsTool,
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

export async function POST(req: NextRequest) {
  return withAuth(req, async (ctx) => {
    // Authority first (ADR-0015 §7): the entitlement gate runs before rate
    // limiting, body parsing and the usage check, so a caller without
    // `ai.chat` gets 403 rather than 429/400.
    await requireEntitlement(ctx, 'ai.chat');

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

    const usage = await limitsResolver.getUsage(ctx, AI_TOKENS_LIMIT_KEY);
    if (usage.limit !== -1 && usage.current >= usage.limit) {
      throw new AppError('USAGE_LIMIT_EXCEEDED');
    }
    // The licence's own day (#1650): rotating members through one paid seat must
    // not multiply its allowance. The gate runs before the stream, so a refusal
    // writes nothing.
    if (usage.pool && usage.pool.dailyLimit !== -1 && usage.pool.used >= usage.pool.dailyLimit) {
      throw new AppError('USAGE_LIMIT_EXCEEDED');
    }

    const conversationId = messages[0]?.id || crypto.randomUUID();

    return runAgentChat(ctx, conversationId, messages);
  });
}

async function runAgentChat(ctx: RequestContext, conversationId: string, messages: UIMessage[]) {
  enqueueTrace({
    conversationId,
    agentName: 'general',
    eventType: 'step',
    label: 'streamText start',
    data: { messageCount: messages.length, lastRole: messages[messages.length - 1]?.role },
  });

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

  return conversationStorage.run({ conversationId, requestContext: ctx }, async () => {
    const result = streamText({
      model: chatModel,
      system: tutor
        ? `${tutorSystemPrompt}

${tutorInstruction(tutor)}`
        : command
          ? `${systemPrompt}

${commandInstruction(command)}`
          : systemPrompt,
      messages: await convertToModelMessages(messages),
      tools: chatTools,
      // The tutor sees only the tools it needs, so it cannot reach for the flashcard or note paths.
      activeTools: tutor ? TUTOR_TOOLS : undefined,
      // A command that drives a tool forces it on the first step only; a top-level `toolChoice`
      // would apply to every step and loop until the step cap.
      prepareStep: ({ stepNumber }) =>
        forcedTool && stepNumber === 0
          ? { toolChoice: { type: 'tool' as const, toolName: forcedTool } }
          : undefined,
      stopWhen: [hasToolCall('finish'), hasToolCall('ask_user'), stepCountIs(30)],
      ...(reasoningEffort ? { providerOptions: { [providerName]: { reasoningEffort } } } : {}),

      experimental_onStepStart: ({ stepNumber, messages: stepMessages }) => {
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
                toolInput: JSON.stringify(tc.input).slice(0, 500),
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
        // the daily counter (#379). Errors stay swallowed so a failed write
        // cannot break an otherwise finished response.
        try {
          await limitsResolver.trackTokenUsage(
            ctx,
            totalUsage.inputTokens ?? 0,
            totalUsage.outputTokens ?? 0,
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
      },
    });

    // The model's reasoning stays server-side: showing it leaks prompt text and
    // turns the chat into a chain-of-thought viewer instead of a study tool.
    return result.toUIMessageStreamResponse({ sendReasoning: false });
  });
}
