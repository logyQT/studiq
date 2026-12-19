import { questionBankController } from '@studiq/server/controllers/question-bank.controller';
import { questionController } from '@studiq/server/controllers/question.controller';
import { z } from '@studiq/server/lib/zod';
import { QuestionTypeEnum } from '@studiq/server/models/question.model';
import { tool } from 'ai';
import {
  boundPage,
  controllerName,
  currentRequestContext,
  mapDefined,
  parseQuestionPage,
  questionBankIds,
  questionSummary,
  READ_PAGE_SIZE,
  readError,
  resolveNames,
  thrownReadError,
  traceRead,
} from './shared';

export const listQuestionsTool = tool({
  description:
    'List or search the questions the current user can read by text, question bank ID or type. Returns at most 20 questions per call with id, type, content, options, topic names, bank ID and name, and the answer key only when the caller may read it; hasMore and page page through the rest. A question held by an open assessment for the caller is absent.',
  inputSchema: z.object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe('Text to match in question content'),
    bankId: z.uuid().optional().describe('Only questions in this question bank'),
    type: QuestionTypeEnum.optional().describe('Only questions of this type'),
    page: z.number().int().min(1).optional().describe('Page number, starting at 1'),
  }),
  execute: async ({ query, bankId, type, page: requestedPage }) => {
    const ctx = currentRequestContext();
    if (ctx === null) return readError('UNAUTHORIZED');
    const page = requestedPage ?? 1;
    traceRead('list_questions', 'tool_call', {
      hasQuery: query !== undefined,
      hasBankId: bankId !== undefined,
      type: type === undefined ? null : type,
      page,
    });
    try {
      const response = await questionController.list(ctx, {
        ...(query ? { search: query } : {}),
        ...(bankId ? { bankId } : {}),
        ...(type ? { type } : {}),
        page,
        limit: READ_PAGE_SIZE,
      });
      if (!response.success) return readError(response.error);

      const rawPage = parseQuestionPage(response.data);
      if (rawPage === null) return readError('INTERNAL_SERVER');
      const rawHasMore =
        rawPage.total > rawPage.page * rawPage.limit || rawPage.items.length > READ_PAGE_SIZE;
      const bounded = boundPage(rawPage.items, rawHasMore);
      const bankNames = await resolveNames(questionBankIds(bounded.items), async (id) => {
        const bank = await questionBankController.getById(id, ctx);
        return bank.success ? controllerName(bank.data) : null;
      });
      const questions = mapDefined(bounded.items, (raw) => questionSummary(raw, bankNames));
      traceRead('list_questions', 'tool_result', {
        returned: questions.length,
        hasMore: bounded.hasMore,
      });
      return {
        type: 'question_list' as const,
        questions,
        page,
        hasMore: bounded.hasMore,
        total: rawPage.total,
      };
    } catch (error) {
      return thrownReadError(error);
    }
  },
});
