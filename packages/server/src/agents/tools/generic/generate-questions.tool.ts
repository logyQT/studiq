import { conversationStorage } from '@studiq/server/lib/conversation-context';
import {
  ANSWERS_FIELD_DESCRIPTION,
  EXPLANATION_FIELD_DESCRIPTION,
  MODEL_ANSWER_FIELD_DESCRIPTION,
  QUESTION_TYPES_LIST,
} from '@studiq/server/lib/question-types';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { z } from '@studiq/server/lib/zod';
import { QuestionTypeEnum } from '@studiq/server/models/question.model';
import {
  TransferQuestionSchema,
  type TransferQuestion,
} from '@studiq/server/models/question-transfer.model';
import { tool } from 'ai';

/** Most questions one call may carry: a longer set is written in several calls. */
const GENERATED_QUESTIONS_MAX = 30;
/** How many problems the answer lists, so a bad batch does not flood the next prompt. */
const ISSUES_REPORTED = 10;

const answerSchema = z.object({
  content: z.string().describe('The option text or accepted spelling, at most 255 characters'),
  isCorrect: z.boolean().describe('true for a correct option or accepted spelling'),
});

const questionSchema = z.object({
  type: QuestionTypeEnum,
  content: z.string().describe('The question, at most 255 characters'),
  answers: z.array(answerSchema).optional().describe(ANSWERS_FIELD_DESCRIPTION),
  explanation: z.string().optional().describe(EXPLANATION_FIELD_DESCRIPTION),
  modelAnswer: z.string().optional().describe(MODEL_ANSWER_FIELD_DESCRIPTION),
  topics: z.array(z.string()).optional().describe('Up to 10 short topic names'),
});

/** One question that did not pass, in terms the model can act on. */
interface QuestionIssue {
  question: number;
  field: string;
  code: string;
}

export const generateQuestionsTool = tool({
  description: `Write study questions (${QUESTION_TYPES_LIST}) on a topic or from given material. The model writes the questions directly in the tool call; this tool validates each one against the question rules and returns the valid ones for the user to review. Nothing is saved: the user accepts or discards each question and chooses the bank. Use it for questions, quizzes and practice tests, not for flashcards or notes.`,
  inputSchema: z.object({
    task: z.string().describe('The user request or the topic the questions are about'),
    questions: z
      .array(questionSchema)
      .max(GENERATED_QUESTIONS_MAX)
      .describe('The questions, in the order they should be shown'),
  }),
  execute: ({ task, questions }) => {
    try {
      const cid = conversationStorage.getStore()?.conversationId;

      enqueueTrace({
        conversationId: cid,
        agentName: 'general',
        eventType: 'tool_call',
        label: 'generate_questions start',
        data: { task: task.slice(0, 100), inputCount: questions.length },
      });

      const valid: TransferQuestion[] = [];
      const issues: QuestionIssue[] = [];
      for (const [index, candidate] of questions.entries()) {
        const result = TransferQuestionSchema.safeParse(candidate);
        if (result.success) {
          valid.push(result.data);
          continue;
        }
        for (const problem of result.error.issues) {
          issues.push({
            question: index + 1,
            field: String(problem.path[0] ?? 'question'),
            code: problem.message,
          });
        }
      }
      const dropped = questions.length - valid.length;

      enqueueTrace({
        conversationId: cid,
        agentName: 'general',
        eventType: 'tool_result',
        label: 'generate_questions end',
        data: { questionCount: valid.length, dropped },
      });

      if (valid.length === 0) {
        const listed = issues
          .slice(0, ISSUES_REPORTED)
          .map((issue) => `question ${issue.question} ${issue.field}: ${issue.code}`)
          .join('; ');
        return {
          type: 'error' as const,
          error: `None of the questions passed validation, write them again. ${listed}`,
        };
      }

      return {
        type: 'questions' as const,
        questions: valid,
        dropped,
        issues: issues.slice(0, ISSUES_REPORTED),
      };
    } catch (error) {
      return { type: 'error' as const, error: String(error) };
    }
  },
});
