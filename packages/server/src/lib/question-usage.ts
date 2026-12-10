import { Permission, type RequestContext } from '@studiq/authz';
import { evaluate, resolveScope } from '@studiq/server/lib/authz';
import { type ServiceResult, success } from '@studiq/server/lib/service-result';
import { dbNested, dbRows } from '@studiq/server/lib/supabase/rows';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { QuestionUsage } from '@studiq/server/models/question-usage.model';

/**
 * Where the items are used (#1323). The caller has already proved the right to each id.
 *
 * The read uses the service role, because the count covers the runs and quizzes of other
 * teachers. It stays inside the active organisation, and a name leaves this function only for a
 * row that the caller can open.
 */
export async function readQuestionUsage(
  ids: string[],
  ctx: RequestContext,
): Promise<ServiceResult<Map<string, QuestionUsage>>> {
  const usage = new Map<string, QuestionUsage>(
    ids.map((id) => [id, { quizzes: [], assignments: [], hiddenQuizzes: 0, hiddenAssignments: 0 }]),
  );
  if (ids.length === 0) return success(usage);

  const orgId = ctx.activeOrgId;
  const service = createServiceClient();
  const mayOpen = (permission: string, createdBy: string | null) => {
    const scope = resolveScope(ctx, permission);
    // A quiz and a run have no class share link, so `group` reaches only the author, and a role
    // with no read scope still opens the rows its caller wrote.
    if (!scope) return createdBy === ctx.userId;
    return evaluate({
      scope,
      userId: ctx.userId,
      resource: { createdBy, orgId, activeOrgId: orgId },
    });
  };

  if (orgId) {
    const { data, error } = await service
      .from('quiz_questions')
      .select('question_id, quizzes!inner(id, name, created_by, organization_id)')
      .eq('quizzes.organization_id', orgId)
      .in('question_id', ids);
    if (error) return toDbFailure(error);
    for (const row of dbRows(data)) {
      const entry = usage.get(row.question_id);
      if (!entry) continue;
      const quiz = dbNested(row.quizzes);
      if (!quiz) continue;
      if (mayOpen(Permission.QUIZ_READ, quiz.created_by)) {
        entry.quizzes.push({ id: quiz.id, name: quiz.name });
      } else entry.hiddenQuizzes += 1;
    }
  }

  const links = service
    .from('assignment_questions')
    .select(
      'question_id, teacher_assignments!inner(id, title, status, created_by, closed_at, deadline)',
    )
    .neq('teacher_assignments.status', 'cancelled')
    .in('question_id', ids);
  const { data, error } = await (orgId
    ? links.eq('teacher_assignments.organization_id', orgId)
    : links
        .is('teacher_assignments.organization_id', null)
        .eq('teacher_assignments.created_by', ctx.userId));
  if (error) return toDbFailure(error);
  for (const row of dbRows(data)) {
    const entry = row.question_id ? usage.get(row.question_id) : undefined;
    if (!entry) continue;
    const run = dbNested(row.teacher_assignments);
    if (!run) continue;
    if (!mayOpen(Permission.ASSIGNMENT_READ, run.created_by)) {
      entry.hiddenAssignments += 1;
      continue;
    }
    const closed = run.closed_at ?? (run.deadline && new Date(run.deadline) < new Date());
    entry.assignments.push({
      id: run.id,
      title: run.title,
      status: run.status === 'draft' ? 'draft' : closed ? 'closed' : 'published',
    });
  }

  return success(usage);
}
