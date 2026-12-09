import { dbRows } from '@studiq/server/lib/supabase/rows';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * One notice per owner of the items in a published assessment, without the publisher (#1329).
 * An owner who left the organisation gets none: the payload names its classes. No item id or
 * content goes into the payload.
 */
export async function reservationNotices(
  admin: SupabaseClient<Database>,
  input: { assignmentId: string; publisherId: string },
) {
  const [run, items, targets] = await Promise.all([
    admin
      .from('teacher_assignments')
      .select('title, organization_id, start_time, deadline, seal_org_wide')
      .eq('id', input.assignmentId)
      .maybeSingle(),
    admin
      .from('assignment_questions')
      .select('questions!inner(created_by, bank_id, organization_id, question_banks(name))')
      .eq('assignment_id', input.assignmentId),
    admin
      .from('assignment_targets')
      .select('groups(name, organization_id)')
      .eq('assignment_id', input.assignmentId),
  ]);
  const failed = run.error ?? items.error ?? targets.error;
  if (failed) throw failed;
  const assignment = run.data;
  if (!assignment?.organization_id) return [];

  const owned = new Map<string, { count: number; banks: Map<string, string> }>();
  for (const { questions: question } of dbRows(items.data)) {
    // The `questions` policy admits every organisation of the caller: an item of another
    // organisation never makes a notice here.
    if (question.organization_id !== assignment.organization_id) continue;
    const owner = question.created_by;
    if (!owner || owner === input.publisherId) continue;
    const entry = owned.get(owner) ?? { count: 0, banks: new Map<string, string>() };
    entry.count += 1;
    if (question.bank_id) entry.banks.set(question.bank_id, question.question_banks.name);
    owned.set(owner, entry);
  }
  if (owned.size === 0) return [];

  const members = await admin
    .from('org_members')
    .select('user_id')
    .eq('organization_id', assignment.organization_id)
    .in('user_id', [...owned.keys()]);
  if (members.error) throw members.error;

  const groupNames = dbRows(targets.data).flatMap((target) =>
    target.groups?.organization_id === assignment.organization_id ? target.groups.name : [],
  );
  return dbRows(members.data).flatMap(({ user_id }) => {
    const entry = owned.get(user_id);
    if (!entry) return [];
    return {
      userId: user_id,
      organizationId: assignment.organization_id,
      payload: {
        title: assignment.title,
        count: entry.count,
        bankId: [...entry.banks.keys()][0] ?? null,
        bankNames: [...entry.banks.values()],
        groupNames,
        opensAt: assignment.start_time ?? new Date().toISOString(),
        closesAt: assignment.deadline,
        sealOrgWide: assignment.seal_org_wide,
      },
    };
  });
}
