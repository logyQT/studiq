import { flashcardDeckController } from '@studiq/server/controllers/flashcard-deck.controller';
import { tool } from 'ai';
import { cursorListInput, cursorListQuery, deckSummary, runCursorList } from './shared';

export const listDecksTool = tool({
  description:
    'List or search the flashcard decks the current user can read. Matches the query against deck names and descriptions. Returns at most 20 decks per call with id, name, description, card count and visibility; hasMore and nextCursor page through the rest.',
  inputSchema: cursorListInput('Text to match in deck names and descriptions'),
  execute: ({ query, cursor }) =>
    runCursorList({
      toolName: 'list_decks',
      callData: { hasQuery: query !== undefined, hasCursor: cursor !== undefined },
      load: (ctx) => flashcardDeckController.list(cursorListQuery(query, cursor), ctx),
      map: deckSummary,
      build: (list) => ({
        type: 'deck_list' as const,
        decks: list.items,
        hasMore: list.hasMore,
        nextCursor: list.nextCursor,
        ...(list.total !== undefined ? { total: list.total } : {}),
      }),
    }),
});
