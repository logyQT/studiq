import { countOwned } from '@studiq/server/lib/usage-counters';
import { readQuestionUsage } from '@studiq/server/lib/question-usage';
import type { QuestionUsage } from '@studiq/server/models/question-usage.model';
import type { RequestContext } from '@studiq/authz';
import { accessibleFilter, check, Permission } from '@studiq/server/lib/authz';
import { recordExposure } from '@studiq/server/lib/exposure-ledger';
import { wrapService } from '@studiq/server/lib/observability';
import { sameOrgId } from '@studiq/server/lib/org-id';
import { applyAccessFilter, type AccessFilter } from '@studiq/server/lib/query-list';
import type { FilterableBuilderWithExtra } from '@studiq/server/lib/postgrest';
import {
  acceptedAnswersOf,
  canReadQuestionKey,
  carriesAnswerKey,
  readQuestionKeys,
  type QuestionKey,
  type QuestionKeyResource,
  withAnswerKey,
  withSpellingOptionContents,
} from '@studiq/server/lib/question-keys';
import { copiedContent, copiedOptions, DEFAULT_COPY_LABEL } from '@studiq/server/lib/question-copy';
import {
  batchCopyQuestions,
  batchDeleteQuestions,
  batchQuestionTopics,
} from '@studiq/server/lib/question-batch';
import { questionAnswerIssues, questionTextIssues } from '@studiq/server/lib/question-explanation';
import { OPTION_READER_COLUMNS } from '@studiq/server/lib/question-view';
import { sealedIdFilter, sealFor } from '@studiq/server/lib/question-seal';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { assertTopicsLinkable, readableTopicIds } from '@studiq/server/lib/topic-access';
import { replaceTopicLinks } from '@studiq/server/lib/topic-links';
import type {
  CreateQuestionInput,
  DuplicateQuestionInput,
  QuestionListQuery,
  StudyReveal,
  StudyRevealInput,
  UpdateQuestionInput,
} from '@studiq/server/models/question.model';
import type {
  QuestionBatchCopyInput,
  QuestionBatchCopyResult,
  QuestionBatchDeleteInput,
  QuestionBatchResult,
  QuestionBatchTopicsInput,
} from '@studiq/server/models/question-batch.model';
import { limitsResolver } from '@studiq/server/services/limits';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/** How many ledger rows one staff read returns; the count stays exact. */
const EXPOSURE_LEDGER_LIMIT = 200;

/** Shape of the `question_topic_assignments(topic_id, topics(id, name))` embed. */
type QuestionTopicLink = {
  topic_id: string;
  topics: { id: string; name: string } | null;
};

/** A question with its answers and flattened readable topics — the staff export shape. */
export type QuestionWithAnswers = Omit<
  Database['public']['Tables']['questions']['Row'],
  'search_vector'
> & {
  question_answers: Array<
    Omit<Database['public']['Tables']['question_options']['Row'], 'question_id' | 'spelling_answer'>
  >;
  topics: Array<{ id: string; name: string }>;
};

/** The reader projection `QUESTION_SELECT` returns before the topics flattening. */
type ReadableQuestionSelectRow = Database['public']['Tables']['questions']['Row'] & {
  question_answers: Array<
    Pick<
      Database['public']['Tables']['question_options']['Row'],
      'id' | 'content' | 'order_index' | 'match_group' | 'match_side'
    >
  >;
  question_topic_assignments: QuestionTopicLink[] | null;
};

/** The fields the reveal path needs from the readable row. */
type RevealReadableQuestion = Pick<
  Database['public']['Tables']['questions']['Row'],
  'id' | 'type' | 'created_by' | 'organization_id'
>;

/**
 * Flattens the assignment embed into the `topics` array the client renders.
 * Topics the caller cannot read (RLS) come back as `null` and are dropped.
 */
function withTopics<T extends { question_topic_assignments?: QuestionTopicLink[] | null }>(
  row: T,
): Omit<T, 'question_topic_assignments'> & { topics: Array<{ id: string; name: string }> } {
  const { question_topic_assignments, ...rest } = row;
  return {
    ...rest,
    topics: (question_topic_assignments ?? [])
      .map((link) => link.topics)
      .filter((topic): topic is { id: string; name: string } => topic != null),
  };
}

/**
 * The question columns every reader may see. `explanation` and `search_vector` are left out:
 * the explanation is part of the key the staff reader adds back, and the search vector indexes
 * it, so a reader payload cannot carry either.
 */
const QUESTION_COLUMNS =
  'id, type, content, visibility, status, version, created_by, organization_id, bank_id, created_at, updated_at';

/**
 * Reader-safe read projection. `!inner` is required when filtering by topic, so the embed
 * narrows parent rows instead of only filtering the nested array. Staff rows gain
 * `explanation` and `is_correct` afterwards, from the service-role key reader.
 */
const QUESTION_SELECT =
  `${QUESTION_COLUMNS}, question_answers:question_options(${OPTION_READER_COLUMNS}), question_topic_assignments(topic_id, topics(id, name))` as const;
const QUESTION_SELECT_BY_TOPIC =
  `${QUESTION_COLUMNS}, question_answers:question_options(${OPTION_READER_COLUMNS}), question_topic_assignments!inner(topic_id, topics(id, name))` as const;

/**
 * Adds the answer key and the explanation to the rows the caller may read them for. Every
 * other row is returned untouched, so a reader payload carries no `is_correct` and no
 * `explanation` at all (absent, not null) — R4.
 */
async function withKeys(
  rows: Array<
    {
      id: string;
      type?: string | null;
      question_answers: readonly { id: string }[];
    } & QuestionKeyResource
  >,
  ctx: RequestContext,
): Promise<unknown[]> {
  const keyedIds = new Set(rows.filter((row) => canReadQuestionKey(ctx, row)).map((row) => row.id));
  const keys =
    keyedIds.size > 0 ? await readQuestionKeys([...keyedIds]) : new Map<string, QuestionKey>();
  return rows.map((row) => {
    if (keyedIds.has(row.id)) return withAnswerKey(row, keys.get(row.id));
    // A spelling item's options are its accepted answers; only the key reader may see them.
    return row.type === 'spelling' ? { ...row, question_answers: [] } : row;
  });
}

/**
 * `%`, `_` and `\` are wildcards / escapes in LIKE: a search for "50%" must mean the text. PostgREST
 *
 * PostgREST turns every `*` of an `ilike` value into `%` BEFORE the pattern reaches SQL, so an
 * escaped `\*` would arrive as an escaped literal `%` and never match a `*`. A `*` in the search
 * therefore becomes the single-character wildcard `_`: it still matches the literal `*` (and,
 * harmlessly, any other character in that place).
 */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/\*/g, '_');
}

export class QuestionService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async create(
    data: CreateQuestionInput,
    ctx: RequestContext,
    bankVisibility?: string,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const questionCount = await countOwned(supabase, ctx, 'questions');
    await limitsResolver.checkLimit(ctx, 'max_questions', questionCount);

    // Before the insert: a refused topic must not leave a question behind (#1541).
    const refused = await assertTopicsLinkable(supabase, data.topicIds ?? [], ctx);
    if (refused) return refused;

    // `questions.visibility` is the two-value `visibility_type` enum. The bank's
    // visibility arrives as a plain string; anything but `group` means the
    // personal default this insert always used.
    const visibility: Database['public']['Enums']['visibility_type'] =
      bankVisibility === 'group' ? 'group' : 'personal';

    const { data: question, error: qError } = await supabase
      .from('questions')
      .insert({
        type: data.type,
        content: data.content,
        explanation: data.explanation ?? null,
        model_answer: data.modelAnswer ?? null,
        created_by: ctx.userId,
        organization_id: ctx.activeOrgId,
        visibility,
        bank_id: data.bankId,
      })
      // Explicit columns: `select()` means `*`, and `*` needs SELECT on `model_answer`, which
      // `authenticated` does not have (#1173) — the insert would come back as a 403.
      .select('id')
      .single();

    if (qError) return toDbFailure(qError);

    if (data.answers.length > 0) {
      const isSpelling = data.type === 'spelling';
      const answersToInsert = data.answers.map((a) => ({
        question_id: question.id,
        content: isSpelling ? '' : a.content,
        is_correct: isSpelling ? true : a.isCorrect,
        order_index: a.orderIndex,
        ...(isSpelling ? { spelling_answer: a.content } : {}),
      }));

      const { error: aError } = await supabase.from('question_options').insert(answersToInsert);
      if (aError) return toDbFailure(aError);
    }

    if (data.topicIds && data.topicIds.length > 0) {
      const topicAssignments = data.topicIds.map((topicId) => ({
        question_id: question.id,
        topic_id: topicId,
      }));
      const { error: tError } = await supabase
        .from('question_topic_assignments')
        .insert(topicAssignments);
      if (tError) return toDbFailure(tError);
    }

    return this.getById(question.id, ctx);
  }

  async list(
    ctx: RequestContext,
    filters?: Partial<QuestionListQuery>,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const page = filters?.page;
    const limit = filters?.limit ?? 25;
    const paged = page !== undefined;

    const filter = await accessibleFilter(ctx, Permission.QUESTION_READ, 'question');
    if (isImpossibleFilter(filter))
      return success(paged ? { items: [], total: 0, page, limit } : []);

    const topicIds = filters?.topicIds ?? [];
    const hasTopicFilter = topicIds.length > 0;
    const columns = hasTopicFilter ? QUESTION_SELECT_BY_TOPIC : QUESTION_SELECT;

    // Items an open assessment holds are absent, not locked (R14): the row filter and the pager
    // total are narrowed together, so a student can never page into a held item.
    const seal = await sealFor(ctx);
    if (isFailure(seal)) return seal;
    const sealedIn = sealedIdFilter(seal.data);

    // One place applies the filter chain, so the rows of a page and the total that drives the
    // pager can never be scoped differently.
    const applyFilters = <T extends FilterableBuilderWithExtra<T>>(q: T): T => {
      let query = applyAccessFilter(q, filter).neq('status', 'deleted');
      if (sealedIn) query = query.not('id', 'in', sealedIn);

      if (filters?.bankId) query = query.eq('bank_id', filters.bankId);
      // The topic embed must be `!inner` for the filter to narrow the parent rows —
      // a plain embed only filters the nested array (same approach as flashcard.service).
      if (hasTopicFilter)
        query = query.filter(
          'question_topic_assignments.topic_id',
          'in',
          `(${topicIds.join(',')})`,
        );
      if (filters?.type) query = query.eq('type', filters.type);
      if (filters?.search) query = query.ilike('content', `%${escapeLike(filters.search)}%`);
      return query;
    };

    let query = applyFilters(
      paged
        ? supabase.from('questions').select(columns, { count: 'exact' })
        : supabase.from('questions').select(columns),
    );

    if (filters?.sortBy || paged) {
      // `id` as the tie-breaker keeps pages stable when many rows share the sort value.
      query = query
        .order(filters?.sortBy ?? 'created_at', { ascending: filters?.sortOrder === 'asc' })
        .order('id');
    }
    if (paged) query = query.range((page - 1) * limit, page * limit - 1);

    const { data, error, count } = await query;
    // PostgREST answers a range past the last row with PGRST103 (416). A page that no longer
    // exists (rows deleted, stale link) is an empty page, not a server error — but the set it
    // paged through still has rows, so the answer carries the real total (the pager clamps to
    // the last page from it).
    if (paged && error?.code === 'PGRST103') {
      const { count: total, error: countError } = await applyFilters(
        supabase.from('questions').select(columns, { count: 'exact', head: true }),
      );
      if (countError) return toDbFailure(countError);
      return success({ items: [], total: total ?? 0, page, limit });
    }
    if (error) return toDbFailure(error);
    const rows = dbRows(data);
    const items = await withKeys(
      rows.map((row) => withTopics(row)),
      ctx,
    );
    return success(paged ? { items, total: count ?? items.length, page, limit } : items);
  }

  /**
   * Every question of one bank, in the full shape an export needs, **without** the
   * `question.read` scope filter, plus the exact number of rows the query matched.
   *
   * The caller must already have checked `question_bank.read` **and** the staff key
   * permission on this bank: reading a bank means reading the whole bank, answer key included
   * (decision B, #678), so the rows are returned with their key through the service-role
   * reader. Reading the questions through `list` instead would apply a second, narrower scope —
   * a role that may read the bank at `organization` scope but questions only at `own` would get
   * a partial file. RLS still bounds the rows to the caller's own or same-organisation questions.
   *
   * `total` is the `count` of the same query, so it stays right when PostgREST clamps the rows at
   * its `max_rows`: `rows.length < total` means the result was cut, not that the bank is smaller.
   */
  async listBankQuestions(
    bankId: string,
  ): Promise<ServiceResult<{ questions: QuestionWithAnswers[]; total: number }>> {
    const supabase = await this.clientFactory();

    const { data, error, count } = await supabase
      .from('questions')
      .select(QUESTION_SELECT, { count: 'exact' })
      .eq('bank_id', bankId)
      .neq('status', 'deleted');
    if (error) return toDbFailure(error);

    const rows = dbRows(data);
    const keys = await readQuestionKeys(rows.map((row) => row.id));
    const questions: QuestionWithAnswers[] = rows.map((row) =>
      withAnswerKey(withTopics(row), keys.get(row.id)),
    );
    return success({ questions, total: count ?? rows.length });
  }

  async getById(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const question = await this.loadReadableQuestion<ReadableQuestionSelectRow>(
      id,
      ctx,
      (supabase, filter) =>
        applyAccessFilter(
          supabase.from('questions').select(QUESTION_SELECT).eq('id', id).neq('status', 'deleted'),
          filter,
        ).maybeSingle(),
      () => failure('NOT_FOUND'),
    );
    if (isFailure(question)) return question;

    const [item] = await withKeys([withTopics(question.data)], ctx);
    return success(item);
  }

  /**
   * The study sheet's reveal (#1175, R8): the explanation of a choice item, the model answer of an
   * open item, and — only when asked for — the correct option ids.
   *
   * The item is loaded through the caller's readable scope, the same one `getById` applies, so
   * the service-role key reader only ever sees an id the caller may read. A sealed item answers
   * `404` exactly like a missing one (R14/R19), before any key read: the refusal must not tell a
   * learner that the item is on their assessment.
   */
  async studyReveal(
    id: string,
    input: StudyRevealInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<StudyReveal>> {
    const question = await this.loadReadableQuestion<RevealReadableQuestion>(
      id,
      ctx,
      (supabase, filter) =>
        applyAccessFilter(
          supabase
            .from('questions')
            .select('id, type, created_by, organization_id')
            .eq('id', id)
            .neq('status', 'deleted'),
          filter,
        ).maybeSingle(),
      (error) => toDbFailure(error),
    );
    if (isFailure(question)) return question;

    const loaded = question.data;
    const key = (await readQuestionKeys([loaded.id])).get(loaded.id);
    const reveal: StudyReveal = {
      type: loaded.type,
      explanation: key?.explanation ?? null,
      modelAnswer: key?.modelAnswer ?? null,
      correctOptionIds: input.includeKey === true ? (key?.correctOptionIds ?? []) : [],
      acceptedAnswers:
        loaded.type === 'spelling' && input.includeKey === true ? acceptedAnswersOf(key) : [],
    };

    // R8: the event stands for a key render, not for opening a sheet. Only what this response
    // actually returns counts, so an empty explanation (or a key not asked for yet) burns nothing.
    // A caller who already holds the key — the item's author, or staff whose `question_bank.update`
    // scope reaches it — is not a student seeing it for the first time, so their reveal records
    // nothing either.
    const rendersKey = carriesAnswerKey({
      explanation: reveal.explanation,
      modelAnswer: reveal.modelAnswer,
      correctOptionIds: reveal.correctOptionIds,
      acceptedAnswers: reveal.acceptedAnswers,
    });
    if (rendersKey && !canReadQuestionKey(ctx, loaded)) {
      const exposure = await recordExposure({ studentId: ctx.userId, questionIds: [loaded.id] });
      if (isFailure(exposure)) return exposure;
    }

    return success(reveal);
  }

  /**
   * The exposure ledger of one item (#1172, R8): which students the system showed its key or
   * explanation to, when, and which classes they shared with the run — plus the pre-exposed count.
   *
   * The staff key permission is the ledger's permission: whoever may read the key may audit who saw
   * it. The answer is a list of events, never a key field. Reads are bounded to the caller's
   * organisation, because a shared item's events span tenants and the ledger names students.
   */
  async exposureLedger(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const { data: question, error } = await supabase
      .from('questions')
      .select('id, created_by, organization_id')
      .eq('id', id)
      .neq('status', 'deleted')
      .maybeSingle();
    if (error) return toDbFailure(error);
    if (!question) return failure('NOT_FOUND');
    // A question of another org is indistinguishable from a missing one (ADR-0015 §7.1);
    // a personal question (organization_id NULL) stays reachable for its author.
    if (question.organization_id && !sameOrgId(question.organization_id, ctx.activeOrgId)) {
      return failure('NOT_FOUND');
    }
    if (!canReadQuestionKey(ctx, question)) return failure('FORBIDDEN');

    const service = createServiceClient();
    const base = service
      .from('exposure_events')
      .select('student_id, group_ids, seen_correct, created_at', { count: 'exact' })
      .eq('question_id', id)
      .order('created_at', { ascending: false })
      .limit(EXPOSURE_LEDGER_LIMIT);
    const scoped = ctx.activeOrgId
      ? base.eq('organization_id', ctx.activeOrgId)
      : base.is('organization_id', null);

    const { data: events, error: eventError, count } = await scoped;
    if (eventError) return toDbFailure(eventError);

    const rows = dbRows(events);
    const studentIds = [...new Set(rows.map((event) => event.student_id))];
    const people = new Map<string, { id: string; full_name: string | null; email: string }>();
    if (studentIds.length > 0) {
      const { data: profiles, error: profileError } = await service
        .from('profiles')
        .select('id, full_name, email')
        .in('id', studentIds);
      if (profileError) return toDbFailure(profileError);
      for (const profile of dbRows(profiles)) people.set(profile.id, profile);
    }

    // The event carries ids; the reader needs the class names, and a UUID is not a name.
    const groupIds = [...new Set(rows.flatMap((event) => event.group_ids))];
    const groups: Array<{ id: string; name: string }> = [];
    if (groupIds.length > 0) {
      const { data: groupRows, error: groupError } = await service
        .from('groups')
        .select('id, name')
        .in('id', groupIds);
      if (groupError) return toDbFailure(groupError);
      groups.push(...dbRows(groupRows));
    }

    return success({
      itemId: id,
      // One event per (student, item), so the row count is the number of students.
      preExposedCount: count ?? rows.length,
      groups,
      events: rows.map((event) => ({
        studentId: event.student_id,
        studentName: people.get(event.student_id)?.full_name ?? null,
        studentEmail: people.get(event.student_id)?.email ?? null,
        seenCorrect: event.seen_correct,
        createdAt: event.created_at,
        groupIds: event.group_ids,
      })),
    });
  }

  /**
   * Usage of the items whose answer key the caller may read. It is a staff view: a learner must
   * not learn that an item is on an assessment, so any other id is left out.
   */
  async usage(
    ids: string[],
    ctx: RequestContext,
  ): Promise<ServiceResult<Record<string, QuestionUsage>>> {
    const supabase = await this.clientFactory();
    const { data, error } = await supabase
      .from('questions')
      .select('id, created_by, organization_id')
      .in('id', ids)
      .neq('status', 'deleted');
    if (error) return toDbFailure(error);

    const allowed = dbRows(data).filter(
      (question) =>
        (!question.organization_id || sameOrgId(question.organization_id, ctx.activeOrgId)) &&
        canReadQuestionKey(ctx, question),
    );
    const usage = await readQuestionUsage(
      allowed.map((question) => question.id),
      ctx,
    );
    if (isFailure(usage)) return usage;
    return success(Object.fromEntries(usage.data));
  }

  async update(
    id: string,
    data: UpdateQuestionInput,
    ctx: RequestContext,
    bankVisibility?: string,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    // R16/R17 are rules about the item, not about the patch: an update that renames an option can
    // make an untouched explanation illegal, and one that does not resend the explanation still
    // has to be judged against the stored one. The check therefore runs on the merged item, after
    // proving the caller authors it, and answers the same per-field issues a create does.
    const current = await this.loadTextState(supabase, id, ctx);
    if (isFailure(current)) return current;

    const type = data.type ?? current.data.type;
    const mergedAnswers = data.answers
      ? data.answers.map((answer) => ({
          content: answer.content,
          isCorrect: answer.isCorrect,
        }))
      : current.data.answers;
    const issues = [
      ...questionTextIssues({
        type,
        explanation: data.explanation !== undefined ? data.explanation : current.data.explanation,
        // A stored model answer is judged against the key reader's copy when the patch omits it,
        // otherwise renaming an open item would demand its answer back. `loadTextState` proved the
        // caller authors this item, which is what makes that service-role read safe.
        modelAnswer:
          data.modelAnswer !== undefined
            ? data.modelAnswer
            : type === 'open'
              ? current.data.modelAnswer
              : undefined,
        options: data.answers ? data.answers.map((answer) => answer.content) : current.data.options,
      }),
      ...questionAnswerIssues(type, mergedAnswers),
    ];
    if (issues.length > 0) return failure('UNPROCESSABLE_ENTITY', issues);

    const refused = await assertTopicsLinkable(supabase, data.topicIds ?? [], ctx, {
      itemIds: [id],
      readLinks: async (unreadable) => {
        const { data: links, error } = await supabase
          .from('question_topic_assignments')
          .select('question_id, topic_id')
          .eq('question_id', id)
          .in('topic_id', unreadable);
        if (error) return toDbFailure(error);
        return success(
          dbRows(links).map((link) => ({ itemId: link.question_id, topicId: link.topic_id })),
        );
      },
    });
    if (refused) return refused;

    const updateFields: Database['public']['Tables']['questions']['Update'] = {};
    if (data.type) updateFields.type = data.type;
    if (data.content) updateFields.content = data.content;
    if (data.explanation !== undefined) updateFields.explanation = data.explanation;
    if (data.modelAnswer !== undefined) updateFields.model_answer = data.modelAnswer;

    // `loadTextState` already proved the caller authors this row in the active scope. A move or
    // a topic-only edit has no scalar column to update: an empty PATCH returns no row from
    // PostgREST, so skip it instead of reading that as a missing row.
    if (Object.keys(updateFields).length > 0) {
      let updateQuery = supabase
        .from('questions')
        .update(updateFields)
        .eq('id', id)
        .eq('created_by', ctx.userId)
        .neq('status', 'deleted');

      // questions.organization_id is nullable (personal questions). Mirror `accessibleFilter`'s
      // `own` scope: apply the tenant filter only while an org is active, otherwise stay in the
      // caller's NULL-org rows. A bare .eq('organization_id', null) serialises to `eq.null` →
      // 22P02 → 500 (#148).
      if (ctx.activeOrgId) updateQuery = updateQuery.eq('organization_id', ctx.activeOrgId);
      else updateQuery = updateQuery.is('organization_id', null);

      // `select('id')` for the same reason as `create`: a bare `select()` is `*` (#1173).
      const { data: question, error: qError } = await updateQuery.select('id').single();

      if (qError && qError.code !== 'PGRST116') return toDbFailure(qError);
      if (!question || (Array.isArray(question) && question.length === 0))
        return failure('FORBIDDEN');
    }
    if (data.answers) {
      // One function, one transaction: a failed write keeps the old options (#1647).
      const { error: optionsError } = await supabase.rpc('replace_question_options', {
        p_question_id: id,
        p_options: data.answers.map((a) => ({
          content: type === 'spelling' ? '' : a.content,
          is_correct: type === 'spelling' ? true : a.isCorrect,
          order_index: a.orderIndex,
          ...(type === 'spelling' ? { spelling_answer: a.content } : {}),
        })),
      });
      if (optionsError) return toDbFailure(optionsError);
    }

    if (data.bankId !== undefined) {
      const bFields: Database['public']['Tables']['questions']['Update'] = { bank_id: data.bankId };
      if (bankVisibility !== undefined) {
        bFields.visibility = bankVisibility === 'group' ? 'group' : 'personal';
      }
      const { error: bError } = await supabase.from('questions').update(bFields).eq('id', id);
      if (bError) return toDbFailure(bError);
    }

    if (data.topicIds !== undefined) {
      const topicLinksFailed = await replaceTopicLinks(
        supabase,
        'question_topic_assignments',
        [id],
        data.topicIds,
      );
      if (topicLinksFailed) return topicLinksFailed;
    }

    return this.getById(id, ctx);
  }

  /**
   * A copy of one item in the same bank, to write a variant from (#1357). The copy has the same
   * type, text, options with their correct flags, explanation, model answer and the topics the
   * caller can read. It is a new item: a new id, no exposure ledger and no assessment binding.
   *
   * Who may copy is who may read the key (the author, or staff whose `question_bank.update` scope
   * reaches the item), because the copy carries it. The item is loaded through the caller's own
   * client first, so RLS decides what exists for them, and only then does the service-role key
   * reader see its id. A sealed, deleted, unreadable or foreign-organisation item is `NOT_FOUND`.
   * Before the write the source must also pass the read scope of `getById`, which answers the copy:
   * outside it (a personal item while an organisation is active) the copy would be stored, then 404.
   * The copy belongs to the caller. One function call writes the question, the options and the
   * topic links, so a failure leaves nothing behind.
   */
  async duplicate(
    id: string,
    input: DuplicateQuestionInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const sealed = await this.refuseSealed(id, ctx);
    if (sealed) return sealed;

    const { data: source, error } = await supabase
      .from('questions')
      .select(
        `id, type, content, visibility, bank_id, created_by, organization_id, question_answers:question_options(${OPTION_READER_COLUMNS}), question_topic_assignments(topic_id)`,
      )
      .eq('id', id)
      .neq('status', 'deleted')
      .maybeSingle();
    if (error) return toDbFailure(error);
    // A question of another organisation is indistinguishable from a missing one (ADR-0015 §7.1).
    if (
      !source ||
      (source.organization_id && !sameOrgId(source.organization_id, ctx.activeOrgId))
    ) {
      return failure('NOT_FOUND');
    }
    if (!canReadQuestionKey(ctx, source)) return failure('FORBIDDEN');

    const filter = await accessibleFilter(ctx, Permission.QUESTION_READ, 'question');
    if (isImpossibleFilter(filter)) return failure('NOT_FOUND');
    const { data: readableSource, error: readError } = await applyAccessFilter(
      supabase.from('questions').select('id').eq('id', source.id),
      filter,
    ).maybeSingle();
    if (readError) return toDbFailure(readError);
    if (!readableSource) return failure('NOT_FOUND');

    const { data: bank, error: bankError } = await supabase
      .from('question_banks')
      .select('id, created_by, organization_id')
      .eq('id', source.bank_id)
      .maybeSingle();
    if (bankError) return toDbFailure(bankError);
    if (!bank) return failure('NOT_FOUND');
    await check(ctx, Permission.QUESTION_BANK_UPDATE, bank);

    await limitsResolver.checkLimit(
      ctx,
      'max_questions',
      await countOwned(supabase, ctx, 'questions'),
    );

    const key = (await readQuestionKeys([source.id])).get(source.id);
    if (!key) return failure('NOT_FOUND');

    const topicIds = source.question_topic_assignments.map((link) => link.topic_id);
    const readable = await readableTopicIds(supabase, topicIds, ctx);
    if (isFailure(readable)) return readable;

    const copyOptions = copiedOptions(
      withSpellingOptionContents(source.type, dbRows(source.question_answers), key),
      key.correctOptionIds,
    );
    const { data: copyId, error: copyError } = await supabase.rpc('create_question_with_options', {
      p_question: {
        type: source.type,
        content: copiedContent(input.label ?? DEFAULT_COPY_LABEL, source.content),
        explanation: key.explanation,
        model_answer: key.modelAnswer,
        organization_id: source.organization_id,
        visibility: source.visibility,
        bank_id: source.bank_id,
      },
      p_options:
        source.type === 'spelling'
          ? copyOptions.map((option) => ({
              ...option,
              content: '',
              spelling_answer: option.content,
            }))
          : copyOptions,
      p_topic_ids: topicIds.filter((topicId) => readable.data.has(topicId)),
    });
    if (copyError) return toDbFailure(copyError);

    return this.getById(copyId, ctx);
  }

  /**
   * Soft delete (#1171): an item bound to an assessment is never destroyed. The row keeps its
   * version and options, so a published snapshot stays coherent; every read path filters
   * `status = 'deleted'`, which is what hides it from authoring and practice.
   */
  async delete(id: string, ctx: RequestContext): Promise<ServiceResult<void>> {
    const supabase = await this.clientFactory();

    let deleteQuery = supabase
      .from('questions')
      .update({ status: 'deleted' })
      .eq('id', id)
      .eq('created_by', ctx.userId)
      .neq('status', 'deleted');

    // Mirror `accessibleFilter`'s `own` scope like the update sibling: a personal delete
    // stays in the caller's NULL-org rows, so an org question is refused there (#1711).
    if (ctx.activeOrgId) deleteQuery = deleteQuery.eq('organization_id', ctx.activeOrgId);
    else deleteQuery = deleteQuery.is('organization_id', null);

    const { data, error } = await deleteQuery.select('id').single();

    if (error && error.code !== 'PGRST116') return toDbFailure(error);
    if (!data || (Array.isArray(data) && data.length === 0)) return failure('FORBIDDEN');

    return success(undefined);
  }

  async batchDelete(
    input: QuestionBatchDeleteInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<QuestionBatchResult>> {
    return batchDeleteQuestions(await this.clientFactory(), input, ctx);
  }

  async batchTopics(
    input: QuestionBatchTopicsInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<QuestionBatchResult>> {
    return batchQuestionTopics(await this.clientFactory(), input, ctx);
  }

  async batchCopy(
    input: QuestionBatchCopyInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<QuestionBatchCopyResult>> {
    const supabase = await this.clientFactory();
    return batchCopyQuestions(supabase, input, ctx, await countOwned(supabase, ctx, 'questions'));
  }

  /**
   * The author's stored item, in the shape the authoring rules judge: type, explanation and option
   * texts. Scoped to the caller exactly like the write, so a foreign item is `FORBIDDEN` here and
   * not only at the update.
   *
   * `explanation` and `model_answer` are not readable through the caller's own client (#1180,
   * #1173), so they come from the key reader — the row just proved the caller authors this item,
   * which is what makes a service-role read of it safe.
   */
  private async loadTextState(
    supabase: SupabaseClient<Database>,
    id: string,
    ctx: RequestContext,
  ): Promise<
    ServiceResult<{
      type: Database['public']['Enums']['question_type'];
      explanation: string | null;
      modelAnswer: string | null;
      options: string[];
      answers: Array<{ content: string; isCorrect: boolean }>;
    }>
  > {
    let query = supabase
      .from('questions')
      .select(`type, question_answers:question_options(${OPTION_READER_COLUMNS})`)
      .eq('id', id)
      .eq('created_by', ctx.userId)
      .neq('status', 'deleted');
    if (ctx.activeOrgId) query = query.eq('organization_id', ctx.activeOrgId);
    else query = query.is('organization_id', null);

    const { data, error } = await query.maybeSingle();
    if (error) return toDbFailure(error);
    if (!data) return failure('FORBIDDEN');

    const key = (await readQuestionKeys([id])).get(id);
    const correct = new Set(key ? key.correctOptionIds : []);
    const storedOptions = dbRows(data.question_answers).map((option) => ({
      ...option,
      content: option.content,
      order_index: option.order_index,
      isCorrect: correct.has(option.id),
    }));
    const resolvedOptions = withSpellingOptionContents(data.type, storedOptions, key);
    return success({
      type: data.type,
      explanation: key?.explanation ?? null,
      modelAnswer: key?.modelAnswer ?? null,
      options: resolvedOptions.map((option) => option.content),
      answers: resolvedOptions.map((option) => ({
        content: option.content,
        isCorrect: option.isCorrect,
      })),
    });
  }

  /**
   * A sealed item answers `404` — identical to an item that does not exist, so the refusal is not
   * an oracle for "this item is on your assessment" (R14/R19). `null` when the item is not sealed.
   */
  private async refuseSealed(
    id: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<never> | null> {
    const seal = await sealFor(ctx);
    if (isFailure(seal)) return seal;
    return seal.data.ids.has(id) ? failure('NOT_FOUND') : null;
  }

  /**
   * The readable scope of one question for this caller: a sealed item refuses before the query,
   * and an unreadable or foreign-org item answers `NOT_FOUND` through the same scope as getById.
   */
  private async readableQuestionFilter(
    id: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<AccessFilter>> {
    const sealed = await this.refuseSealed(id, ctx);
    if (sealed) return sealed;
    const filter = await accessibleFilter(ctx, Permission.QUESTION_READ, 'question');
    if (isImpossibleFilter(filter)) return failure('NOT_FOUND');
    return success(filter);
  }

  /**
   * Loads one readable question through the caller's scope. `mapError` keeps each caller's
   * existing database-error contract; a missing or refused row always answers `NOT_FOUND`.
   */
  private async loadReadableQuestion<T>(
    id: string,
    ctx: RequestContext,
    load: (
      supabase: SupabaseClient<Database>,
      filter: AccessFilter,
    ) => PromiseLike<{ data: T | null; error: PostgrestError | null }>,
    mapError: (error: PostgrestError) => ServiceResult<never>,
  ): Promise<ServiceResult<T>> {
    const supabase = await this.clientFactory();

    const filter = await this.readableQuestionFilter(id, ctx);
    if (isFailure(filter)) return filter;

    const { data, error } = await load(supabase, filter.data);
    if (error) return mapError(error);
    if (!data) return failure('NOT_FOUND');
    return success(data as T);
  }
}
export const questionService = wrapService(new QuestionService(createClient), 'question.service');
