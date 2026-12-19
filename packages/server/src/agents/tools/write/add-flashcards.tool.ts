import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { isRecord, readString } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { batchSizeError, flashcardTextSchema, runWrite, writeIdempotencyKey } from './shared';

export const addFlashcardsTool = tool({
  description:
    "Add 1-50 flashcards to an existing deck the current user can update. deckId is required. Each card has a front and a back of 1-5000 characters. A call outside 1-50 cards is refused with UNPROCESSABLE_ENTITY; split a larger request into batches. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan limits (including the flashcard count limit).",
  inputSchema: z.object({
    deckId: z.uuid().describe('The target deck ID returned by list_decks or given by the user'),
    cards: z
      .array(
        z.object({
          front: flashcardTextSchema.describe('The card front, 1-5000 characters'),
          back: flashcardTextSchema.describe('The card back, 1-5000 characters'),
        }),
      )
      .min(1)
      .max(50)
      .describe('One to fifty cards to add'),
  }),
  needsApproval: true,
  execute: async ({ deckId, cards }, { toolCallId }) => {
    const sizeError = batchSizeError(cards.length);
    if (sizeError) return sizeError;
    return runWrite({
      toolName: 'add_flashcards',
      callData: { deckId, count: cards.length },
      load: (ctx) =>
        flashcardController.bulkCreate(
          { deckId, cards, idempotencyKey: writeIdempotencyKey(ctx.userId, toolCallId) },
          ctx,
        ),
      map: (data) => {
        if (!Array.isArray(data)) return null;
        const flashcardIds: string[] = [];
        for (const row of data) {
          const id = isRecord(row) ? readString(row, 'id') : undefined;
          if (!id) return null;
          flashcardIds.push(id);
        }
        return {
          type: 'cards_added' as const,
          deckId,
          added: flashcardIds.length,
          flashcardIds,
        };
      },
      traceResult: (output) => ({ deckId, added: output.added }),
    });
  },
});
