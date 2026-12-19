import { flashcardDeckController } from '@studiq/server/controllers/flashcard-deck.controller';
import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { topicController } from '@studiq/server/controllers/topic.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import {
  controllerName,
  currentRequestContext,
  flashcardDeckIds,
  flashcardSummary,
  flashcardTopicIdsOf,
  readError,
  resolveNames,
  thrownReadError,
  traceRead,
} from './shared';

export const getFlashcardTool = tool({
  description:
    'Read one flashcard the current user can read by its card ID. Returns id, front, back, deck ID and name, and topic names. An ID the caller cannot read answers NOT_FOUND.',
  inputSchema: z.object({
    flashcardId: z.uuid().describe('The card ID returned by list_flashcards or given by the user'),
  }),
  execute: async ({ flashcardId }) => {
    const ctx = currentRequestContext();
    if (ctx === null) return readError('UNAUTHORIZED');
    traceRead('get_flashcard', 'tool_call', { flashcardId });
    try {
      const response = await flashcardController.getById(flashcardId, ctx);
      if (!response.success) return readError(response.error);

      const raw = response.data;
      const [deckNames, topicNames] = await Promise.all([
        resolveNames(flashcardDeckIds([raw]), async (id) => {
          const deck = await flashcardDeckController.getById(id, ctx);
          return deck.success ? controllerName(deck.data) : null;
        }),
        resolveNames(flashcardTopicIdsOf([raw]), async (id) => {
          const topic = await topicController.getById(id, ctx);
          return topic.success ? controllerName(topic.data) : null;
        }),
      ]);
      const flashcard = flashcardSummary(raw, deckNames, topicNames);
      if (flashcard === null) return readError('INTERNAL_SERVER');
      traceRead('get_flashcard', 'tool_result', { flashcardId });
      return { type: 'flashcard' as const, flashcard };
    } catch (error) {
      return thrownReadError(error);
    }
  },
});
