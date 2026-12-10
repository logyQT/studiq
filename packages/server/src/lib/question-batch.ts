import type { RequestContext } from '@studiq/authz';
import { accessibleFilter, check, Permission } from '@studiq/server/lib/authz';
import { sameOrgId } from '@studiq/server/lib/org-id';
import { applyAccessFilter } from '@studiq/server/lib/query-list';
import { copiedOptions } from '@studiq/server/lib/question-copy';
import { canReadQuestionKey, readQuestionKeys } from '@studiq/server/lib/question-keys';
import { sealFor } from '@studiq/server/lib/question-seal';
import { OPTION_READER_COLUMNS } from '@studiq/server/lib/question-view';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { assertTopicsLinkable, readableTopicIds } from '@studiq/server/lib/topic-access';
import { addTopicLinks } from '@studiq/server/lib/topic-links';
import type {
  QuestionBatchCopyInput,
  QuestionBatchCopyResult,
  QuestionBatchDeleteInput,
  QuestionBatchResult,
  QuestionBatchTopicsInput,
} from '@studiq/server/models/question-batch.model';
import { limitsResolver } from '@studiq/server/services/limits';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

type Db = SupabaseClient<Database>;

/** The ids that the action reached, and the others with the reason they stayed out. */
function outcome(
  ids: readonly string[],
  done: readonly string[],
  reason: (id: string) => 'NOT_FOUND' | 'FORBIDDEN',
): QuestionBatchResult {
  const reached = new Set(done);
  // Both lists follow the order of the request, whatever order the database answered in.
  const requested = [...new Set(ids)];
  return {
    done: requested.filter((id) => reached.has(id)),
    skipped: requested.filter((id) => !reached.has(id)).map((id) => ({ id, reason: reason(id) })),
  };
}

/**
 * The ids among `ids` that the caller authors in the active scope: the rule of
 * `QuestionService.delete` and `update`. A personal write stays in the caller's NULL-org rows.
 */
async function authoredIds(
  supabase: Db,
  ids: readonly string[],
  ctx: RequestContext,
): Promise<ServiceResult<string[]>> {
  const query = supabase
    .from('questions')
    .select('id')
    .in('id', [...new Set(ids)])
    .eq('created_by', ctx.userId)
    .neq('status', 'deleted');
  const { data, error } = await (ctx.activeOrgId
    ? query.eq('organization_id', ctx.activeOrgId)
    : query.is('organization_id', null));
  if (error) return toDbFailure(error);
  return success(dbRows(data).map((row) => row.id));
}

/**
 * Soft delete of many items (#1171, #1333): one update, so it never half-applies. An item bound
 * to an assessment keeps its row, version and options. An item that the caller does not author,
 * or that is gone, is skipped.
 */
export async function batchDeleteQuestions(
  supabase: Db,
  input: QuestionBatchDeleteInput,
  ctx: RequestContext,
): Promise<ServiceResult<QuestionBatchResult>> {
  const authored = await authoredIds(supabase, input.ids, ctx);
  if (isFailure(authored)) return authored;
  if (authored.data.length === 0) return success(outcome(input.ids, [], () => 'FORBIDDEN'));

  const { data, error } = await supabase
    .from('questions')
    .update({ status: 'deleted' })
    .in('id', authored.data)
    .eq('created_by', ctx.userId)
    .neq('status', 'deleted')
    .select('id');
  if (error) return toDbFailure(error);

  return success(
    outcome(
      input.ids,
      dbRows(data).map((row) => row.id),
      () => 'FORBIDDEN',
    ),
  );
}

/** Adds or removes topics on many items that the caller authors. One write, so no half-state. */
export async function batchQuestionTopics(
  supabase: Db,
  input: QuestionBatchTopicsInput,
  ctx: RequestContext,
): Promise<ServiceResult<QuestionBatchResult>> {
  const authored = await authoredIds(supabase, input.ids, ctx);
  if (isFailure(authored)) return authored;
  const itemIds = authored.data;
  const result = success(outcome(input.ids, itemIds, () => 'FORBIDDEN'));
  if (itemIds.length === 0) return result;

  if (input.operation === 'add') {
    // Before any write: a topic that the caller cannot read is refused for the whole batch.
    const refused = await assertTopicsLinkable(supabase, input.topicIds, ctx, {
      itemIds,
      readLinks: async (unreadable) => {
        const { data, error } = await supabase
          .from('question_topic_assignments')
          .select('question_id, topic_id')
          .in('question_id', itemIds)
          .in('topic_id', unreadable);
        if (error) return toDbFailure(error);
        return success(
          dbRows(data).map((link) => ({ itemId: link.question_id, topicId: link.topic_id })),
        );
      },
    });
    if (refused) return refused;
    const failed = await addTopicLinks(
      supabase,
      'question_topic_assignments',
      itemIds,
      input.topicIds,
    );
    return failed ?? result;
  }

  const { error } = await supabase
    .from('question_topic_assignments')
    .delete()
    .in('question_id', itemIds)
    .in('topic_id', input.topicIds);
  return error ? toDbFailure(error) : result;
}

/**
 * Copies many items into another bank (#1333). A copy carries the answer key, so only an item
 * whose key the caller may read is copied (`canReadQuestionKey`): the author, or staff whose
 * `question_bank.update` scope reaches it. A sealed, deleted, unreadable or foreign-organisation
 * item is skipped as `NOT_FOUND`; one without key access as `FORBIDDEN`. A copy is a new item
 * with a new id, no exposure ledger and no assessment binding, authored by the caller.
 *
 * Every check and every read comes before the write, and one database function writes all the
 * copies in one transaction. The `max_questions` limit is checked once for the whole batch.
 */
export async function batchCopyQuestions(
  supabase: Db,
  input: QuestionBatchCopyInput,
  ctx: RequestContext,
  ownedCount: number,
): Promise<ServiceResult<QuestionBatchCopyResult>> {
  const { data: bank, error: bankError } = await supabase
    .from('question_banks')
    .select('id, created_by, organization_id, visibility')
    .eq('id', input.targetBankId)
    .maybeSingle();
  if (bankError) return toDbFailure(bankError);
  if (!bank || (bank.organization_id && !sameOrgId(bank.organization_id, ctx.activeOrgId))) {
    return failure('NOT_FOUND');
  }
  await check(ctx, Permission.QUESTION_BANK_UPDATE, bank);

  const ids = [...new Set(input.ids)];
  const { data: sources, error } = await supabase
    .from('questions')
    .select(
      `id, type, content, created_by, organization_id, question_answers:question_options(${OPTION_READER_COLUMNS}), question_topic_assignments(topic_id)`,
    )
    .in('id', ids)
    .neq('status', 'deleted');
  if (error) return toDbFailure(error);

  const filter = await accessibleFilter(ctx, Permission.QUESTION_READ, 'question');
  if (isImpossibleFilter(filter))
    return success({ ...outcome(ids, [], () => 'NOT_FOUND'), created: [] });
  const { data: readable, error: readError } = await applyAccessFilter(
    supabase.from('questions').select('id').in('id', ids),
    filter,
  );
  if (readError) return toDbFailure(readError);
  const readableIds = new Set(dbRows(readable).map((row) => row.id));

  const seal = await sealFor(ctx);
  if (isFailure(seal)) return seal;

  const reasons = new Map<string, 'NOT_FOUND' | 'FORBIDDEN'>();
  const eligible = dbRows(sources).filter((source) => {
    const inScope =
      readableIds.has(source.id) &&
      !seal.data.ids.has(source.id) &&
      (!source.organization_id || sameOrgId(source.organization_id, ctx.activeOrgId));
    if (!inScope) return false;
    if (canReadQuestionKey(ctx, source)) return true;
    reasons.set(source.id, 'FORBIDDEN');
    return false;
  });
  const reason = (id: string) => reasons.get(id) ?? 'NOT_FOUND';
  if (eligible.length === 0) return success({ ...outcome(ids, [], reason), created: [] });

  await limitsResolver.checkLimit(ctx, 'max_questions', ownedCount, eligible.length);

  const keys = await readQuestionKeys(eligible.map((source) => source.id));
  const topicIds = [
    ...new Set(
      eligible.flatMap((source) => source.question_topic_assignments.map((link) => link.topic_id)),
    ),
  ];
  const topics = await readableTopicIds(supabase, topicIds, ctx);
  if (isFailure(topics)) return topics;

  // A key that cannot be read leaves the item out: a copy without its key would be wrong.
  const copyable = eligible.filter((source) => keys.has(source.id));
  for (const source of eligible) if (!keys.has(source.id)) reasons.set(source.id, 'NOT_FOUND');

  const visibility = bank.visibility === 'group' ? 'group' : 'personal';
  const items = copyable.map((source) => {
    const key = keys.get(source.id);
    return {
      question: {
        type: source.type,
        content: source.content,
        explanation: key?.explanation ?? null,
        model_answer: key?.modelAnswer ?? null,
        organization_id: bank.organization_id,
        visibility,
        bank_id: bank.id,
      },
      options: copiedOptions(dbRows(source.question_answers), key?.correctOptionIds ?? []),
      topic_ids: source.question_topic_assignments
        .map((link) => link.topic_id)
        .filter((topicId) => topics.data.has(topicId)),
    };
  });
  if (items.length === 0) return success({ ...outcome(ids, [], reason), created: [] });

  const { data: created, error: copyError } = await supabase.rpc('create_questions_with_options', {
    p_items: items,
  });
  if (copyError) return toDbFailure(copyError);

  // The function answers in the order of `items`; the result follows `done`, the request order.
  const createdBySource = new Map(copyable.map((source, index) => [source.id, created[index]]));
  const result = outcome(
    ids,
    copyable.map((source) => source.id),
    reason,
  );
  return success({
    ...result,
    created: result.done.flatMap((id) => createdBySource.get(id) ?? []),
  });
}
