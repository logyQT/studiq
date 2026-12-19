import { readAllPages } from '@studiq/server/lib/read-all-pages';
import { isFailure } from '@studiq/server/lib/service-result';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/** What one owner of reserved items hears about, with no item id and no content. */
interface OwnedItems {
  count: number;
  /** The first bank the owner's items came from: the row links to it. */
  bankId: string | null;
  bankNames: string[];
}

/** A failed read keeps its code where the notifier's log can see it. */
function readError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/**
 * One notice per owner of the items in a published assessment, without the publisher (#1329).
 * An owner who left the organisation gets none: the payload names its classes. No item id or
 * content goes into the payload.
 */
export async function reservationNotices(
  admin: SupabaseClient<Database>,
  input: { assignmentId: string; publisherId: string },
) {
  const [run, itemsResult, targetsResult] = await Promise.all([
    admin
      .from('teacher_assignments')
      .select('title, organization_id, start_time, deadline, seal_org_wide')
      .eq('id', input.assignmentId)
      .maybeSingle(),
    readAllPages((from, to) =>
      admin
        .from('assignment_questions')
        .select(
          'questions!inner(created_by, bank_id, organization_id, question_banks(name, organization_id))',
        )
        .eq('assignment_id', input.assignmentId)
        .order('id')
        .range(from, to),
    ),
    readAllPages((from, to) =>
      admin
        .from('assignment_targets')
        .select('groups(name, organization_id)')
        .eq('assignment_id', input.assignmentId)
        .order('id')
        .range(from, to),
    ),
  ]);
  if (run.error) throw run.error;
  if (isFailure(itemsResult)) throw readError(itemsResult.error);
  if (isFailure(targetsResult)) throw readError(targetsResult.error);
  const assignment = run.data;
  const organizationId = assignment?.organization_id;
  if (!assignment || !organizationId) {
    return [];
  }

  const owned = new Map<string, OwnedItems>();
  for (const { questions: question } of itemsResult.data) {
    // The `questions` policy admits every organisation of the caller: an item of another
    // organisation never makes a notice here.
    if (question.organization_id !== assignment.organization_id) continue;
    const owner = question.created_by;
    if (!owner || owner === input.publisherId) continue;
    let entry = owned.get(owner);
    if (entry === undefined) {
      entry = { count: 0, bankId: null, bankNames: [] };
      owned.set(owner, entry);
    }
    entry.count += 1;
    if (
      question.bank_id &&
      question.question_banks.organization_id === assignment.organization_id
    ) {
      if (entry.bankId === null) entry.bankId = question.bank_id;
      if (!entry.bankNames.includes(question.question_banks.name)) {
        entry.bankNames.push(question.question_banks.name);
      }
    }
  }
  if (owned.size === 0) return [];

  const membersResult = await readAllPages((from, to) =>
    admin
      .from('org_members')
      .select('user_id')
      .eq('organization_id', organizationId)
      .order('id')
      .range(from, to),
  );
  if (isFailure(membersResult)) throw readError(membersResult.error);

  const memberIds = new Set(membersResult.data.map(({ user_id }) => user_id));
  const groupNames = targetsResult.data.flatMap((target) =>
    target.groups?.organization_id === assignment.organization_id ? target.groups.name : [],
  );
  return [...owned].flatMap(([userId, entry]) =>
    memberIds.has(userId)
      ? [
          {
            userId,
            organizationId: assignment.organization_id,
            payload: {
              title: assignment.title,
              count: entry.count,
              bankId: entry.bankId,
              bankNames: entry.bankNames,
              groupNames,
              opensAt: assignment.start_time || new Date().toISOString(),
              closesAt: assignment.deadline,
              sealOrgWide: assignment.seal_org_wide,
            },
          },
        ]
      : [],
  );
}
