import { questionController } from '@studiq/server/controllers/question.controller';
import { isRecord, readString } from '@studiq/server/lib/record';
import { questionTransferAnswerIssues } from '@studiq/server/lib/question-explanation';
import {
  ANSWERS_FIELD_DESCRIPTION,
  EXPLANATION_FIELD_DESCRIPTION,
  MODEL_ANSWER_FIELD_DESCRIPTION,
  QUESTION_TYPES_LIST,
} from '@studiq/server/lib/question-types';
import { tool } from 'ai';
import { toolError } from '../shared';
import { runWrite, updateQuestionPatchSchema } from './shared';

export const updateQuestionTool = tool({
  description: `Update one existing question the current user can update. questionId is required; give at least one of type, content (1-255 characters), answers (at most 10), explanation (at most 2040 characters) or modelAnswer (at most 2040 characters). type and answers must be given together. Question types: ${QUESTION_TYPES_LIST}. answers: ${ANSWERS_FIELD_DESCRIPTION}. explanation: ${EXPLANATION_FIELD_DESCRIPTION}. modelAnswer: ${MODEL_ANSWER_FIELD_DESCRIPTION}. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation, authoring rules and plan. The result never includes the answer key.`,
  inputSchema: updateQuestionPatchSchema,
  needsApproval: true,
  execute: ({ questionId, type, content, answers, explanation, modelAnswer }) => {
    const hasField =
      type !== undefined ||
      content !== undefined ||
      answers !== undefined ||
      explanation !== undefined ||
      modelAnswer !== undefined;
    if (!hasField) return toolError('UNPROCESSABLE_ENTITY');
    if (type !== undefined && answers === undefined) return toolError('UNPROCESSABLE_ENTITY');
    if (type === undefined && answers !== undefined) return toolError('UNPROCESSABLE_ENTITY');
    if (
      type !== undefined &&
      answers !== undefined &&
      questionTransferAnswerIssues(type, answers).length > 0
    ) {
      return toolError('UNPROCESSABLE_ENTITY');
    }
    return runWrite({
      toolName: 'update_question',
      callData: {
        questionId,
        hasType: type !== undefined,
        hasContent: content !== undefined,
        hasAnswers: answers !== undefined,
        answerCount: answers?.length ?? 0,
        hasExplanation: explanation !== undefined,
        hasModelAnswer: modelAnswer !== undefined,
      },
      load: (ctx) =>
        questionController.update(
          questionId,
          {
            ...(type !== undefined ? { type } : {}),
            ...(content !== undefined ? { content } : {}),
            ...(answers !== undefined
              ? {
                  answers: answers.map((answer, orderIndex) => ({
                    content: answer.content,
                    isCorrect: answer.isCorrect,
                    orderIndex,
                  })),
                }
              : {}),
            ...(explanation !== undefined ? { explanation } : {}),
            ...(modelAnswer !== undefined ? { modelAnswer } : {}),
          },
          ctx,
        ),
      map: (data) => {
        if (!isRecord(data)) return null;
        const questionType = readString(data, 'type');
        const updatedContent = readString(data, 'content');
        const bankId = readString(data, 'bank_id');
        if (questionType === undefined || updatedContent === undefined || bankId === undefined) {
          return null;
        }
        return {
          type: 'question_updated' as const,
          questionId,
          questionType,
          content: updatedContent,
          bankId,
        };
      },
      traceResult: (output) => ({
        questionId: output.questionId,
        questionType: output.questionType,
        bankId: output.bankId,
      }),
    });
  },
});
