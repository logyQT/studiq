import { questionBankController } from '@studiq/server/controllers/question-bank.controller';
import { tool } from 'ai';
import { cursorListInput, cursorListQuery, questionBankSummary, runCursorList } from './shared';

export const listQuestionBanksTool = tool({
  description:
    'List or search the question banks the current user can read by bank name. Returns at most 20 banks per call with id, name, description, question count and visibility; hasMore and nextCursor page through the rest.',
  inputSchema: cursorListInput('Text to match in question bank names'),
  execute: ({ query, cursor }) =>
    runCursorList({
      toolName: 'list_question_banks',
      callData: { hasQuery: query !== undefined, hasCursor: cursor !== undefined },
      load: (ctx) => questionBankController.list(cursorListQuery(query, cursor), ctx),
      map: questionBankSummary,
      build: (list) => ({
        type: 'question_bank_list' as const,
        questionBanks: list.items,
        hasMore: list.hasMore,
        nextCursor: list.nextCursor,
        ...(list.total !== undefined ? { total: list.total } : {}),
      }),
    }),
});
