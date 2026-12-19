import type { RequestContext } from '@studiq/authz';
import { accessibleFilter, can, check, Permission } from '@studiq/server/lib/authz';
import { sameOrgId } from '@studiq/server/lib/org-id';
import { applyAccessFilter, ownScopedQuery } from '@studiq/server/lib/query-list';
import { copiedOptions } from '@studiq/server/lib/question-copy';
import {
  canReadQuestionKey,
  readQuestionKeys,
  withSpellingOptionContents,
} from '@studiq/server/lib/question-keys';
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

/** The ids that the caller authors in the active scope and holds `permission` on. */
async function writableIds(
  supabase: Db,
  ids: readonly string[],
  ctx: RequestContext,
  permission: string,
): Promise<ServiceResult<string[]>> {
  const { data, error } = await ownScopedQuery(
    supabase
      .from('questions')
      .select('id, created_by, organization_id')
      .in('id', [...new Set(ids)])
      .neq('status', 'deleted'),
    ctx,
  );
  if (error) return toDbFailure(error);
  const rows = dbRows(data);
  const allowed = await Promise.all(rows.map((row) => can(ctx, permission, row)));
  return success(rows.filter((_, index) => allowed[index]).map((row) => row.id));
}

/**
 * Soft delete of many items (#1171, #1333): one update, so it never half-applies. An item bound to
 * an assessment keeps its row, version and options; one the caller may not delete is skipped.
 */
export async function batchDeleteQuestions(
  supabase: Db,
  input: QuestionBatchDeleteInput,
  ctx: RequestContext,
): Promise<ServiceResult<QuestionBatchResult>> {
  const writable = await writableIds(supabase, input.ids, ctx, Permission.QUESTION_DELETE);
  if (isFailure(writable)) return writable;
  if (writable.data.length === 0) return success(outcome(input.ids, [], () => 'FORBIDDEN'));

  const { data, error } = await supabase
    .from('questions')
    .update({ status: 'deleted' })
    .in('id', writable.data)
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

/** Adds or removes topics on many items that the caller may edit. One write, so no half-state. */
export async function batchQuestionTopics(
  supabase: Db,
  input: QuestionBatchTopicsInput,
  ctx: RequestContext,
): Promise<ServiceResult<QuestionBatchResult>> {
  const writable = await writableIds(supabase, input.ids, ctx, Permission.QUESTION_UPDATE);
  if (isFailure(writable)) return writable;
  const itemIds = writable.data;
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
    if (failed) return failed;
    return result;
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
 * whose key the caller may read is copied; one without it is `FORBIDDEN`, and a sealed, deleted,
 * unreadable or foreign-organisation item is `NOT_FOUND`. The copy is a new item, authored by the
 * caller, with no exposure ledger and no assessment binding.
 * Every read comes before the write, and one function writes all copies in one transaction; the
 * `max_questions` limit counts the copies, not the eligible items.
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

  const forbidden = new Set<string>();
  const eligible = dbRows(sources).filter((source) => {
    const inScope =
      readableIds.has(source.id) &&
      !seal.data.ids.has(source.id) &&
      (!source.organization_id || sameOrgId(source.organization_id, ctx.activeOrgId));
    if (!inScope) return false;
    if (canReadQuestionKey(ctx, source)) return true;
    forbidden.add(source.id);
    return false;
  });
  const reason = (id: string) => (forbidden.has(id) ? 'FORBIDDEN' : 'NOT_FOUND');

  // A key that cannot be read leaves the item out: a copy without its key would be wrong.
  const keys = await readQuestionKeys(eligible.map((source) => source.id));
  const copyable = eligible.flatMap((source) => {
    const key = keys.get(source.id);
    return key ? [{ source, key }] : [];
  });
  if (copyable.length === 0) return success({ ...outcome(ids, [], reason), created: [] });

  await limitsResolver.checkLimit(ctx, 'max_questions', ownedCount, copyable.length);

  const topicIds = [
    ...new Set(
      eligible.flatMap((source) => source.question_topic_assignments.map((link) => link.topic_id)),
    ),
  ];
  const topics = await readableTopicIds(supabase, topicIds, ctx);
  if (isFailure(topics)) return topics;

  const visibility = bank.visibility === 'group' ? 'group' : 'personal';
  // The copies leave in the request order, so `created[i]` is already the copy of `done[i]`.
  const ordered = ids.flatMap((id) => copyable.filter((entry) => entry.source.id === id));
  const items = ordered.map(({ source, key }) => {
    const copyOptions = copiedOptions(
      withSpellingOptionContents(source.type, dbRows(source.question_answers), key),
      key.correctOptionIds,
    );
    return {
      question: {
        type: source.type,
        content: source.content,
        explanation: key.explanation,
        model_answer: key.modelAnswer,
        organization_id: bank.organization_id,
        visibility,
        bank_id: bank.id,
      },
      options:
        source.type === 'spelling'
          ? copyOptions.map((option) => ({
              ...option,
              content: '',
              spelling_answer: option.content,
            }))
          : copyOptions,
      topic_ids: source.question_topic_assignments
        .map((link) => link.topic_id)
        .filter((topicId) => topics.data.has(topicId)),
    };
  });

  const { data: created, error: copyError } = await supabase.rpc('create_questions_with_options', {
    p_items: items,
  });
  if (copyError) return toDbFailure(copyError);

  const done = ordered.map((entry) => entry.source.id);
  const result = outcome(ids, done, reason);
  return success({ ...result, created });
}
