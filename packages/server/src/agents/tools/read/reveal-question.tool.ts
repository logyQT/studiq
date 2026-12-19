import { questionController } from '@studiq/server/controllers/question.controller';
import { isRecord, readString } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { currentRequestContext, readError, thrownReadError, traceRead } from './shared';

export const revealQuestionTool = tool({
  description:
    "Reveal one question's explanation, model answer, accepted spellings and optionally the correct option IDs through the study-sheet reveal path. Use it only when the user asks to see an answer. A held or unreadable question answers NOT_FOUND, and the reveal is recorded in the exposure ledger.",
  inputSchema: z.object({
    questionId: z.uuid().describe('The question ID to reveal'),
    includeCorrectOptions: z
      .boolean()
      .optional()
      .describe('Also return the correct option IDs when the user wants to check the answer'),
  }),
  execute: async ({ questionId, includeCorrectOptions }) => {
    const ctx = currentRequestContext();
    if (ctx === null) return readError('UNAUTHORIZED');
    traceRead('reveal_question', 'tool_call', {
      questionId,
      includeCorrectOptions: includeCorrectOptions === true,
    });
    try {
      const response = await questionController.studyReveal(
        questionId,
        includeCorrectOptions === undefined ? {} : { includeKey: includeCorrectOptions },
        ctx,
      );
      if (!response.success) return readError(response.error);

      const data = response.data;
      if (!isRecord(data)) return readError('INTERNAL_SERVER');
      const questionType = readString(data, 'type');
      if (questionType === undefined) return readError('INTERNAL_SERVER');
      const correctOptionIds = Array.isArray(data.correctOptionIds)
        ? data.correctOptionIds.filter((id): id is string => typeof id === 'string')
        : [];
      const acceptedAnswers = Array.isArray(data.acceptedAnswers)
        ? data.acceptedAnswers.filter((answer): answer is string => typeof answer === 'string')
        : [];
      traceRead('reveal_question', 'tool_result', {
        questionId,
        includedKey: correctOptionIds.length > 0 || acceptedAnswers.length > 0,
      });
      return {
        type: 'question_answer' as const,
        questionId,
        questionType,
        explanation: readString(data, 'explanation') ?? null,
        modelAnswer: readString(data, 'modelAnswer') ?? null,
        correctOptionIds,
        acceptedAnswers,
      };
    } catch (error) {
      return thrownReadError(error);
    }
  },
});
