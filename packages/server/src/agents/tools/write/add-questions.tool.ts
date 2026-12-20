import { questionTransferController } from '@studiq/server/controllers/question-transfer.controller';
import { isRecord, readNumber } from '@studiq/server/lib/record';
import {
  ANSWERS_FIELD_DESCRIPTION,
  EXPLANATION_FIELD_DESCRIPTION,
  MODEL_ANSWER_FIELD_DESCRIPTION,
  QUESTION_TYPES_LIST,
} from '@studiq/server/lib/question-types';
import { z } from '@studiq/server/lib/zod';
import { TransferQuestionWriteSchema } from '@studiq/server/models/question-transfer.model';
import { tool } from 'ai';
import { batchSizeError, QUESTION_ADD_MAX, runWrite } from './shared';

export const addQuestionsTool = tool({
  description: `Add 1-30 questions to an existing question bank the current user can update. bankId is required. Question types: ${QUESTION_TYPES_LIST}. answers: ${ANSWERS_FIELD_DESCRIPTION}. explanation: ${EXPLANATION_FIELD_DESCRIPTION}. modelAnswer: ${MODEL_ANSWER_FIELD_DESCRIPTION}. content is at most 255 characters. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan limits (including the question count limit). A call outside 1-30 questions is refused with UNPROCESSABLE_ENTITY; split a larger request into batches.`,
  inputSchema: z.object({
    bankId: z
      .uuid()
      .describe('The target bank ID returned by list_question_banks or given by the user'),
    questions: z
      .array(TransferQuestionWriteSchema)
      .min(1)
      .max(QUESTION_ADD_MAX)
      .describe('One to thirty questions to add'),
  }),
  needsApproval: true,
  execute: ({ bankId, questions }) => {
    const sizeError = batchSizeError(questions.length, QUESTION_ADD_MAX);
    if (sizeError) return sizeError;
    return runWrite({
      toolName: 'add_questions',
      callData: { bankId, count: questions.length },
      load: (ctx) => questionTransferController.importQuestions(bankId, { questions }, ctx),
      map: (data) => {
        const added = isRecord(data) ? readNumber(data, 'imported') : undefined;
        if (added === undefined) return null;
        return { type: 'questions_added' as const, bankId, added };
      },
      traceResult: (output) => ({ bankId, added: output.added }),
    });
  },
});
