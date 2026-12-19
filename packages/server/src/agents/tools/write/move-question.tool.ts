import { questionController } from '@studiq/server/controllers/question.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { runWrite } from './shared';

export const moveQuestionTool = tool({
  description:
    "Move one existing question to another question bank the current user can update. questionId and targetBankId are required. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan; a missing or unreadable target bank is refused with NOT_FOUND.",
  inputSchema: z.object({
    questionId: z
      .uuid()
      .describe('The question ID returned by list_questions or given by the user'),
    targetBankId: z
      .uuid()
      .describe('The target bank ID returned by list_question_banks or given by the user'),
  }),
  needsApproval: true,
  execute: ({ questionId, targetBankId }) =>
    runWrite({
      toolName: 'move_question',
      callData: { questionId, targetBankId },
      load: (ctx) => questionController.update(questionId, { bankId: targetBankId }, ctx),
      map: () => ({ type: 'question_moved' as const, questionId, targetBankId }),
      traceResult: () => ({ questionId, targetBankId }),
    }),
});
