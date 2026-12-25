/**
 * Attempt-budget derivation shared by the student assignment list and detail
 * pages. The server owns the counting rule (`attempts_used` counts completed
 * attempts only, matching `startAttempt`); the client only renders it.
 */

export interface AttemptSummary {
  id: string;
  /** `null` = results withheld by the assignment's „Pokaż wyniki” switch. */
  score: number | null;
  total_questions: number;
  total_points: number | null;
  completed_at: string | null;
  /** Set when the assessment closed while this attempt was still running (R7). */
  expired_at: string | null;
  started_at: string;
}

export interface StudentAssignmentAttemptState {
  max_attempts: number;
  attempts_used: number;
  attempt: AttemptSummary | null;
  last_completed_attempt: AttemptSummary | null;
}

/** The running attempt, if any — a completed or expired attempt is not resumable. */
export function openAttempt(a: StudentAssignmentAttemptState): AttemptSummary | null {
  return a.attempt?.completed_at === null && a.attempt.expired_at === null ? a.attempt : null;
}

/** Remaining attempts, clamped: a teacher may lower max_attempts below the used count. */
export function attemptsLeft(a: StudentAssignmentAttemptState): number {
  return Math.max(0, a.max_attempts - a.attempts_used);
}

/** Server truth for “another attempt may be started?” (deadline/window handled by caller). */
export function hasAttemptsLeft(a: StudentAssignmentAttemptState): boolean {
  return attemptsLeft(a) > 0;
}

/** The window fields needed to bucket a student assignment by time. */
export interface StudentAssignmentTiming {
  start_time: string | null;
  deadline: string | null;
}

export interface StudentAssignmentBuckets<T> {
  scheduled: T[];
  pending: T[];
  inProgress: T[];
  closed: T[];
  completed: T[];
}

export type StudentAssignmentBucket = keyof StudentAssignmentBuckets<never>;

/**
 * The one status bucket of a student assignment row (#368). Precedence mirrors
 * the page's pre-#368 filters and only carves in-progress rows out of `pending`:
 * scheduled → closed → completed → inProgress → pending.
 *
 * `scheduled`/`closed`/`completed` stay mutually exclusive; an open attempt is
 * considered only for rows that still have attempts left and are inside their
 * window — an attempt past the deadline is not resumable, so it stays closed.
 */
export function studentAssignmentBucket(
  assignment: StudentAssignmentAttemptState & StudentAssignmentTiming,
  now: Date,
): StudentAssignmentBucket {
  const canAttempt = hasAttemptsLeft(assignment);

  if (canAttempt && assignment.start_time && now < new Date(assignment.start_time)) {
    return 'scheduled';
  }
  if (canAttempt && assignment.deadline && now > new Date(assignment.deadline)) {
    return 'closed';
  }
  if (!canAttempt) return 'completed';
  if (openAttempt(assignment)) return 'inProgress';
  return 'pending';
}

/** Buckets the student assignment list by the shared status rule. */
export function groupStudentAssignments<
  T extends StudentAssignmentAttemptState & StudentAssignmentTiming,
>(assignments: readonly T[], now: Date): StudentAssignmentBuckets<T> {
  const buckets: StudentAssignmentBuckets<T> = {
    scheduled: [],
    pending: [],
    inProgress: [],
    closed: [],
    completed: [],
  };

  for (const assignment of assignments) {
    buckets[studentAssignmentBucket(assignment, now)].push(assignment);
  }

  return buckets;
}
