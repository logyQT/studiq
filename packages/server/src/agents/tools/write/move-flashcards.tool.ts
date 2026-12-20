import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { isRecord, readNumber } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { batchSizeError, flashcardIdListSchema, runWrite } from './shared';

export const moveFlashcardsTool = tool({
  description:
    "Move 1-50 existing flashcards from their source deck to a target deck. sourceDeckId and targetDeckId are required; flashcardIds has 1-50 IDs. A call outside 1-50 cards is refused with UNPROCESSABLE_ENTITY; split a larger request into batches. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan.",
  inputSchema: z.object({
    sourceDeckId: z.uuid().describe('The deck the cards are in now'),
    targetDeckId: z.uuid().describe('The deck the cards move to'),
    flashcardIds: flashcardIdListSchema.describe('One to fifty flashcard IDs to move'),
  }),
  needsApproval: true,
  execute: ({ sourceDeckId, targetDeckId, flashcardIds }) => {
    const sizeError = batchSizeError(flashcardIds.length);
    if (sizeError) return sizeError;
    return runWrite({
      toolName: 'move_flashcards',
      callData: { sourceDeckId, targetDeckId, count: flashcardIds.length },
      load: (ctx) =>
        flashcardController.batchMove({ ids: flashcardIds, sourceDeckId, targetDeckId }, ctx),
      map: (data) => {
        const moved = isRecord(data) ? readNumber(data, 'moved') : undefined;
        if (moved === undefined) return null;
        return { type: 'cards_moved' as const, moved, sourceDeckId, targetDeckId };
      },
      traceResult: (output) => ({ sourceDeckId, targetDeckId, moved: output.moved }),
    });
  },
});
