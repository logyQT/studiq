import { topicController } from '@studiq/server/controllers/topic.controller';
import { tool } from 'ai';
import { cursorListInput, cursorListQuery, runCursorList, topicSummary } from './shared';

export const listTopicsTool = tool({
  description:
    'List or search the topics the current user can read. Matches the query against topic names. Returns at most 20 topics per call with id, name, flashcardCount and visibility; hasMore and nextCursor page through the rest.',
  inputSchema: cursorListInput('Text to match in topic names'),
  execute: ({ query, cursor }) =>
    runCursorList({
      toolName: 'list_topics',
      callData: { hasQuery: query !== undefined, hasCursor: cursor !== undefined },
      load: (ctx) => topicController.list(cursorListQuery(query, cursor), ctx),
      map: topicSummary,
      build: (list) => ({
        type: 'topic_list' as const,
        topics: list.items,
        hasMore: list.hasMore,
        nextCursor: list.nextCursor,
        ...(list.total !== undefined ? { total: list.total } : {}),
      }),
    }),
});
