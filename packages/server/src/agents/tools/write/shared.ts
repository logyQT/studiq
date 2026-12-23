import { createHash } from 'node:crypto';
import type { RequestContext } from '@studiq/authz';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import {
  EXPLANATION_MAX_LENGTH,
  MODEL_ANSWER_MAX_LENGTH,
  questionTransferAnswerIssues,
} from '@studiq/server/lib/question-explanation';
import { z } from '@studiq/server/lib/zod';
import {
  DECK_DESCRIPTION_MAX_LENGTH,
  DECK_NAME_MAX_LENGTH,
} from '@studiq/server/models/flashcard-deck.model';
import { FLASHCARD_TEXT_MAX_LENGTH } from '@studiq/server/models/flashcard.model';
import {
  QUESTION_BANK_DESCRIPTION_MAX_LENGTH,
  QUESTION_BANK_NAME_MAX_LENGTH,
} from '@studiq/server/models/question-bank.model';
import { QuestionTypeEnum } from '@studiq/server/models/question.model';
import {
  TRANSFER_MAX_ANSWERS,
  TransferAnswerSchema,
} from '@studiq/server/models/question-transfer.model';
import {
  currentRequestContext,
  thrownToolError,
  toolError,
  traceTool,
  type ToolError,
} from '../shared';

/** Most cards or card IDs one write call may touch. */
export const WRITE_BATCH_MAX = 50;

/** Most questions one approved add call may create. */
export const QUESTION_ADD_MAX = 30;

const QUESTION_CONTENT_MAX_LENGTH = 255;

export const deckNameSchema = z.string().trim().min(1).max(DECK_NAME_MAX_LENGTH);

export const deckDescriptionSchema = z.string().max(DECK_DESCRIPTION_MAX_LENGTH);

export const TOPIC_NAME_MAX_LENGTH = 64;

export const topicNameSchema = z.string().trim().min(1).max(TOPIC_NAME_MAX_LENGTH);

/** A list of topic IDs that may be empty (for example to clear a card's topics). */
export const topicIdListSchema = z.array(z.uuid()).max(WRITE_BATCH_MAX);

export const flashcardTextSchema = z.string().min(1).max(FLASHCARD_TEXT_MAX_LENGTH);

export const flashcardIdListSchema = z.array(z.uuid()).min(1).max(WRITE_BATCH_MAX);

export const questionBankNameSchema = z.string().trim().min(1).max(QUESTION_BANK_NAME_MAX_LENGTH);

export const questionBankDescriptionSchema = z.string().max(QUESTION_BANK_DESCRIPTION_MAX_LENGTH);

export const questionContentSchema = z.string().trim().min(1).max(QUESTION_CONTENT_MAX_LENGTH);

export const questionIdListSchema = z.array(z.uuid()).min(1).max(WRITE_BATCH_MAX);

export const updateQuestionPatchSchema = z
  .object({
    questionId: z.uuid(),
    type: QuestionTypeEnum.optional(),
    content: questionContentSchema.optional(),
    answers: z.array(TransferAnswerSchema).max(TRANSFER_MAX_ANSWERS).optional(),
    explanation: z.string().max(EXPLANATION_MAX_LENGTH).optional(),
    modelAnswer: z.string().max(MODEL_ANSWER_MAX_LENGTH).optional(),
  })
  .superRefine((value, ctx) => {
    const hasField =
      value.type !== undefined ||
      value.content !== undefined ||
      value.answers !== undefined ||
      value.explanation !== undefined ||
      value.modelAnswer !== undefined;
    if (!hasField) {
      ctx.addIssue({ code: 'custom', message: 'Give at least one field to update', path: [] });
    }
    if (value.type !== undefined && value.answers === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Give answers with type', path: ['answers'] });
    }
    if (value.type === undefined && value.answers !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Give type with answers', path: ['type'] });
    }
    if (value.type !== undefined && value.answers !== undefined) {
      for (const issue of questionTransferAnswerIssues(value.type, value.answers)) {
        ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
      }
    }
  });

/** Refuses a batch outside 1..max before any controller call. */
export function batchSizeError(count: number, max = WRITE_BATCH_MAX): ToolError | null {
  if (count < 1 || count > max) return toolError('UNPROCESSABLE_ENTITY');
  return null;
}

/**
 * A UUID-shaped idempotency key for one approved batch. A retry of the same
 * tool call uses the same key; a new model call gets a new key.
 */
export function writeIdempotencyKey(userId: string, toolCallId: string): string {
  const hex = createHash('sha256').update(`${userId}:${toolCallId}`).digest('hex');
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Runs one write through the owning controller with the stored caller context.
 * A missing context is UNAUTHORIZED, a controller failure keeps its code, and
 * tracing holds only IDs, counts and field-presence flags, never content text.
 */
export async function runWrite<R>(args: {
  toolName: string;
  callData: Record<string, unknown>;
  load: (ctx: RequestContext) => Promise<ControllerResponse>;
  reject?: (data: unknown) => ToolError | null;
  map: (data: unknown) => R | null;
  traceResult: (output: R) => Record<string, unknown>;
}): Promise<R | ToolError> {
  const ctx = currentRequestContext();
  if (ctx === null) return toolError('UNAUTHORIZED');
  traceTool(args.toolName, 'tool_call', args.callData);
  try {
    const response = await args.load(ctx);
    if (!response.success) return toolError(response.error);
    if (args.reject) {
      const rejected = args.reject(response.data);
      if (rejected !== null) {
        traceTool(args.toolName, 'tool_result', { error: rejected.error });
        return rejected;
      }
    }
    const output = args.map(response.data);
    if (output === null) return toolError('INTERNAL_SERVER');
    traceTool(args.toolName, 'tool_result', args.traceResult(output));
    return output;
  } catch (error) {
    return thrownToolError(error);
  }
}
