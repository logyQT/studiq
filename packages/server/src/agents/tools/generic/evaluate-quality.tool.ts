import { resolveChatModel } from '@studiq/server/ai/model';
import { estimatePlainTextTokens } from '@studiq/server/ai/token-budget';
import {
  admitNestedCall,
  settleNestedCall,
  type NestedUsage,
} from '@studiq/server/lib/ai/nested-usage';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { normalizeOptionText } from '@studiq/server/lib/question-explanation';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { z } from '@studiq/server/lib/zod';
import { EVALUATE_ANSWER_PROMPT } from '@studiq/server/services/ai-prompts';
import { generateText, tool } from 'ai';

export type EvaluationVerdict = 'correct' | 'partial' | 'incorrect' | 'empty' | 'error';
export type NextDifficulty = 'easier' | 'same' | 'harder';

/** What the grading model must answer with, as JSON. */
const modelVerdictSchema = z.object({
  verdict: z.enum(['correct', 'partial', 'incorrect']),
  feedback: z.string().min(1),
  nextDifficulty: z.enum(['easier', 'same', 'harder']),
});

interface Evaluation {
  type: 'evaluation';
  verdict: EvaluationVerdict;
  /** Only a `correct` verdict passes: an empty, failed or partial answer never reads as a pass. */
  passed: boolean;
  feedback: string;
  nextDifficulty: NextDifficulty;
  /** How the verdict was reached: no model call for an empty or exact answer. */
  graded: 'empty' | 'exact' | 'model' | 'failed' | 'skipped';
  /** Tokens the nested model call used, added to the request's settle. */
  tokens: { input: number; output: number };
}

const NO_TOKENS = { input: 0, output: 0 };

/** A grade the hold could not pay for: it never reads as a pass without a model. */
const SKIPPED_FEEDBACK =
  'The answer was not graded: this request has no token budget left for another model call.';

/** A model answer cut by its output cap cannot hold the verdict JSON. */
const TRUNCATED_FEEDBACK = 'The answer was not graded: the model answer was cut short.';

function note(conversationId: string | undefined, label: string, data: Record<string, unknown>) {
  enqueueTrace({ conversationId, agentName: 'general', eventType: 'tool_call', label, data });
}

function evaluation(
  fields: Omit<Evaluation, 'type' | 'passed' | 'tokens'> & { tokens?: Evaluation['tokens'] },
): Evaluation {
  return {
    type: 'evaluation',
    passed: fields.verdict === 'correct',
    tokens: NO_TOKENS,
    ...fields,
  };
}

/** The first JSON object in the model's text: models wrap it in prose or a code fence. */
function jsonIn(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export const evaluateQualityTool = tool({
  description:
    "Grade a learner's answer to one question and say what to do next. Pass the question, the learner's answer and, when you have it, the expected answer or a rubric. Returns a verdict (correct, partial, incorrect, empty, or error when it could not be graded), short feedback and a hint whether the next question should be easier, the same or harder. An empty answer never passes.",
  inputSchema: z.object({
    question: z.string().describe('The question that was asked'),
    userAnswer: z.string().describe("The learner's answer; may be empty"),
    expectedAnswer: z.string().optional().describe('The answer the question expects, if known'),
    rubric: z.string().optional().describe('What a good answer must contain, for an open question'),
  }),
  execute: async ({ question, userAnswer, expectedAnswer, rubric }): Promise<Evaluation> => {
    const store = conversationStorage.getStore();
    note(store?.conversationId, 'evaluate_quality start', {
      hasExpected: Boolean(expectedAnswer),
      hasRubric: Boolean(rubric),
    });

    // An empty answer is not graded by a model: it cannot pass and costs nothing.
    if (userAnswer.trim() === '') {
      return evaluation({
        verdict: 'empty',
        feedback: 'No answer was given.',
        nextDifficulty: 'easier',
        graded: 'empty',
      });
    }

    // An answer that matches the expected one word for word needs no model either.
    if (expectedAnswer && normalizeOptionText(userAnswer) === normalizeOptionText(expectedAnswer)) {
      return evaluation({
        verdict: 'correct',
        feedback: 'The answer matches the expected one.',
        nextDifficulty: 'harder',
        graded: 'exact',
      });
    }

    const prompt = JSON.stringify({ question, userAnswer, expectedAnswer, rubric });
    const promptTokens = estimatePlainTextTokens(EVALUATE_ANSWER_PROMPT, prompt);
    const grant = admitNestedCall(promptTokens);
    if (!grant) {
      return evaluation({
        verdict: 'error',
        feedback: SKIPPED_FEEDBACK,
        nextDifficulty: 'same',
        graded: 'skipped',
      });
    }

    let settled = false;
    let usage: NestedUsage | undefined;
    try {
      const result = await generateText({
        model: resolveChatModel(),
        system: EVALUATE_ANSWER_PROMPT,
        prompt,
        maxOutputTokens: grant.maxOutputTokens,
        maxRetries: 2,
      });
      usage = result.usage;
      // A nested call never reaches the route's `onFinish`: its usage joins the
      // request's one settle, so the same hold charges it exactly once.
      const tokens = settleNestedCall(grant, usage);
      settled = true;

      if (result.finishReason === 'length') {
        return evaluation({
          verdict: 'error',
          feedback: TRUNCATED_FEEDBACK,
          nextDifficulty: 'same',
          graded: 'skipped',
          tokens,
        });
      }

      const parsed = modelVerdictSchema.safeParse(jsonIn(result.text));
      if (!parsed.success) {
        return evaluation({
          verdict: 'error',
          feedback: 'The answer could not be graded.',
          nextDifficulty: 'same',
          graded: 'failed',
          tokens,
        });
      }
      return evaluation({ ...parsed.data, graded: 'model', tokens });
    } catch (error) {
      // The call threw: it reported no usage and costs nothing.
      if (!settled) settleNestedCall(grant, usage);
      note(store?.conversationId, 'evaluate_quality failed', {
        error: String(error),
      });
      return evaluation({
        verdict: 'error',
        feedback: 'The answer could not be graded.',
        nextDifficulty: 'same',
        graded: 'failed',
      });
    }
  },
});
