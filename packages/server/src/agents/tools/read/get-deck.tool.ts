import { flashcardDeckController } from '@studiq/server/controllers/flashcard-deck.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import {
  currentRequestContext,
  deckSummary,
  readError,
  thrownReadError,
  traceRead,
} from './shared';

export const getDeckTool = tool({
  description:
    'Read one flashcard deck the current user can read by its deck ID. Returns the deck id, name, description, card count and visibility. An ID the caller cannot read answers NOT_FOUND.',
  inputSchema: z.object({
    deckId: z.uuid().describe('The deck ID returned by list_decks or given by the user'),
  }),
  execute: async ({ deckId }) => {
    const ctx = currentRequestContext();
    if (ctx === null) return readError('UNAUTHORIZED');
    traceRead('get_deck', 'tool_call', { deckId });
    try {
      const response = await flashcardDeckController.getById(deckId, ctx);
      if (!response.success) return readError(response.error);

      const deck = deckSummary(response.data);
      if (deck === null) return readError('INTERNAL_SERVER');
      traceRead('get_deck', 'tool_result', { deckId });
      return { type: 'deck' as const, deck };
    } catch (error) {
      return thrownReadError(error);
    }
  },
});
