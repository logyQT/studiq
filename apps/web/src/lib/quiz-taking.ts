import { quizAttemptController } from '@studiq/server/controllers/quiz-attempt.controller';
import { readAppCaller } from '@/lib/app-caller';
import type { DraftQuestion, QuizDraftAnswer } from '@/lib/quiz-draft';
import { isRecord } from '@/lib/unknown-value';

/** Verdicts of already checked answers, restored after a reload of immediate feedback. */
export interface CheckFeedback {
  questionId: string;
  correct: boolean | null;
  correctOptionIds: string[];
  acceptedAnswers: string[];
  explanation: string | null;
  modelAnswer: string | null;
}

export interface QuizTakingQuestion extends DraftQuestion {
  content: string;
  question_answers: Array<{ id: string; content: string }>;
}

/** The in-progress attempt payload the taking page receives from the server. */
export interface QuizTakingAttempt {
  id: string;
  score: number;
  total_questions: number;
  completed_at: string | null;
  config: { feedbackMode?: 'standard' | 'immediate' } | null;
  questions: QuizTakingQuestion[];
  answers: Record<string, QuizDraftAnswer>;
  /** Verdicts of already checked answers, restored after a reload of immediate feedback. */
  checkedAnswers?: Record<string, CheckFeedback>;
  /** Items a published assessment holds right now; absent when none is held. */
  heldCount?: number;
  heldUntil?: string | null;
}

export type QuizTakingLoad =
  { kind: 'attempt'; attempt: QuizTakingAttempt } | { kind: 'completed' } | { kind: 'not_found' };

/**
 * Load the signed-in student's attempt on the server with the caller's verified
 * context and the same `quizAttemptController.getDetails` service path the API
 * route uses.
 *
 * A completed attempt reports `completed` so the page redirects before its
 * answer key can cross the server/client boundary. Every failure maps to the
 * not-found state; the page must not answer 500 for a missing or unreadable row.
 */
export async function loadQuizTakingAttempt(attemptId: string): Promise<QuizTakingLoad> {
  const caller = await readAppCaller();
  if (!caller?.ctx) return { kind: 'not_found' };

  try {
    const response = await quizAttemptController.getDetails(attemptId, caller.ctx);
    if (!response.success || !isRecord(response.data)) return { kind: 'not_found' };
    if (response.data.completed_at) return { kind: 'completed' };
    return {
      kind: 'attempt',
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the controller data is the quizAttemptService detail payload; the page owns this view of the contract
      attempt: response.data as unknown as QuizTakingAttempt,
    };
  } catch {
    return { kind: 'not_found' };
  }
}
