/**
 * Scheduling rules of adaptive question practice (#2003). Pure: no database and no clock of its
 * own, so the queue reads and the submit path share one answer to "what happens next".
 */

/** Days until the next review after a correct answer, by the stage the answer reaches. */
const INTERVAL_DAYS = [1, 1, 3, 7, 14, 30, 60] as const;
const MAX_STAGE = INTERVAL_DAYS.length - 1;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface QuestionScheduleState {
  stage: number;
  dueAt: Date;
  questionVersion: number;
  introducedAt: Date;
  /** Set only when a `new` quiz served the question; the daily budget counts these. */
  servedNewAt: Date | null;
  lastAnsweredAt: Date | null;
  lastWasCorrect: boolean | null;
  lapses: number;
  lastWrongAt: Date | null;
}

interface SubmittedAnswer {
  correct: boolean;
  /** The question's version at the time of the answer. */
  questionVersion: number;
  now: Date;
}

const NO_ANSWER = { lastAnsweredAt: null, lastWasCorrect: null, lapses: 0, lastWrongAt: null };

function freshState(questionVersion: number, now: Date): QuestionScheduleState {
  return {
    stage: 0,
    dueAt: now,
    questionVersion,
    introducedAt: now,
    servedNewAt: null,
    ...NO_ANSWER,
  };
}

/** The row a `new` quiz writes when it serves a question for the first time. */
export function initialNewState(questionVersion: number, now: Date): QuestionScheduleState {
  return { ...freshState(questionVersion, now), servedNewAt: now };
}

/** The state after a submitted answer; `null` means the question has no row yet. */
export function transition(
  state: QuestionScheduleState | null,
  { correct, questionVersion, now }: SubmittedAnswer,
): QuestionScheduleState {
  const stored = state === null ? freshState(questionVersion, now) : state;
  // An edited question is a different question: its history no longer describes it.
  const current =
    stored.questionVersion === questionVersion ? stored : { ...stored, stage: 0, ...NO_ANSWER };
  const stage = correct ? Math.min(current.stage + 1, MAX_STAGE) : 0;

  return {
    ...current,
    stage,
    dueAt: new Date(now.getTime() + INTERVAL_DAYS[stage]! * DAY_MS),
    questionVersion,
    lastAnsweredAt: now,
    lastWasCorrect: correct,
    lapses: correct ? current.lapses : current.lapses + 1,
    lastWrongAt: correct ? current.lastWrongAt : now,
  };
}

export type LearnCandidate = Pick<
  QuestionScheduleState,
  'lastWasCorrect' | 'lastWrongAt' | 'lapses' | 'dueAt'
> & { questionId: string };

/** Wrong first, then unanswered, then correct. */
function learnGroup({ lastWasCorrect }: LearnCandidate): number {
  if (lastWasCorrect === false) return 0;
  return lastWasCorrect === null ? 1 : 2;
}

/** Sort comparator of the `learn` queue. It is total, so the order is deterministic. */
export function compareForLearn(a: LearnCandidate, b: LearnCandidate): number {
  const group = learnGroup(a);
  const byGroup = group - learnGroup(b);
  if (byGroup !== 0) return byGroup;

  const within =
    group === 0
      ? (b.lastWrongAt?.getTime() ?? 0) - (a.lastWrongAt?.getTime() ?? 0) || b.lapses - a.lapses
      : a.dueAt.getTime() - b.dueAt.getTime();

  return within || a.questionId.localeCompare(b.questionId);
}

/** How many new questions the caller may still start today (UTC). */
export function newRemaining(newQuestionsPerDay: number, servedNewToday: number): number {
  return Math.max(0, newQuestionsPerDay - servedNewToday);
}
