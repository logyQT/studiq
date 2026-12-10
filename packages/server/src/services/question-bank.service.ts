import type { RequestContext } from '@studiq/authz';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import {
  accessibleFilter,
  check,
  Permission,
  resolveGroupResourceIds,
  shareAudienceToAuthorize,
} from '@studiq/server/lib/authz';
import { wrapService } from '@studiq/server/lib/observability';
import type {
  BatchDeleteQuestionBankInput,
  BulkCreateQuestionBankInput,
  CreateQuestionBankInput,
  QuestionBankListQuery,
  UpdateQuestionBankInput,
} from '@studiq/server/models/question-bank.model';
import {
  applyAccessFilter,
  ownScopedQuery,
  EMPTY_PAGE,
  listFilters,
  pageParams,
  pageQuery,
  pickDefined,
  readPageWithTotal,
} from '@studiq/server/lib/query-list';
import { planShareLinks } from '@studiq/server/lib/share-links';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { heldNotice, sealFor } from '@studiq/server/lib/question-seal';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { groupService } from '@studiq/server/services/group.service';
import { limitsResolver } from '@studiq/server/services/limits';

/** `.in()` values travel in the request URL; ids are checked in chunks (matching the rest). */
const ID_CHUNK = 200;

/** A bank write reads its row with the share links, so the audience guard sees what is stored. */
type QuestionBankWriteRow = Database['public']['Tables']['question_banks']['Row'] & {
  bank_groups: { group_id: string }[] | null;
};

export class QuestionBankService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async create(
    data: CreateQuestionBankInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const groupIds = data.visibility === 'group' ? [...new Set(data.groupIds ?? [])] : [];
    if (groupIds.length > 0) {
      const shareCheck = await groupService.canShareContentToGroups(ctx, groupIds, ctx.activeOrgId);
      if (isFailure(shareCheck)) return failure(shareCheck.error);
      if (!shareCheck.data) return failure('FORBIDDEN');
    }

    const bankCount = await this.countOwned(supabase, ctx);
    await limitsResolver.checkLimit(ctx, 'max_question_banks', bankCount);

    const { data: bank, error } = await supabase
      .from('question_banks')
      .insert({
        name: data.name,
        description: data.description ?? null,
        created_by: ctx.userId,
        organization_id: ctx.activeOrgId,
        visibility: data.visibility ?? 'personal',
      })
      .select()
      .single();

    if (error) return toDbFailure(error);

    if (groupIds.length > 0) {
      const rows = groupIds.map((gid) => ({
        bank_id: bank.id,
        group_id: gid,
      }));
      const { error: ae } = await supabase.from('bank_groups').insert(rows);
      if (ae) return toDbFailure(ae);
    }

    if (data.questionIds && data.questionIds.length > 0) {
      const { error: aError } = await supabase
        .from('questions')
        .update({ bank_id: bank.id })
        .in('id', data.questionIds);
      if (aError) return toDbFailure(aError);
    }

    return this.getById(bank.id, ctx);
  }

  async list(
    ctx: RequestContext,
    queryParams?: Partial<QuestionBankListQuery>,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const filter = await accessibleFilter(ctx, Permission.QUESTION_BANK_READ, 'question_bank');
    if (isImpossibleFilter(filter)) return success(EMPTY_PAGE);

    // Explicit group filter (#595): an extra AND after RBAC, so an unknown/foreign group id
    // can only narrow the result — never widen it.
    let groupBankIds: string[] | undefined;
    if (queryParams?.groups?.length) {
      groupBankIds = await resolveGroupResourceIds('question_bank', queryParams.groups);
      if (groupBankIds.length === 0) return success(EMPTY_PAGE);
    }

    const applyFilters = listFilters(filter, {
      userId: ctx.userId,
      params: queryParams,
      groupIds: groupBankIds,
      searchColumns: ['name'],
    });

    const paging = pageParams(queryParams, { sortBy: 'created_at', limit: 24 });
    const page = await readPageWithTotal(
      pageQuery(
        applyFilters(supabase.from('question_banks').select('*, bank_groups(group_id)')),
        paging,
      ),
      applyFilters(supabase.from('question_banks').select('id', { count: 'exact', head: true })),
      {
        ...paging,
        map: (item) => ({
          ...item,
          groupIds: dbRows(item.bank_groups).map((g) => g.group_id),
        }),
      },
    );
    if (isFailure(page)) return page;

    const counts = await this.questionCounts(page.data.items.map((item) => item.id));
    if (isFailure(counts)) return counts;

    const seal = await sealFor(ctx);
    if (isFailure(seal)) return seal;

    return success({
      ...page.data,
      items: page.data.items.map((item) => ({
        ...item,
        // A held item is not openable, so it is not part of the number the card promises (R14).
        question_count: Math.max(
          0,
          (counts.data.get(item.id) ?? 0) - heldNotice(seal.data, item.id).heldCount,
        ),
      })),
    });
  }

  async getById(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const filter = await accessibleFilter(ctx, Permission.QUESTION_BANK_READ, 'question_bank');
    if (isImpossibleFilter(filter)) return failure('NOT_FOUND');

    const { data: bank, error } = await applyAccessFilter(
      supabase.from('question_banks').select('*, bank_groups(group_id)').eq('id', id),
      filter,
    ).maybeSingle();
    if (error || !bank) return failure('NOT_FOUND');

    const counts = await this.questionCounts([id]);
    if (isFailure(counts)) return counts;

    const seal = await sealFor(ctx);
    if (isFailure(seal)) return seal;
    const held = heldNotice(seal.data, id);

    return success({
      ...bank,
      question_count: Math.max(0, (counts.data.get(id) ?? 0) - held.heldCount),
      heldCount: held.heldCount,
      heldUntil: held.heldUntil,
      groupIds: dbRows(bank.bank_groups).map((g) => g.group_id),
    });
  }

  /**
   * Non-deleted item count per bank. `questions(count)` counts soft-deleted rows too, and the
   * card renders that number beside a list that filters them out (#1171). One call for the page.
   *
   * The count reads with the service role on purpose: `question_bank_counts` is SECURITY INVOKER,
   * so a student's RLS already hides the sealed rows. Counting through the caller would leave the
   * held items out twice — once by RLS, once by the subtraction below — and the card would promise
   * fewer openable items than the list it sits above (R14).
   */
  private async questionCounts(
    bankIds: readonly string[],
  ): Promise<ServiceResult<Map<string, number>>> {
    const ids = [...new Set(bankIds)];
    const counts = new Map<string, number>();
    if (ids.length === 0) return success(counts);

    const supabase = createServiceClient();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const { data, error } = await supabase.rpc('question_bank_counts', {
        p_bank_ids: ids.slice(i, i + ID_CHUNK),
      });
      if (error) return toDbFailure(error);
      for (const row of dbRows(data)) counts.set(row.bank_id, row.question_count);
    }
    return success(counts);
  }

  async update(
    id: string,
    data: UpdateQuestionBankInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const loaded = await this.loadForWrite(supabase, id, ctx, Permission.QUESTION_BANK_UPDATE);
    if (isFailure(loaded)) return loaded;
    const bank = loaded.data;

    // Share links only exist while the bank is group-visible; the link set follows the
    // RESULTING visibility, so a partial body cannot desynchronise the two. The rules
    // and the "group with zero links" answer live in `planShareLinks`, shared with
    // decks and topics.
    const share = planShareLinks({
      sentVisibility: data.visibility,
      sentGroupIds: data.groupIds,
      storedVisibility: bank.visibility,
    });
    if (share.groupWithoutLinks) return failure('UNPROCESSABLE_ENTITY');
    const requestedGroupIds = share.groupIds;

    // A share change is a teacher decision, on every audience change: an added,
    // removed or replaced group all need the caller to teach the groups involved.
    const storedGroupIds = dbRows(bank.bank_groups).map((row) => row.group_id);
    const audienceToAuthorize = shareAudienceToAuthorize(
      storedGroupIds,
      requestedGroupIds ?? storedGroupIds,
    );
    // The link must belong to the CONTENT's org, not the caller's current UI org.
    // NULL-org content (legacy personal rows) falls back to the active org.
    if (audienceToAuthorize) {
      const contentOrgId = bank.organization_id ?? ctx.activeOrgId ?? null;
      const canShare = await groupService.canShareContentToGroups(
        ctx,
        audienceToAuthorize,
        contentOrgId,
      );
      if (isFailure(canShare)) return failure(canShare.error);
      if (!canShare.data) return failure('FORBIDDEN');
    }

    const updateFields = pickDefined({
      name: data.name,
      description: data.description,
      visibility: data.visibility,
    });

    if (Object.keys(updateFields).length > 0) {
      const { error } = await supabase
        .from('question_banks')
        .update(updateFields)
        .eq('id', id)
        .select()
        .single();

      if (error) return toDbFailure(error);

      if (data.visibility !== undefined && data.visibility !== bank.visibility) {
        const { data: assignedQuestions } = await supabase
          .from('questions')
          .select('id')
          .eq('bank_id', id);

        const questionIds = assignedQuestions?.map((q) => q.id) ?? [];
        if (questionIds.length > 0) {
          await supabase
            .from('questions')
            .update({ visibility: data.visibility })
            .in('id', questionIds);
        }
      }
    }

    if (requestedGroupIds !== null) {
      const { error: de } = await supabase.from('bank_groups').delete().eq('bank_id', id);
      if (de) return toDbFailure(de);
      if (requestedGroupIds.length > 0) {
        const rows = requestedGroupIds.map((gid) => ({ bank_id: id, group_id: gid }));
        const { error: ae } = await supabase.from('bank_groups').insert(rows);
        if (ae) return toDbFailure(ae);
      }
    }

    if (data.questionIds !== undefined) {
      // `questions.bank_id` is NOT NULL (enforce_fk_not_null migration), so a
      // question cannot be detached from its bank; assigning the listed ones is
      // the whole operation.
      if (data.questionIds.length > 0) {
        const { error: aError } = await supabase
          .from('questions')
          .update({ bank_id: id })
          .in('id', data.questionIds);
        if (aError) return toDbFailure(aError);
      }
    }

    return this.getById(id, ctx);
  }

  async delete(id: string, ctx: RequestContext): Promise<ServiceResult<void>> {
    const supabase = await this.clientFactory();

    const loaded = await this.loadForWrite(supabase, id, ctx, Permission.QUESTION_BANK_DELETE);
    if (isFailure(loaded)) return loaded;

    const bound = await this.hasBoundAssessmentItems(supabase, [id]);
    if (isFailure(bound)) return bound;
    if (bound.data) return failure('CONFLICT');

    const { error } = await supabase.from('question_banks').delete().eq('id', id);
    if (error) return toDbFailure(error);

    return success(undefined);
  }

  async bulkCreate(
    data: BulkCreateQuestionBankInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const bankCount = await this.countOwned(supabase, ctx);
    await limitsResolver.checkLimit(ctx, 'max_question_banks', bankCount, data.banks.length);

    const banks = data.banks.map((b) => ({
      name: b.name,
      description: b.description ?? null,
      created_by: ctx.userId,
      organization_id: ctx.activeOrgId,
      visibility: b.visibility ?? 'personal',
    }));

    const { data: created, error } = await supabase
      .from('question_banks')
      .insert(banks)
      .select('*');

    if (error) return toDbFailure(error);
    return success(created);
  }

  async batchDelete(
    data: BatchDeleteQuestionBankInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const { data: banks, error: fetchError } = await supabase
      .from('question_banks')
      .select('*')
      .in('id', data.ids);

    if (fetchError) return toDbFailure(fetchError);
    const ownedBanks = dbRows(banks);
    if (ownedBanks.length === 0) return failure('NOT_FOUND');

    for (const bank of ownedBanks) {
      await check(ctx, Permission.QUESTION_BANK_DELETE, bank);
    }

    const bound = await this.hasBoundAssessmentItems(
      supabase,
      ownedBanks.map((bank) => bank.id),
    );
    if (isFailure(bound)) return bound;
    if (bound.data) return failure('CONFLICT');

    const { error } = await supabase.from('question_banks').delete().in('id', data.ids);
    if (error) return toDbFailure(error);

    return success({ deleted: data.ids.length });
  }

  /**
   * Whether any item in these banks is bound to a non-draft assessment. Deleting the bank
   * cascades to `questions` and then to `assignment_questions`, which would destroy the frozen
   * snapshot a published assessment serves (#1171) — so the delete is refused instead.
   */
  private async hasBoundAssessmentItems(
    supabase: SupabaseClient<Database>,
    bankIds: readonly string[],
  ): Promise<ServiceResult<boolean>> {
    if (bankIds.length === 0) return success(false);

    const { data: questions, error } = await supabase
      .from('questions')
      .select('id')
      .in('bank_id', bankIds);
    if (error) return toDbFailure(error);

    const questionIds = dbRows(questions).map((question) => question.id);
    const assignmentIds = new Set<string>();
    for (let i = 0; i < questionIds.length; i += ID_CHUNK) {
      const { data: links, error: linkError } = await supabase
        .from('assignment_questions')
        .select('assignment_id')
        .in('question_id', questionIds.slice(i, i + ID_CHUNK));
      if (linkError) return toDbFailure(linkError);
      for (const link of dbRows(links)) {
        if (link.assignment_id) assignmentIds.add(link.assignment_id);
      }
    }
    if (assignmentIds.size === 0) return success(false);

    const ids = [...assignmentIds];
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const { data: live, error: liveError } = await supabase
        .from('teacher_assignments')
        .select('id')
        .in('id', ids.slice(i, i + ID_CHUNK))
        .neq('status', 'draft')
        .limit(1);
      if (liveError) return toDbFailure(liveError);
      if (dbRows(live).length > 0) return success(true);
    }
    return success(false);
  }

  /**
   * Loads the bank a single-row write targets and enforces the caller's
   * permission on that row. A missing id is `NOT_FOUND` (never `FORBIDDEN`)
   * so the answer does not confirm that an unreadable bank exists.
   */
  private async loadForWrite(
    supabase: SupabaseClient<Database>,
    id: string,
    ctx: RequestContext,
    permission: string,
  ): Promise<ServiceResult<QuestionBankWriteRow>> {
    const { data: existing, error } = await supabase
      .from('question_banks')
      .select('*, bank_groups(group_id)')
      .eq('id', id)
      .maybeSingle();

    if (error || !existing) return failure('NOT_FOUND');
    await check(ctx, permission, existing);
    return success(existing);
  }

  /**
   * Count the caller's banks for the limit check (#233): inside an org the count
   * is scoped to content owned by the caller **in that org**, so personal-space
   * banks never consume the org plan's capacity. Outside an org the count is the
   * caller's personal (`organization_id IS NULL`) banks, so org banks never
   * consume the personal plan's capacity (#1710).
   */
  private async countOwned(
    supabase: SupabaseClient<Database>,
    ctx: RequestContext,
  ): Promise<number> {
    const query = ownScopedQuery(
      supabase.from('question_banks').select('*', { count: 'exact', head: true }),
      ctx,
    );

    const { count } = await query;
    return count ?? 0;
  }
}
export const questionBankService = wrapService(
  new QuestionBankService(createClient),
  'question-bank.service',
);
