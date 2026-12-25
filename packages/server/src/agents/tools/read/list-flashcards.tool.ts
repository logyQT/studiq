import { flashcardDeckController } from '@studiq/server/controllers/flashcard-deck.controller';
import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { topicController } from '@studiq/server/controllers/topic.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { WRITE_BATCH_MAX } from '../write/shared';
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

const FLASHCARD_SORT_COLUMNS = ['created_at', 'front', 'back', 'updated_at'] as const;

export const listFlashcardsTool = tool({
  description:
    'List or search the flashcards the current user can read, by text in the front or back, by one or more deck IDs, by one or more topic IDs, or only untagged cards. Returns at most 20 cards per call with id, front, back, deck ID and name, and topic names; hasMore and nextCursor page through the rest. untagged and topicIds cannot be combined.',
  inputSchema: z
    .object({
      query: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .optional()
        .describe('Text to match in the card front or back'),
      deckIds: z
        .array(z.uuid())
        .min(1)
        .max(WRITE_BATCH_MAX)
        .optional()
        .describe('Only cards in these decks'),
      topicIds: z
        .array(z.uuid())
        .min(1)
        .max(WRITE_BATCH_MAX)
        .optional()
        .describe('Only cards linked to any of these topics'),
      untagged: z.boolean().optional().describe('Only cards with no topic assignment'),
      sortBy: z.enum(FLASHCARD_SORT_COLUMNS).optional().describe('Field to sort by'),
      sortOrder: z.enum(['asc', 'desc']).optional().describe('Sort direction'),
      cursor: z.string().optional().describe('The nextCursor returned by the previous page'),
    })
    .refine((value) => !(value.untagged === true && (value.topicIds?.length ?? 0) > 0), {
      message: 'untagged cannot be combined with topicIds',
    }),
  execute: async ({ query, deckIds, topicIds, untagged, sortBy, sortOrder, cursor }) => {
    const ctx = currentRequestContext();
    if (ctx === null) return readError('UNAUTHORIZED');
    if (untagged === true && topicIds && topicIds.length > 0) {
      return readError('UNPROCESSABLE_ENTITY');
    }
    if (
      (deckIds && deckIds.length > WRITE_BATCH_MAX) ||
      (topicIds && topicIds.length > WRITE_BATCH_MAX)
    ) {
      return readError('UNPROCESSABLE_ENTITY');
    }
    traceRead('list_flashcards', 'tool_call', {
      hasQuery: query !== undefined,
      hasDeckIds: deckIds !== undefined,
      hasTopicIds: topicIds !== undefined,
      hasUntagged: untagged !== undefined,
      hasSortBy: sortBy !== undefined,
      hasSortOrder: sortOrder !== undefined,
      hasCursor: cursor !== undefined,
    });
    try {
      const response = await flashcardController.list(ctx, {
        ...(query ? { q: query } : {}),
        ...(deckIds ? { deckIds } : {}),
        ...(topicIds ? { topicIds } : {}),
        ...(untagged !== undefined ? { untagged } : {}),
        ...(sortBy ? { sortBy } : {}),
        ...(sortOrder ? { sortOrder } : {}),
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
