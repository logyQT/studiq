import type { SupabaseClient } from '@supabase/supabase-js';
import { QUESTION_PAYLOAD_SELECT } from '@studiq/server/lib/question-view';
import type { QuestionKey } from '@studiq/server/lib/question-keys';
import { acceptedAnswersOf, readQuestionKeys } from '@studiq/server/lib/question-keys';
import { isRecord } from '@studiq/server/lib/record';
import { type ServiceResult, success } from '@studiq/server/lib/service-result';
import { dbNested, dbRows } from '@studiq/server/lib/supabase/rows';
import { mapSupabaseError, toDbFailure } from '@studiq/server/lib/supabase-errors';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import type { Database } from '@studiq/server/types/database';

/**
 * The frozen assessment snapshot (#1171). `snapshot` is reader-safe; `snapshot_key` is never
 * granted to `authenticated` and only this module reads it, with the service role.
 */

/** One option inside a frozen snapshot: content only, never `is_correct`. */
export interface SnapshotOption {
  id: string;
  content: string;
  order_index: number;
  match_group: string | null;
  match_side: string | null;
}

/** The reader-safe half of a frozen item; a snapshot read also carries its published version. */
export interface QuestionSnapshot {
  id: string;
  content: string;
  type: string;
  question_answers: SnapshotOption[];
  snapshot_version?: number | null;
}

/**
 * The published key: the explanation (choice items), the model answer (open items) and the option
 * ids that were correct at publish.
 */
export type QuestionSnapshotKey = QuestionKey;

/** The link columns every assignment read may select (never `snapshot_key`, never `*`). */
export const ASSIGNMENT_QUESTION_COLUMNS =
  'id, assignment_id, question_id, order_index, points, snapshot, snapshot_version, withhold_from_review, released_at, taught_item';

/** The live item projected for a snapshot write. */
const OPTION_SELECT = 'id, content, order_index, match_group, match_side';
const LIVE_SNAPSHOT_SELECT =
  `id, content, type, version, question_answers:question_options(${OPTION_SELECT})` as const;

function readOption(value: unknown): SnapshotOption | null {
  if (!isRecord(value)) return null;
  const { id, content, order_index, match_group, match_side } = value;
  if (typeof id !== 'string' || typeof content !== 'string' || typeof order_index !== 'number') {
    return null;
  }
  return {
    id,
    content,
    order_index,
    match_group: typeof match_group === 'string' ? match_group : null,
    match_side: typeof match_side === 'string' ? match_side : null,
  };
}

/** A take payload never carries the accepted spellings of a spelling item. */
export function withoutSpellingAnswers<T extends { type: string; question_answers: unknown[] }>(
  question: T,
): T {
  return question.type === 'spelling' ? { ...question, question_answers: [] } : question;
}

/** Narrows a `jsonb` snapshot column; malformed is `null`, and the caller decides. */
export function snapshotFromJson(value: unknown): QuestionSnapshot | null {
  if (!isRecord(value)) return null;
  const { id, content, type, question_answers } = value;
  if (typeof id !== 'string' || typeof content !== 'string' || typeof type !== 'string') {
    return null;
  }
  return {
    id,
    content,
    type,
    question_answers: (Array.isArray(question_answers) ? question_answers : []).flatMap(
      (option) => {
        const parsed = readOption(option);
        return parsed ? [parsed] : [];
      },
    ),
  };
}

/**
 * Reader-safe snapshots of one assignment, keyed by question id. Read with the service role: a
 * student can no longer select `assignment_questions` rows (R14 — the refactor that keeps the
 * published item set off the client-readable surface), so the caller must already have proved the
 * attempt's ownership or the assignment's authorship before it calls this.
 */
export async function readAssignmentSnapshots(
  assignmentId: string,
): Promise<ServiceResult<Map<string, QuestionSnapshot>>> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from('assignment_questions')
    .select('question_id, snapshot, snapshot_version')
    .eq('assignment_id', assignmentId);

  if (error) return toDbFailure(error);

  const snapshots = new Map<string, QuestionSnapshot>();
  for (const row of dbRows(data)) {
    const snapshot = snapshotFromJson(row.snapshot);
    if (snapshot && row.question_id) {
      snapshots.set(row.question_id, { ...snapshot, snapshot_version: row.snapshot_version });
    }
  }
  return success(snapshots);
}

/** One published link, as the take flow needs it: order, points and the frozen item. */
export interface AssignmentLink {
  question_id: string | null;
  order_index: number | null;
  points: number;
  snapshot: QuestionSnapshot | null;
  snapshot_version: number | null;
  /** R9: the teacher declared this item taught, so a prior exposure does not exclude it. */
  taught_item: boolean;
}

/**
 * The links of one assignment, read with the service role. `assignment_questions` is staff-only
 * at the RLS boundary (slice 2), so every student-side read of it goes through here — and only
 * after the caller proved the student is targeted by that assignment.
 */
export async function readAssignmentLinks(
  assignmentId: string,
): Promise<ServiceResult<AssignmentLink[]>> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from('assignment_questions')
    .select('question_id, order_index, points, snapshot, snapshot_version, taught_item')
    .eq('assignment_id', assignmentId)
    .order('order_index', { ascending: true });

  if (error) return toDbFailure(error);
  return success(dbRows(data).map((row) => ({ ...row, snapshot: snapshotFromJson(row.snapshot) })));
}

/** question_id → awardable points of one assignment (service role; the attempt is the caller's). */
export async function readAssignmentPoints(
  assignmentId: string,
): Promise<ServiceResult<Map<string, number>>> {
  const links = await readAssignmentLinks(assignmentId);
  if (!links.success) return links;
  return success(
    new Map(
      links.data.flatMap((link) => (link.question_id ? [[link.question_id, link.points]] : [])),
    ),
  );
}

/** The published keys of one assignment (service role; the caller already proved ownership). */
export async function readAssignmentSnapshotKeys(
  assignmentId: string,
): Promise<Map<string, QuestionSnapshotKey>> {
  const keys = new Map<string, QuestionSnapshotKey>();
  const supabase = createServiceClient();

  const { data, error } = await supabase
    .from('assignment_questions')
    .select('question_id, snapshot_key')
    .eq('assignment_id', assignmentId);

  if (error) return mapSupabaseError(error);

  for (const row of dbRows(data)) {
    const key = snapshotKeyFromJson(row.snapshot_key);
    if (row.question_id && key) keys.set(row.question_id, key);
  }
  return keys;
}

/** Narrows the `snapshot_key` jsonb column; malformed is `null`, and the caller decides. */
export function snapshotKeyFromJson(value: unknown): QuestionSnapshotKey | null {
  if (!isRecord(value)) return null;
  const correctOptionIds = Array.isArray(value.correctOptionIds)
    ? value.correctOptionIds.filter((id): id is string => typeof id === 'string')
    : [];
  const acceptedAnswers = Array.isArray(value.acceptedAnswers)
    ? value.acceptedAnswers.filter((content): content is string => typeof content === 'string')
    : [];
  return {
    explanation: typeof value.explanation === 'string' ? value.explanation : null,
    // Absent in a snapshot published before #1173: the review says so instead of rendering nothing.
    modelAnswer: typeof value.modelAnswer === 'string' ? value.modelAnswer : null,
    correctOptionIds,
    acceptedAnswers,
  };
}

/** One item the post-close review may render: its frozen item and its published key (R5). */
export interface ReviewItem {
  questionId: string;
  snapshot: QuestionSnapshot;
  key: QuestionSnapshotKey;
}

/**
 * The items a review may render: the frozen snapshot and its key, minus every item the teacher is
 * holding back (R10). Read with the service role — `snapshot_key` is never granted to
 * `authenticated` — and only after the caller proved the assignment targets this student.
 */
export async function readReviewItems(assignmentId: string): Promise<ServiceResult<ReviewItem[]>> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from('assignment_questions')
    .select('question_id, snapshot, snapshot_key, withhold_from_review, released_at')
    .eq('assignment_id', assignmentId)
    .order('order_index', { ascending: true });

  if (error) return toDbFailure(error);

  const items: ReviewItem[] = [];
  for (const row of dbRows(data)) {
    if (!row.question_id) continue;
    if (row.withhold_from_review && !row.released_at) continue;
    const snapshot = snapshotFromJson(row.snapshot);
    const key = snapshotKeyFromJson(row.snapshot_key);
    if (!snapshot || !key) continue;
    items.push({ questionId: row.question_id, snapshot, key });
  }
  return success(items);
}

/** Freezes every item at the draft → published transition; never while already live. */
export async function writeAssignmentSnapshots(
  supabase: SupabaseClient<Database>,
  assignmentId: string,
): Promise<ServiceResult<number>> {
  const { data: links, error: linkError } = await supabase
    .from('assignment_questions')
    .select('id, question_id')
    .eq('assignment_id', assignmentId);

  if (linkError) return toDbFailure(linkError);

  const questionIds = [
    ...new Set(dbRows(links).flatMap((link) => (link.question_id ? [link.question_id] : []))),
  ];
  if (questionIds.length === 0) return success(0);

  const { data: questions, error: questionError } = await supabase
    .from('questions')
    .select(LIVE_SNAPSHOT_SELECT)
    .in('id', questionIds);

  if (questionError) return toDbFailure(questionError);

  const live = new Map(dbRows(questions).map((question) => [question.id, question]));
  const keys = await readQuestionKeys(questionIds);

  let written = 0;
  for (const link of dbRows(links)) {
    const question = link.question_id ? live.get(link.question_id) : undefined;
    if (!question) continue;

    const key = keys.get(question.id);
    const { error } = await supabase
      .from('assignment_questions')
      .update({
        snapshot: {
          id: question.id,
          content: question.content,
          type: question.type,
          question_answers: dbRows(question.question_answers).map((option) => ({
            ...option,
          })),
        },
        snapshot_key: {
          explanation: key?.explanation ?? null,
          modelAnswer: key?.modelAnswer ?? null,
          correctOptionIds: key?.correctOptionIds ?? [],
          acceptedAnswers: acceptedAnswersOf(key),
        },
        snapshot_version: question.version,
      })
      .eq('id', link.id);

    if (error) return toDbFailure(error);
    written += 1;
  }

  return success(written);
}

/**
 * The items one attempt was served (`quiz_attempt_questions`), as a set. The pool can be larger
 * than the draw (`attempt_item_count`, R7), so anything that describes *this attempt* — its review
 * headline (#1257) or its score denominator (#1298) — reads this, never the assignment's links.
 */
export async function readServedQuestionIds(
  supabase: SupabaseClient<Database>,
  attemptId: string,
): Promise<ServiceResult<Set<string>>> {
  const { data, error } = await supabase
    .from('quiz_attempt_questions')
    .select('question_id')
    .eq('attempt_id', attemptId);

  if (error) return toDbFailure(error);
  return success(
    new Set(dbRows(data).flatMap((row) => (row.question_id ? [row.question_id] : []))),
  );
}

/**
 * The items one practice attempt renders plus every question id it was served.
 *
 * Both come from one read of `quiz_attempt_questions`: the rendered rows carry the embedded
 * question, while the served set keeps a row whose `questions` embed is hidden by RLS (a held
 * item), so a held notice still reports it instead of silently dropping it (R4, #1209).
 */
export interface PracticeAttemptQuestions {
  questions: QuestionSnapshot[];
  servedQuestionIds: Set<string>;
}

/** One practice attempt's live items and the served ids, in its own order, from one query. */
export async function readPracticeAttemptQuestions(
  supabase: SupabaseClient<Database>,
  attemptId: string,
): Promise<ServiceResult<PracticeAttemptQuestions>> {
  const { data, error } = await supabase
    .from('quiz_attempt_questions')
    .select(`order_index, question_id, questions(${QUESTION_PAYLOAD_SELECT})`)
    .eq('attempt_id', attemptId)
    .order('order_index', { ascending: true });

  if (error) return toDbFailure(error);

  const rows = dbRows(data);
  return success({
    questions: rows.flatMap((row) => {
      const question = dbNested(row.questions);
      return question ? [question] : [];
    }),
    servedQuestionIds: new Set(rows.flatMap((row) => (row.question_id ? [row.question_id] : []))),
  });
}

/**
 * The question payload of one attempt, in its own order: an assignment reads its frozen snapshots,
 * practice the live item. A published link without a snapshot is a corrupt state and is skipped.
 */
export async function readAttemptQuestions(
  supabase: SupabaseClient<Database>,
  attempt: { id: string; assignment_id: string | null },
): Promise<ServiceResult<QuestionSnapshot[]>> {
  if (attempt.assignment_id) {
    const { data, error } = await supabase
      .from('quiz_attempt_questions')
      .select('question_id')
      .eq('attempt_id', attempt.id)
      .order('order_index', { ascending: true });

    if (error) return toDbFailure(error);

    const snapshots = await readAssignmentSnapshots(attempt.assignment_id);
    if (!snapshots.success) return snapshots;

    return success(
      dbRows(data).flatMap((row) => {
        const frozen = row.question_id ? snapshots.data.get(row.question_id) : undefined;
        return frozen ? [frozen] : [];
      }),
    );
  }

  const practice = await readPracticeAttemptQuestions(supabase, attempt.id);
  if (!practice.success) return practice;
  return success(practice.data.questions);
}
