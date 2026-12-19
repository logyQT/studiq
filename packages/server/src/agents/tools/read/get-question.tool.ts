import { questionBankController } from '@studiq/server/controllers/question-bank.controller';
import { questionController } from '@studiq/server/controllers/question.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import {
  controllerName,
  currentRequestContext,
  questionBankIds,
  questionSummary,
  readError,
  resolveNames,
  thrownReadError,
  traceRead,
} from './shared';

export const getQuestionTool = tool({
  description:
    'Read one question the current user can read by its question ID. Returns id, type, content, options, topic names, bank ID and name, and the answer key only when the caller may read it. A deleted, unreadable or held question answers NOT_FOUND.',
  inputSchema: z.object({
    questionId: z
      .uuid()
      .describe('The question ID returned by list_questions or given by the user'),
  }),
  execute: async ({ questionId }) => {
    const ctx = currentRequestContext();
    if (ctx === null) return readError('UNAUTHORIZED');
    traceRead('get_question', 'tool_call', { questionId });
    try {
      const response = await questionController.getById(questionId, ctx);
      if (!response.success) return readError(response.error);

      const raw = response.data;
      const bankNames = await resolveNames(questionBankIds([raw]), async (id) => {
        const bank = await questionBankController.getById(id, ctx);
        return bank.success ? controllerName(bank.data) : null;
      });
      const question = questionSummary(raw, bankNames);
      if (question === null) return readError('INTERNAL_SERVER');
      traceRead('get_question', 'tool_result', { questionId });
      return { type: 'question' as const, question };
    } catch (error) {
      return thrownReadError(error);
    }
  },
});
