import { createHash } from 'node:crypto';
import type { RequestContext } from '@studiq/authz';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { z } from '@studiq/server/lib/zod';
import {
  DECK_DESCRIPTION_MAX_LENGTH,
  DECK_NAME_MAX_LENGTH,
} from '@studiq/server/models/flashcard-deck.model';
import { FLASHCARD_TEXT_MAX_LENGTH } from '@studiq/server/models/flashcard.model';
import {
  currentRequestContext,
  thrownToolError,
  toolError,
  traceTool,
  type ToolError,
} from '../shared';

/** Most cards or card IDs one write call may touch. */
export const WRITE_BATCH_MAX = 50;

export const deckNameSchema = z.string().trim().min(1).max(DECK_NAME_MAX_LENGTH);

export const deckDescriptionSchema = z.string().max(DECK_DESCRIPTION_MAX_LENGTH);

export const flashcardTextSchema = z.string().min(1).max(FLASHCARD_TEXT_MAX_LENGTH);

export const flashcardIdListSchema = z.array(z.uuid()).min(1).max(WRITE_BATCH_MAX);

/** Refuses a batch outside 1..WRITE_BATCH_MAX before any controller call. */
export function batchSizeError(count: number): ToolError | null {
  if (count < 1 || count > WRITE_BATCH_MAX) return toolError('UNPROCESSABLE_ENTITY');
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
 * tracing holds only IDs and counts, never card text.
 */
export async function runWrite<R>(args: {
  toolName: string;
  callData: Record<string, unknown>;
  load: (ctx: RequestContext) => Promise<ControllerResponse>;
  map: (data: unknown) => R | null;
  traceResult: (output: R) => Record<string, unknown>;
}): Promise<R | ToolError> {
  const ctx = currentRequestContext();
  if (ctx === null) return toolError('UNAUTHORIZED');
  traceTool(args.toolName, 'tool_call', args.callData);
  try {
    const response = await args.load(ctx);
    if (!response.success) return toolError(response.error);
    const output = args.map(response.data);
    if (output === null) return toolError('INTERNAL_SERVER');
    traceTool(args.toolName, 'tool_result', args.traceResult(output));
    return output;
  } catch (error) {
    return thrownToolError(error);
  }
}
