import { questionBankController } from '@studiq/server/controllers/question-bank.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { questionBankSummary } from '../read/shared';
import { questionBankDescriptionSchema, questionBankNameSchema, runWrite } from './shared';

export const createQuestionBankTool = tool({
  description:
    "Create a new personal question bank for the current user. name is 1-128 characters after trimming; description is optional and at most 255 characters. The bank is always personal (no group sharing). This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan limits (including the question bank count limit).",
  inputSchema: z.object({
    name: questionBankNameSchema.describe('The question bank name, 1-128 characters'),
    description: questionBankDescriptionSchema
      .optional()
      .describe('Optional question bank description, at most 255 characters'),
  }),
  needsApproval: true,
  execute: ({ name, description }) =>
    runWrite({
      toolName: 'create_question_bank',
      callData: { hasDescription: description !== undefined },
      load: (ctx) =>
        questionBankController.create(
          { name, ...(description !== undefined ? { description } : {}) },
          ctx,
        ),
      map: (data) => {
        const bank = questionBankSummary(data);
        return bank ? { type: 'question_bank_created' as const, bank } : null;
      },
      traceResult: (output) => ({ bankId: output.bank.id }),
    }),
});
