/**
 * The end-of-session body. A queue that runs out and an early exit end the same
 * way: the held ratings are flushed, the summary is shown in place, one
 * `flashcard_study_sessions` row is written and the study caches are
 * invalidated (#1913, #1914).
 *
 * The pieces live here, outside the client component, so the decision and the
 * order of the writes have a named test.
 */

/** Longest session the API stores; `CompleteSessionSchema` caps `durationMs` here. */
export const MAX_SESSION_MS = 7_200_000;

export interface SessionSummary {
  cardsStudied: number;
  cardsCorrect: number;
  durationMs: number;
  mode: string;
}

export interface SessionEnd {
  sessionId: string;
  startedAt: number;
  endedAt: number;
  cardsStudied: number;
  cardsCorrect: number;
  deckIds: string[];
  mode: string;
}

/**
 * A tab left open overnight is not a 20-hour session, and the API refuses a
 * duration below 1 ms (`durationMs` is positive in `CompleteSessionSchema`), so
 * a rating and the exit in the same millisecond still stores a row.
 */
export function sessionDurationMs(startedAt: number, endedAt: number): number {
  return Math.max(1, Math.min(endedAt - startedAt, MAX_SESSION_MS));
}

export function sessionSummary(end: SessionEnd): SessionSummary {
  return {
    cardsStudied: end.cardsStudied,
    cardsCorrect: end.cardsCorrect,
    durationMs: sessionDurationMs(end.startedAt, end.endedAt),
    mode: end.mode,
  };
}

/** The body `POST /api/v1/flashcards/practice/sessions/complete` stores. */
export function sessionCompletionBody(end: SessionEnd) {
  return {
    sessionId: end.sessionId,
    startedAt: new Date(end.startedAt).toISOString(),
    completedAt: new Date(end.endedAt).toISOString(),
    durationMs: sessionDurationMs(end.startedAt, end.endedAt),
    cardsStudied: end.cardsStudied,
    cardsCorrect: end.cardsCorrect,
    deckIds: end.deckIds,
    mode: end.mode,
  };
}

/** What Exit Session does, decided from state alone. */
export type ExitOutcome = 'finalise' | 'leave';

/**
 * A session with no rated card has nothing to store, so it leaves without a
 * summary or a row. A session that already finalised has its summary on screen
 * and must not insert a second row: `flashcard_study_sessions` is keyed by the
 * client session id.
 */
export function exitOutcome(input: { cardsStudied: number; finalised: boolean }): ExitOutcome {
  if (input.finalised) return 'leave';
  return input.cardsStudied > 0 ? 'finalise' : 'leave';
}

export interface FinaliseDeps {
  /** Sends every held rating. `false` when the server did not take them. */
  flush(): Promise<boolean>;
  showSummary(summary: SessionSummary): void;
  completeSession(body: ReturnType<typeof sessionCompletionBody>): Promise<unknown>;
  invalidate(): void;
  notifySaveFailed(): void;
}

export interface FinaliseResult {
  flushed: boolean;
}

export async function finaliseSession(
  deps: FinaliseDeps,
  end: SessionEnd,
): Promise<FinaliseResult> {
  const flushed = await deps.flush();
  // A failed flush leaves the ratings only in memory. The student must hear it
  // on the exit path too, or the session ends as if nothing was lost (#1910
  // keeps the retry itself; this only refuses the silence).
  if (!flushed) deps.notifySaveFailed();

  deps.showSummary(sessionSummary(end));

  try {
    await deps.completeSession(sessionCompletionBody(end));
  } catch {
    // The row is best effort: the summary and the refreshed counts must land
    // even when the insert fails.
  }

  deps.invalidate();
  return { flushed };
}
