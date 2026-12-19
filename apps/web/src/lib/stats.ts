import { QUESTION_TYPES } from '@studiq/server/lib/question-types';
import type { DailyActivityItem, TeacherStatsResponse } from '@studiq/server/models/stats.model';

/**
 * Window of the per-group results on the teacher dashboard, and the page size of
 * its activity feed. The sidebar warm-up (`@/lib/nav-prefetch`) reads the same
 * pair, so the prefetched entry is the key the destination page observes.
 */
export const TEACHER_RESULT_DAYS = 30;
export const TEACHER_FEED_LIMIT = 10;

/**
 * „Powtórki w tym tygodniu” / „Poprawne” are a fixed last-7-days metric: the
 * 7 dni / 30 dni / 1 rok switch only recalcs the chart (#383). Keep this window
 * in sync with the server's rolling `range=7d` boundary in
 * `stats.service.getActivity` (`now - 7 * 24h`).
 */
const WEEKLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Inclusive start (UTC `YYYY-MM-DD`) of the fixed weekly window. */
export function weeklyWindowStart(now: number = Date.now()): string {
  return new Date(now - WEEKLY_WINDOW_MS).toISOString().slice(0, 10);
}

export interface WeeklyActivity {
  reviews: number;
  correct: number;
}

/**
 * Sums only the last-7-days rows of an activity payload, whatever chart range it
 * was fetched for, so the weekly cards never follow the range selector (#383).
 */
export function summarizeWeeklyActivity(
  items: DailyActivityItem[] | undefined | null,
  now: number = Date.now(),
): WeeklyActivity {
  const start = weeklyWindowStart(now);
  let reviews = 0;
  let correct = 0;

  for (const day of items ?? []) {
    if (day.date < start) continue;
    reviews += day.reviews_count;
    correct += day.reviews_correct;
  }

  return { reviews, correct };
}

/**
 * Today's reviews from an activity payload, whatever chart range it was fetched
 * for. The „Dzienny cel” card compares the count against the daily goal, so the
 * boundary is the same UTC `YYYY-MM-DD` date the activity rows use.
 */
export function todayReviewCount(
  items: DailyActivityItem[] | undefined | null,
  now: number = Date.now(),
): number {
  const today = new Date(now).toISOString().slice(0, 10);
  let reviews = 0;

  for (const day of items ?? []) {
    if (day.date !== today) continue;
    reviews += day.reviews_count;
  }

  return reviews;
}

/**
 * Question types shown first in the content-stats breakdown, in product order.
 * The shared contract lists the product types; any type seen in the data but
 * missing here is appended afterwards.
 */
const QUESTION_TYPE_ORDER = QUESTION_TYPES;

/** Common catalogue key for a known question type, or the raw label fallback. */
export function questionTypeMessageKey(key: string): string {
  const known: readonly string[] = QUESTION_TYPE_ORDER;
  return known.includes(key) ? `question_type_${key}` : key.replaceAll('_', ' ');
}

/**
 * Stable `[type, count]` ordering for the „Pytania według typu” card, so the
 * rows do not reshuffle between the global view and a filtered subject.
 */
export function orderedQuestionTypeEntries(byType: Record<string, number>): Array<{
  key: string;
  count: number;
}> {
  const known: readonly string[] = QUESTION_TYPE_ORDER;
  const ordered: Array<{ key: string; count: number }> = [];

  for (const key of [
    ...QUESTION_TYPE_ORDER,
    ...Object.keys(byType)
      .filter((other) => !known.includes(other))
      .toSorted((a, b) => a.localeCompare(b)),
  ]) {
    const count = byType[key];
    if (count !== undefined) ordered.push({ key, count });
  }

  return ordered;
}

/** Payload the content-stats page needs; aliases the API contract. */
export type TeacherStatsPayload = TeacherStatsResponse;

/**
 * Unwraps `{ success: true, data }` from the stats API and rejects error envelopes
 * (`{ success: false, error }`) and payloads the page cannot render. Returns null so
 * callers can keep their last good payload instead of putting an error body in state.
 */
export function parseTeacherStatsResponse(body: unknown): TeacherStatsPayload | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  const envelope = body as { success?: unknown; data?: unknown };
  if (envelope.success === false) return null;

  // Keeps the old `data ?? body` behaviour for an unwrapped payload.
  const candidate = 'data' in envelope ? envelope.data : body;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;

  const payload = candidate as Partial<TeacherStatsPayload>;
  if (typeof payload.totalQuestions !== 'number' || typeof payload.totalFlashcards !== 'number') {
    return null;
  }

  const subject = payload.subject;
  if (!subject?.byType) return null;
  if (typeof subject.byType !== 'object' || Array.isArray(subject.byType)) return null;

  const bySubject = payload.bySubject;
  if (!Array.isArray(bySubject)) return null;

  // Rebuilt from the validated members instead of asserted, so the return type is
  // proven by the checks above rather than claimed.
  return {
    totalQuestions: payload.totalQuestions,
    totalFlashcards: payload.totalFlashcards,
    subject,
    bySubject,
  };
}

export interface AttemptScore {
  /** `null` = the server withheld the score (#374: assignment with „Pokaż wyniki” off). */
  score: number | null;
  total_questions: number;
  total_points?: number | null;
  /** Questions that can be auto-graded (`type !== 'open'`) — the practice denominator (#329). */
  gradable_questions: number;
  /** Durable assignment marker; `assignment_id` is nulled when the assignment is deleted. */
  is_assignment_attempt: boolean;
  /** Non-null only on assignment attempts, which stay teacher-graded in points. */
  assignment_id: string | null;
}

/**
 * How one attempt's score must be rendered. A discriminated state keeps
 * "withheld" and "nothing gradable" from being confused with a real percentage
 * (#619).
 */
export type AttemptScoreDisplay =
  { kind: 'hidden' } | { kind: 'self_check' } | { kind: 'percent'; percentage: number };

/**
 * One percentage per quiz attempt, on the same basis as `stats.service` and the
 * review headline (#321/#329/#619):
 *
 * - a withheld score is `hidden` — never a fabricated 0 % (#374);
 * - an assignment attempt is told apart by the durable `is_assignment_attempt`
 *   marker, never by `assignment_id`, which is nulled when the assignment is
 *   deleted (#1141, #657). Such an orphan has no `show_results` left to honour,
 *   so it is `hidden` rather than scored as a practice quiz;
 * - assignment attempts are scored against `total_points` (teacher grading);
 * - practice quizzes against their closed-question count, so open answers never
 *   enter the denominator; with no closed question there is nothing to grade and
 *   the attempt is a `self_check` instead of `0 %`.
 *
 * `Math.max(..., 1)` keeps a 0-point assignment attempt from producing
 * `NaN`/`Infinity`. A genuine zero still renders `0%`, and the result is clamped
 * so a bad denominator can never render more than `100%`.
 */
export function attemptScoreDisplay(attempt: AttemptScore): AttemptScoreDisplay {
  if (attempt.score === null) return { kind: 'hidden' };
  if (attempt.is_assignment_attempt && attempt.assignment_id === null) return { kind: 'hidden' };

  const total = attempt.is_assignment_attempt
    ? Math.max(attempt.total_points ?? attempt.total_questions, 1)
    : attempt.gradable_questions;
  if (total <= 0) return { kind: 'self_check' };

  const percentage = Math.round((attempt.score / total) * 100);
  return { kind: 'percent', percentage: Math.min(100, Math.max(0, percentage)) };
}

/** `—` for a missing value, else `NN%` — shared by the stats cards and dashboard. */
export function formatScorePercent(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${Math.round(value)}%`;
}

/** Structural subset of the teacher activity payload needed to detect an empty period. */
export interface TeacherActivityPayload {
  summary: {
    totalPractices: { current: number };
    totalQuizzes: { current: number };
  };
  dailyActivity: { reviews: number }[];
  students: { practices7d: number; quizzes7d: number }[];
}

/**
 * The activity API always returns every org member, so array lengths say
 * nothing. True only when some raw learning counter is non-zero (derived fields
 * such as accuracy or status are ignored) (#209).
 *
 * `activeStudents` (summary and daily) is deliberately excluded: the server
 * derives it from any `user_daily_activity` row, and that table also holds
 * AI-token accounting rows, so AI-only use would look like learning activity.
 */
export function hasTeacherActivity(data: TeacherActivityPayload): boolean {
  const { summary } = data;
  return (
    summary.totalPractices.current > 0 ||
    summary.totalQuizzes.current > 0 ||
    data.dailyActivity.some((d) => d.reviews > 0) ||
    data.students.some((s) => s.practices7d > 0 || s.quizzes7d > 0)
  );
}
