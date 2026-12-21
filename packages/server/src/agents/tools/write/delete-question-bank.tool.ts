import { questionBankController } from '@studiq/server/controllers/question-bank.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { runWrite } from './shared';

export const deleteQuestionBankTool = tool({
  description:
    "Delete an existing question bank the current user can delete. bankId is required. The questions in the bank are deleted with it. A bank bound to a published assessment is refused with CONFLICT and stays. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and the existing delete guard.",
  inputSchema: z.object({
    bankId: z.uuid().describe('The bank ID returned by list_question_banks or given by the user'),
  }),
  needsApproval: true,
  execute: ({ bankId }) =>
    runWrite({
      toolName: 'delete_question_bank',
      callData: { bankId },
      load: (ctx) => questionBankController.delete(bankId, ctx),
      map: () => ({ type: 'question_bank_deleted' as const, bankId }),
      traceResult: () => ({ bankId }),
    }),
});
