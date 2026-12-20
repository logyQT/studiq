import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { isRecord, readNumber } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { batchSizeError, flashcardIdListSchema, runWrite } from './shared';

export const deleteFlashcardsTool = tool({
  description:
    "Delete 1-50 existing flashcards the current user can delete. flashcardIds has 1-50 IDs. A call outside 1-50 cards is refused with UNPROCESSABLE_ENTITY; split a larger request into batches. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan.",
  inputSchema: z.object({
    flashcardIds: flashcardIdListSchema.describe('One to fifty flashcard IDs to delete'),
  }),
  needsApproval: true,
  execute: ({ flashcardIds }) => {
    const sizeError = batchSizeError(flashcardIds.length);
    if (sizeError) return sizeError;
    return runWrite({
      toolName: 'delete_flashcards',
      callData: { count: flashcardIds.length },
      load: (ctx) => flashcardController.batchDelete({ ids: flashcardIds }, ctx),
      map: (data) => {
        const deleted = isRecord(data) ? readNumber(data, 'deleted') : undefined;
        if (deleted === undefined) return null;
        return { type: 'cards_deleted' as const, deleted };
      },
      traceResult: (output) => ({ deleted: output.deleted }),
    });
  },
});
