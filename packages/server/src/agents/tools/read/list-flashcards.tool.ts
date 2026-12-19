import { flashcardDeckController } from '@studiq/server/controllers/flashcard-deck.controller';
import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { topicController } from '@studiq/server/controllers/topic.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import {
  boundPage,
  controllerName,
  currentRequestContext,
  flashcardDeckIds,
  flashcardSummary,
  flashcardTopicIdsOf,
  mapDefined,
  parseCursorPage,
  READ_PAGE_SIZE,
  readError,
  resolveNames,
  thrownReadError,
  traceRead,
} from './shared';

export const listFlashcardsTool = tool({
  description:
    'List or search the flashcards the current user can read, by text in the front or back, by deck ID, or by topic ID. Returns at most 20 cards per call with id, front, back, deck ID and name, and topic names; hasMore and nextCursor page through the rest.',
  inputSchema: z.object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe('Text to match in the card front or back'),
    deckId: z.uuid().optional().describe('Only cards in this deck'),
    topicId: z.uuid().optional().describe('Only cards linked to this topic'),
    cursor: z.string().optional().describe('The nextCursor returned by the previous page'),
  }),
  execute: async ({ query, deckId, topicId, cursor }) => {
    const ctx = currentRequestContext();
    if (ctx === null) return readError('UNAUTHORIZED');
    traceRead('list_flashcards', 'tool_call', {
      hasQuery: query !== undefined,
      hasDeckId: deckId !== undefined,
      hasTopicId: topicId !== undefined,
      hasCursor: cursor !== undefined,
    });
    try {
      const response = await flashcardController.list(ctx, {
        ...(query ? { q: query } : {}),
        ...(deckId ? { deckIds: [deckId] } : {}),
        ...(topicId ? { topicIds: [topicId] } : {}),
        ...(cursor ? { cursor } : {}),
        limit: READ_PAGE_SIZE,
      });
      if (!response.success) return readError(response.error);

      const rawPage = parseCursorPage(response.data);
      if (rawPage === null) return readError('INTERNAL_SERVER');
      const page = boundPage(rawPage.items, rawPage.hasMore);
      const [deckNames, topicNames] = await Promise.all([
        resolveNames(flashcardDeckIds(page.items), async (id) => {
          const deck = await flashcardDeckController.getById(id, ctx);
          return deck.success ? controllerName(deck.data) : null;
        }),
        resolveNames(flashcardTopicIdsOf(page.items), async (id) => {
          const topic = await topicController.getById(id, ctx);
          return topic.success ? controllerName(topic.data) : null;
        }),
      ]);
      const cards = mapDefined(page.items, (raw) => flashcardSummary(raw, deckNames, topicNames));
      traceRead('list_flashcards', 'tool_result', {
        returned: cards.length,
        hasMore: page.hasMore,
      });
      return {
        type: 'flashcard_list' as const,
        flashcards: cards,
        hasMore: page.hasMore,
        nextCursor: page.hasMore ? rawPage.nextCursor : null,
      };
    } catch (error) {
      return thrownReadError(error);
    }
  },
});
