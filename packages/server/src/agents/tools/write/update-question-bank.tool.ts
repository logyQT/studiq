import { questionBankController } from '@studiq/server/controllers/question-bank.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { questionBankSummary } from '../read/shared';
import { toolError } from '../shared';
import { questionBankDescriptionSchema, questionBankNameSchema, runWrite } from './shared';

export const updateQuestionBankTool = tool({
  description:
    "Update the name or description of an existing question bank the current user can update. bankId is required; give at least one of name (1-128 characters after trimming) or description (at most 255 characters). This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan.",
  inputSchema: z
    .object({
      bankId: z.uuid().describe('The bank ID returned by list_question_banks or given by the user'),
      name: questionBankNameSchema.optional().describe('The new bank name, 1-128 characters'),
      description: questionBankDescriptionSchema
        .optional()
        .describe('The new bank description, at most 255 characters'),
    })
    .refine((value) => value.name !== undefined || value.description !== undefined, {
      message: 'Give at least one of name or description',
    }),
  needsApproval: true,
  execute: ({ bankId, name, description }) => {
    if (name === undefined && description === undefined) {
      return toolError('UNPROCESSABLE_ENTITY');
    }
    return runWrite({
      toolName: 'update_question_bank',
      callData: {
        bankId,
        hasName: name !== undefined,
        hasDescription: description !== undefined,
      },
      load: (ctx) =>
        questionBankController.update(
          bankId,
          {
            ...(name !== undefined ? { name } : {}),
            ...(description !== undefined ? { description } : {}),
          },
          ctx,
        ),
      map: (data) => {
        const bank = questionBankSummary(data);
        return bank ? { type: 'question_bank_updated' as const, bank } : null;
      },
      traceResult: (output) => ({ bankId: output.bank.id }),
    });
  },
});
