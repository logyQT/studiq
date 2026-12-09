import type { createSeedDb } from '#test/helpers/tenant-seed';

export interface ServedItem {
  questionId: string;
  type: 'open' | 'mcq';
  /** `false` publishes the item as before the snapshots: without a readable published type. */
  snapshot?: false;
}

/**
 * Publishes `items` on the assignment, each with a snapshot unless it says otherwise, and serves them to the attempt: what
 * a real publish and start leave behind, and what the grading state of an attempt reads.
 */
export async function publishAndServe(
  db: ReturnType<typeof createSeedDb>,
  assignmentId: string,
  attemptId: string,
  items: ServedItem[],
) {
  const published = await db.from('assignment_questions').upsert(
    items.map(({ questionId, type, snapshot }) => ({
      assignment_id: assignmentId,
      question_id: questionId,
      snapshot:
        snapshot === false ? null : { id: questionId, content: type, type, question_answers: [] },
    })),
    { onConflict: 'assignment_id,question_id' },
  );
  if (published.error) throw new Error(published.error.message);
  const served = await db
    .from('quiz_attempt_questions')
    .insert(items.map(({ questionId }) => ({ attempt_id: attemptId, question_id: questionId })));
  if (served.error) throw new Error(served.error.message);
}
