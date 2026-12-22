import type { RequestContext } from '@studiq/authz';
import { hasPermission, Permission } from '@studiq/server/lib/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { sameOrgId } from '@studiq/server/lib/org-id';
import { decodeCursor, pageParams, readPage } from '@studiq/server/lib/query-list';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  CreateQuestionReportInput,
  CreateReportMessageInput,
  QuestionReportListQuery,
  UpdateQuestionReportInput,
} from '@studiq/server/models/question-report.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';
import {
  type Notifier,
  noopNotifier,
  notificationService,
} from '@studiq/server/services/notification.service';

export type ReportTarget = { questionId: string } | { groupId: string };

type ReportRow = {
  id: string;
  reported_by: string;
  teacher_id: string;
  organization_id: string | null;
  status: 'open' | 'resolved';
  resolved_at: string | null;
  resolved_by: string | null;
  updated_at: string;
  reporter_last_read_at: string;
  teacher_last_read_at: string | null;
};

const REPORT_RELATIONS = `*,
  question:question_id(id, content, bank_id),
  group:group_id(id, name),
  reporter:reported_by(id, full_name, email),
  teacher:teacher_id(id, full_name, email),
  resolver:resolved_by(id, full_name, email)`;

function isReportParticipant(
  report: { reported_by: string; teacher_id: string },
  userId: string,
): boolean {
  return report.reported_by === userId || report.teacher_id === userId;
}

/**
 * PostgREST filter for the reports the caller may see. An `org.report.manage`
 * holder in the active org sees every report of that org *plus* the threads
 * they participate in anywhere (legacy `organization_id IS NULL` rows
 * included) — the pre-fix visibility is never taken away, org-wide rows are
 * added on top.
 */
function reportVisibilityFilter(ctx: RequestContext, orgScope: string | null): string {
  const participant = `reported_by.eq.${ctx.userId},teacher_id.eq.${ctx.userId}`;
  return orgScope ? `organization_id.eq.${orgScope},${participant}` : participant;
}

export class QuestionReportService {
  constructor(
    private clientFactory: () => Promise<SupabaseClient<Database>>,
    /** Tells the other participant about a new message; none in unit tests. */
    private notifier: Notifier = noopNotifier,
  ) {}

  async createReport(
    target: ReportTarget,
    data: CreateQuestionReportInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    let organizationId: string | null;
    let recipientId: string;
    let insertTarget:
      { question_id: string; group_id?: never } | { group_id: string; question_id?: never };

    if ('questionId' in target) {
      const { data: question, error: questionError } = await supabase
        .from('questions')
        .select('id, created_by, organization_id')
        .eq('id', target.questionId)
        .maybeSingle();

      if (questionError) return toDbFailure(questionError);
      if (!question) return failure('NOT_FOUND');
      if (question.created_by === ctx.userId) return failure('BAD_REQUEST');
      // A question without an author has nobody to report it to (the column is
      // nullable, though the profile FK cascades the row away in practice).
      if (!question.created_by) return failure('NOT_FOUND');

      organizationId = question.organization_id;
      recipientId = question.created_by;
      insertTarget = { question_id: target.questionId };
    } else {
      const { data: group, error: groupError } = await supabase
        .from('groups')
        .select('id, created_by, organization_id')
        .eq('id', target.groupId)
        .maybeSingle();

      if (groupError) return toDbFailure(groupError);
      if (!group) return failure('NOT_FOUND');
      if (group.created_by === ctx.userId) return failure('BAD_REQUEST');

      if (group.created_by) {
        recipientId = group.created_by;
      } else {
        // An ownerless group routes to the first org member whose role holds
        // `org.report.manage` (the inbox key) — never a role-name lookup. The
        // roster read moves to the org_report_recipient RPC: a learner
        // reporting a question holds no staff key, so under the narrowed
        // org_members SELECT the embedded lookup would return 0 rows and the
        // learner could not report at all (the reader moves, not the policy).
        const { data: recipient, error: recipientError } = await supabase.rpc(
          'org_report_recipient',
          { p_organization_id: group.organization_id },
        );

        if (recipientError) return toDbFailure(recipientError);
        if (!recipient) return failure('NOT_FOUND');
        recipientId = recipient;
      }

      organizationId = group.organization_id;
      insertTarget = { group_id: target.groupId };
    }

    const { data: report, error: reportError } = await supabase
      .from('question_reports')
      .insert({
        ...insertTarget,
        organization_id: organizationId,
        reported_by: ctx.userId,
        teacher_id: recipientId,
      })
      .select()
      .single();

    if (reportError) return toDbFailure(reportError);

    const { error: messageError } = await supabase.from('question_report_messages').insert({
      report_id: report.id,
      sender_id: ctx.userId,
      body: data.message,
    });

    if (messageError) return toDbFailure(messageError);

    // The recipient hears about the first message of a report like about every later one.
    await this.notifier.reportMessage({
      reportId: report.id,
      recipientId,
      senderId: ctx.userId,
      organizationId,
    });

    return success(report);
  }

  async list(
    ctx: RequestContext,
    queryParams?: Partial<QuestionReportListQuery>,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();
    const orgScope = this.resolveOrgWideReportScope(ctx);

    // Visibility is the first `.or()` on purpose: `supabase-js` appends the
    // `or` params, so PostgREST ANDs this scope with the search/cursor filters
    // below and no filter can ever widen it (#276 regression guard).
    let query = supabase
      .from('question_reports')
      .select(REPORT_RELATIONS)
      .or(reportVisibilityFilter(ctx, orgScope));

    if (queryParams?.status && queryParams.status !== 'all') {
      query = query.eq('status', queryParams.status);
    }

    if (queryParams?.q) {
      const pattern = `%${queryParams.q}%`;
      const [questions, groups] = await Promise.all([
        supabase.from('questions').select('id').ilike('content', pattern).limit(200),
        supabase.from('groups').select('id').ilike('name', pattern).limit(200),
      ]);
      if (questions.error) return toDbFailure(questions.error);
      if (groups.error) return toDbFailure(groups.error);

      const targetFilter = [
        ...dbRows(questions.data).map((r) => `question_id.eq.${r.id}`),
        ...dbRows(groups.data).map((r) => `group_id.eq.${r.id}`),
      ].join(',');
      if (!targetFilter) return success({ items: [], nextCursor: null, hasMore: false });
      query = query.or(targetFilter);
    }

    const paging = pageParams(queryParams, { sortBy: 'updated_at', limit: 24 });
    query = query.order(paging.sortBy, { ascending: paging.sortAsc }).order('id');

    query = query.limit(paging.pageSize + 1);

    if (paging.cursor) {
      let cursor: { v: string | number; id: string };
      try {
        cursor = decodeCursor(paging.cursor);
      } catch {
        return failure('BAD_REQUEST');
      }
      const op = paging.sortAsc ? 'gt' : 'lt';
      query = query.or(
        `${paging.sortBy}.${op}.${cursor.v},and(${paging.sortBy}.eq.${cursor.v},id.gt.${cursor.id})`,
      );
    }

    return readPage(query, {
      ...paging,
      map: (r) => ({
        ...r,
        isUnread:
          r.reported_by === ctx.userId
            ? new Date(r.updated_at) > new Date(r.reporter_last_read_at)
            : r.teacher_last_read_at == null ||
              new Date(r.updated_at) > new Date(r.teacher_last_read_at),
      }),
    });
  }

  async getById(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const access = await this.fetchReportAccess(id, ctx);
    if (!access) return failure('NOT_FOUND');

    const { data: report, error: reportError } = await supabase
      .from('question_reports')
      .select(REPORT_RELATIONS)
      .eq('id', id)
      .single();

    if (reportError) return toDbFailure(reportError);

    const { data: messages, error } = await supabase
      .from('question_report_messages')
      .select('*, sender:sender_id(id, full_name, email)')
      .eq('report_id', id)
      .order('created_at', { ascending: true });

    if (error) return toDbFailure(error);

    // Resolve is recipient-only (plus the #276 org admin); either participant
    // (plus the org admin) may reopen. The UI must not re-derive this.
    const isParticipant = isReportParticipant(report, ctx.userId);
    const canResolve = (report as ReportRow).teacher_id === ctx.userId || access.orgScope !== null;
    const canReopen = isParticipant || access.orgScope !== null;

    return success({
      report: { ...report, canResolve, canReopen },
      messages: dbRows(messages),
    });
  }

  /**
   * Resolve (recipient / org admin) or reopen (either participant / org admin)
   * a report. The reporter can never resolve their own report.
   */
  async setStatus(
    id: string,
    data: UpdateQuestionReportInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const access = await this.fetchReportAccess(id, ctx);
    if (!access) return failure('NOT_FOUND');

    const { report, orgScope } = access;
    const isParticipant = isReportParticipant(report, ctx.userId);
    const isRecipient = report.teacher_id === ctx.userId;

    if (data.status === 'resolved') {
      if (!isRecipient && orgScope === null) return failure('FORBIDDEN');
    } else if (!isParticipant && orgScope === null) {
      return failure('FORBIDDEN');
    }

    if (report.status === data.status) return success(report);

    const now = new Date().toISOString();
    const patch: Database['public']['Tables']['question_reports']['Update'] =
      data.status === 'resolved'
        ? { status: 'resolved', resolved_at: now, resolved_by: ctx.userId, updated_at: now }
        : { status: 'open', resolved_at: null, resolved_by: null, updated_at: now };

    // Never write the other participant's receipt, and never write any receipt
    // for a non-participant org admin (same rule as `markRead` above).
    if (isParticipant) {
      const receiptColumn =
        report.reported_by === ctx.userId
          ? ('reporter_last_read_at' as const)
          : ('teacher_last_read_at' as const);
      patch[receiptColumn] = now;
    }

    const { data: updated, error } = await supabase
      .from('question_reports')
      .update(patch)
      .eq('id', id)
      .select(REPORT_RELATIONS)
      .single();

    if (error) return toDbFailure(error);
    return success(updated);
  }

  async addMessage(
    id: string,
    data: CreateReportMessageInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const report = await this.fetchAccessibleReport(id, ctx);
    if (!report) return failure('NOT_FOUND');

    // Insert first: a reply the database rejects must not cost the thread its
    // resolution. Replying reopens a resolved thread for either participant
    // (and the #276 org admin); the message trigger then bumps `updated_at` +
    // receipts.
    const { data: message, error } = await supabase
      .from('question_report_messages')
      .insert({ report_id: id, sender_id: ctx.userId, body: data.body })
      .select('*, sender:sender_id(id, full_name, email)')
      .single();

    if (error) return toDbFailure(error);

    if (report.status === 'resolved') {
      // One statement clears both resolution fields, so the status/resolved_at
      // CHECK constraint holds. Guarding on the column keeps the write a no-op
      // if the thread was resolved again after the read above.
      const { error: reopenError } = await supabase
        .from('question_reports')
        .update({ status: 'open', resolved_at: null, resolved_by: null })
        .eq('id', id)
        .eq('status', 'resolved');

      if (reopenError) return toDbFailure(reopenError);
    }

    // The other participant(s): the reporter or the recipient, whichever did not write it (an
    // org admin replying notifies both).
    const participants = new Set<string>([report.reported_by, report.teacher_id]);
    participants.delete(ctx.userId);
    for (const recipientId of participants) {
      await this.notifier.reportMessage({
        reportId: id,
        recipientId,
        senderId: ctx.userId,
        organizationId: report.organization_id ?? null,
      });
    }

    return success(message);
  }

  async markRead(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const report = await this.fetchAccessibleReport(id, ctx);
    if (!report) return failure('NOT_FOUND');

    // An org admin observing a thread they are not part of must not write the
    // participants' read receipts — that would clear the teacher's unread badge.
    if (!isReportParticipant(report, ctx.userId)) return success(null);

    const patch: Database['public']['Tables']['question_reports']['Update'] =
      report.reported_by === ctx.userId
        ? { reporter_last_read_at: new Date().toISOString() }
        : { teacher_last_read_at: new Date().toISOString() };

    const { error } = await supabase.from('question_reports').update(patch).eq('id', id);

    if (error) return toDbFailure(error);
    return success(null);
  }

  async unreadCount(ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();
    const orgScope = this.resolveOrgWideReportScope(ctx);

    const { data, error } = await supabase
      .from('question_reports')
      .select(
        'id, reported_by, teacher_id, updated_at, reporter_last_read_at, teacher_last_read_at',
      )
      .or(reportVisibilityFilter(ctx, orgScope));

    if (error) return toDbFailure(error);

    const count = dbRows(data).filter((r) =>
      r.reported_by === ctx.userId
        ? new Date(r.updated_at) > new Date(r.reporter_last_read_at)
        : r.teacher_last_read_at == null ||
          new Date(r.updated_at) > new Date(r.teacher_last_read_at),
    ).length;

    return success({ count });
  }

  private async fetchReportAccess(
    id: string,
    ctx: RequestContext,
  ): Promise<{ report: ReportRow; orgScope: string | null } | null> {
    const supabase = await this.clientFactory();
    const { data: report } = await supabase
      .from('question_reports')
      .select('*')
      .eq('id', id)
      .single();

    if (!report) return null;
    if (isReportParticipant(report, ctx.userId)) {
      return { report: report, orgScope: null };
    }

    const orgScope = this.resolveOrgWideReportScope(ctx);
    if (!orgScope || !sameOrgId(report.organization_id, orgScope)) return null;
    return { report: report, orgScope };
  }

  private async fetchAccessibleReport(id: string, ctx: RequestContext) {
    const access = await this.fetchReportAccess(id, ctx);
    return access?.report ?? null;
  }

  /**
   * Active org id when the caller holds `org.report.manage` in it and may read
   * every report of the org; null otherwise (participant-only scope applies).
   * The key — not the persona or a role name — is the whole answer (D13).
   */
  private resolveOrgWideReportScope(ctx: RequestContext): string | null {
    if (!ctx.activeOrgId) return null;
    return hasPermission(ctx, Permission.ORG_REPORT_MANAGE) ? ctx.activeOrgId : null;
  }
}
export const questionReportService = wrapService(
  new QuestionReportService(createClient, notificationService),
  'question-report.service',
);
