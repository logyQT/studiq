import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { isRecord, readString } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { toolError } from '../shared';
import {
  batchSizeError,
  flashcardTextSchema,
  runWrite,
  topicIdListSchema,
  WRITE_BATCH_MAX,
  writeIdempotencyKey,
} from './shared';

export const addFlashcardsTool = tool({
  description:
    "Add 1-50 flashcards to an existing deck the current user can update. deckId is required. Each card has a front and a back of 1-5000 characters. topicIds optionally assigns up to 50 topics to every added card. A call outside 1-50 cards or more than 50 topic IDs is refused with UNPROCESSABLE_ENTITY; split a larger request into batches. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan limits (including the flashcard count limit).",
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
    topicIds: topicIdListSchema
      .optional()
      .describe('Optional topic IDs to assign to every added card, up to 50'),
  }),
  needsApproval: true,
  execute: async ({ deckId, cards, topicIds }, { toolCallId }) => {
    const sizeError = batchSizeError(cards.length);
    if (sizeError) return sizeError;
    if (topicIds && topicIds.length > WRITE_BATCH_MAX) {
      return toolError('UNPROCESSABLE_ENTITY');
    }
    return runWrite({
      toolName: 'add_flashcards',
      callData: {
        deckId,
        count: cards.length,
        ...(topicIds !== undefined ? { topicCount: topicIds.length } : {}),
      },
      load: (ctx) =>
        flashcardController.bulkCreate(
          {
            deckId,
            cards,
            idempotencyKey: writeIdempotencyKey(ctx.userId, toolCallId),
            ...(topicIds !== undefined ? { topicIds } : {}),
          },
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
