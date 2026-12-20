import { flashcardDeckController } from '@studiq/server/controllers/flashcard-deck.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { runWrite } from './shared';

export const deleteDeckTool = tool({
  description:
    "Delete an existing flashcard deck the current user can delete. deckId is required. The cards in the deck are deleted with it (cascade). This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and the existing delete guard.",
  inputSchema: z.object({
    deckId: z.uuid().describe('The deck ID returned by list_decks or given by the user'),
  }),
  needsApproval: true,
  execute: ({ deckId }) =>
    runWrite({
      toolName: 'delete_deck',
      callData: { deckId },
      load: (ctx) => flashcardDeckController.delete(deckId, ctx),
      map: () => ({ type: 'deck_deleted' as const, deckId }),
      traceResult: () => ({ deckId }),
    }),
});
