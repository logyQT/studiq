import { AccountType, type RequestContext } from '@studiq/authz';
import { check } from '@studiq/server/lib/authz';
import { failure } from '@studiq/server/lib/service-result';
import { assertTopicsLinkable } from '@studiq/server/lib/topic-access';
import {
  batchCopyQuestions,
  batchDeleteQuestions,
  batchQuestionTopics,
} from '@studiq/server/lib/question-batch';
import {
  QuestionBatchCopySchema,
  QuestionBatchDeleteSchema,
  QuestionBatchTopicsSchema,
} from '@studiq/server/models/question-batch.model';
import { addTopicLinks } from '@studiq/server/lib/topic-links';
import { limitsResolver } from '@studiq/server/services/limits';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';

// #1333: bulk actions on questions. Delete and topics reach only the caller's own items; a copy
// needs the answer key, so it skips the items whose key the caller may not read.

// `can` stays real, so the permission scopes of the caller decide each write.
vi.mock('@studiq/server/lib/authz', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/authz')>()),
  accessibleFilter: vi.fn().mockResolvedValue({}),
  check: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@studiq/server/lib/query-list', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/query-list')>()),
  applyAccessFilter: (query: unknown) => query,
}));

const keys = vi.hoisted(() => ({ readable: new Set<string>(), missing: new Set<string>() }));
vi.mock('@studiq/server/lib/question-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-keys')>()),
  canReadQuestionKey: (_ctx: unknown, question: { id: string }) => keys.readable.has(question.id),
  readQuestionKeys: vi.fn((ids: readonly string[]) =>
    Promise.resolve(
      new Map(
        ids
          .filter((id) => !keys.missing.has(id))
          .map((id) => [
            id,
            {
              explanation: `why-${id}`,
              modelAnswer: null,
              correctOptionIds: ['opt-b'],
            },
          ]),
      ),
    ),
  ),
}));
const seal = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock('@studiq/server/lib/question-seal', () => ({
  sealFor: () => Promise.resolve({ success: true, data: { ids: seal.ids } }),
}));
vi.mock('@studiq/server/services/limits', () => ({
  limitsResolver: { checkLimit: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('@studiq/server/lib/topic-access', () => ({
  assertTopicsLinkable: vi.fn().mockResolvedValue(null),
  readableTopicIds: vi.fn().mockResolvedValue({ success: true, data: new Set(['t-1']) }),
}));
vi.mock('@studiq/server/lib/topic-links', () => ({
  addTopicLinks: vi.fn().mockResolvedValue(null),
}));

const ctx: RequestContext = {
  userId: 'me',
  accountType: AccountType.EDUCATOR,
  traceId: 't',
  url: '',
  method: 'POST',
  activeOrgId: 'org-1',
  orgRoleId: 'role',
  groupIds: [],
  permissionScopes: { 'question.delete': 'own', 'question.update': 'own' },
};

const ids = ['own-1', 'own-2', 'foreign'];

/** A row of the caller, as the write paths read it. */
const own = (id: string) => ({ id, created_by: 'me', organization_id: 'org-1' });

/** The items that the copy function received. */
function copiedItems(rpc: ReturnType<typeof vi.fn>): unknown[] {
  const call: unknown = rpc.mock.calls[0];
  const args = Array.isArray(call) ? (call[1] as unknown) : null;
  const items = typeof args === 'object' && args !== null && 'p_items' in args ? args.p_items : [];
  return Array.isArray(items) ? (items as unknown[]) : [];
}

/** The `created_by` equality filters that a chain received, with their values. */
function createdByFilters(query: { eq: ReturnType<typeof vi.fn> }) {
  return query.eq.mock.calls.filter(([column]) => column === 'created_by');
}

/** A PostgREST chain per table: every call returns the chain, awaiting it answers `rows`. */
function table(rows: unknown) {
  const query: Record<string, ReturnType<typeof vi.fn>> & { then: unknown } = {
    select: vi.fn(() => query),
    in: vi.fn(() => query),
    eq: vi.fn(() => query),
    neq: vi.fn(() => query),
    is: vi.fn(() => query),
    update: vi.fn(() => query),
    delete: vi.fn(() => query),
    maybeSingle: vi.fn(() => Promise.resolve({ data: rows, error: null })),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: rows, error: null }),
  };
  return query;
}

beforeEach(() => {
  vi.clearAllMocks();
  keys.readable = new Set();
  keys.missing = new Set();
  seal.ids = new Set();
});

describe('batchDeleteQuestions (#1333)', () => {
  it('soft-deletes the items the caller authors and skips the others', async () => {
    const questions = table([own('own-1'), own('own-2')]);
    const client = asSupabaseClient({ from: () => questions });

    const result = await batchDeleteQuestions(client, { ids }, ctx);

    expect(result.success && result.data).toEqual({
      done: ['own-1', 'own-2'],
      skipped: [{ id: 'foreign', reason: 'FORBIDDEN' }],
    });
    // A soft delete: the row is updated, never removed.
    expect(questions.update).toHaveBeenCalledWith({ status: 'deleted' });
    expect(questions.delete).not.toHaveBeenCalled();
    expect(questions.eq).toHaveBeenCalledWith('organization_id', 'org-1');
    // The author is filtered twice: when the ids are read, and again in the update itself.
    expect(createdByFilters(questions)).toHaveLength(2);
    // The ids are read (deduplicated), then the update names only the authored ones, and both
    // leave a deleted row alone.
    expect(questions.in).toHaveBeenNthCalledWith(1, 'id', ids);
    expect(questions.in).toHaveBeenNthCalledWith(2, 'id', ['own-1', 'own-2']);
    expect(questions.neq.mock.calls).toEqual([
      ['status', 'deleted'],
      ['status', 'deleted'],
    ]);
  });

  it('writes nothing when the caller authors none of the items', async () => {
    const questions = table([]);

    const result = await batchDeleteQuestions(
      asSupabaseClient({ from: () => questions }),
      { ids },
      ctx,
    );

    expect(result.success && result.data.done).toEqual([]);
    expect(questions.update).not.toHaveBeenCalled();
  });
});

/** The caller of `ctx`, with a role that does not hold `key`. */
const without = (key: string): RequestContext => ({
  ...ctx,
  permissionScopes: { ...ctx.permissionScopes, [key]: null },
});

describe('the permission of each item (#1333)', () => {
  const skipped = ids.map((id) => ({ id, reason: 'FORBIDDEN' }));

  it('deletes nothing without `question.delete`, also the items the caller authors', async () => {
    const questions = table([own('own-1'), own('own-2')]);
    const client = asSupabaseClient({ from: () => questions });

    const result = await batchDeleteQuestions(client, { ids }, without('question.delete'));

    expect(result.success && result.data).toEqual({ done: [], skipped });
    expect(questions.update).not.toHaveBeenCalled();
  });

  it.each(['add', 'remove'] as const)(
    'changes no topic (%s) without `question.update`',
    async (operation) => {
      const links = table(null);
      const client = asSupabaseClient({
        from: (name: string) => (name === 'questions' ? table([own('own-1')]) : links),
      });

      const result = await batchQuestionTopics(
        client,
        { ids, operation, topicIds: ['t-1'] },
        without('question.update'),
      );

      expect(result.success && result.data).toEqual({ done: [], skipped });
      expect(addTopicLinks).not.toHaveBeenCalled();
      expect(links.delete).not.toHaveBeenCalled();
    },
  );
});

describe('batchQuestionTopics (#1333)', () => {
  it('adds the topics to the authored items only', async () => {
    const questions = table([own('own-1')]);

    const result = await batchQuestionTopics(
      asSupabaseClient({ from: () => questions }),
      { ids, operation: 'add', topicIds: ['t-1'] },
      ctx,
    );

    expect(result.success && result.data).toEqual({
      done: ['own-1'],
      skipped: [
        { id: 'own-2', reason: 'FORBIDDEN' },
        { id: 'foreign', reason: 'FORBIDDEN' },
      ],
    });
    expect(addTopicLinks).toHaveBeenCalledWith(
      expect.anything(),
      'question_topic_assignments',
      ['own-1'],
      ['t-1'],
    );
    // Only the caller's own rows are read as targets; the topics write never sees another author.
    expect(createdByFilters(questions)).toEqual([['created_by', 'me']]);
  });

  it('reads the links it carries for the authored items and the unreadable topics only', async () => {
    const links = table([{ question_id: 'own-1', topic_id: 't-x' }]);
    const client = asSupabaseClient({
      from: (name: string) => (name === 'questions' ? table([own('own-1')]) : links),
    });

    await batchQuestionTopics(client, { ids, operation: 'add', topicIds: ['t-x'] }, ctx);
    const carried = vi.mocked(assertTopicsLinkable).mock.calls[0]?.[3];
    const read = await carried?.readLinks(['t-x']);

    expect(carried?.itemIds).toEqual(['own-1']);
    expect(links.in).toHaveBeenCalledWith('question_id', ['own-1']);
    expect(links.in).toHaveBeenCalledWith('topic_id', ['t-x']);
    expect(read).toEqual({ success: true, data: [{ itemId: 'own-1', topicId: 't-x' }] });
  });

  it('refuses the whole call, writing no link, when a topic cannot be linked', async () => {
    vi.mocked(assertTopicsLinkable).mockResolvedValueOnce(failure('NOT_FOUND'));

    const result = await batchQuestionTopics(
      asSupabaseClient({ from: () => table([own('own-1')]) }),
      { ids, operation: 'add', topicIds: ['t-hidden'] },
      ctx,
    );

    expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
    expect(addTopicLinks).not.toHaveBeenCalled();
  });

  it('removes the topics from the authored items only', async () => {
    const links = table(null);
    const client = asSupabaseClient({
      from: (name: string) => (name === 'questions' ? table([own('own-1')]) : links),
    });

    await batchQuestionTopics(client, { ids, operation: 'remove', topicIds: ['t-1'] }, ctx);

    expect(links.delete).toHaveBeenCalled();
    expect(links.in).toHaveBeenCalledWith('question_id', ['own-1']);
    expect(links.in).toHaveBeenCalledWith('topic_id', ['t-1']);
    expect(addTopicLinks).not.toHaveBeenCalled();
  });
});

const source = (id: string, organizationId = 'org-1') => ({
  id,
  type: 'mcq',
  content: `text-${id}`,
  created_by: 'other',
  organization_id: organizationId,
  question_answers: [
    {
      id: 'opt-a',
      content: 'A',
      order_index: 0,
      match_group: null,
      match_side: null,
    },
    {
      id: 'opt-b',
      content: 'B',
      order_index: 1,
      match_group: null,
      match_side: null,
    },
  ],
  question_topic_assignments: [{ topic_id: 't-1' }, { topic_id: 't-hidden' }],
});

describe('batchCopyQuestions (#1333)', () => {
  const bank = {
    id: 'bank-2',
    created_by: 'me',
    organization_id: 'org-1',
    visibility: 'group',
  };
  function copyClient(
    sources: Array<ReturnType<typeof source>>,
    { readable = sources.map((s) => s.id), created = ['new-1', 'new-2'] } = {},
  ) {
    const rpc = vi.fn().mockResolvedValue({ data: created, error: null });
    const reads = table(readable.map((id) => ({ id })));
    const questions = table(sources);
    const banks = table(bank);
    // The first read of `questions` is the source rows, the second the readable ids.
    const from = vi
      .fn()
      .mockImplementation((name: string) =>
        name === 'question_banks' ? banks : from.mock.calls.length === 2 ? questions : reads,
      );
    return { client: asSupabaseClient({ from, rpc }), rpc, banks, questions };
  }

  const input = { ids: ['a', 'b', 'no-key'], targetBankId: bank.id };

  it('copies the items with a readable key and skips the rest with a reason', async () => {
    keys.readable = new Set(['a', 'b']);
    const { client, rpc } = copyClient([source('a'), source('b'), source('no-key')]);

    const result = await batchCopyQuestions(client, input, ctx, 7);

    expect(result.success && result.data).toEqual({
      done: ['a', 'b'],
      skipped: [{ id: 'no-key', reason: 'FORBIDDEN' }],
      created: ['new-1', 'new-2'],
    });
    const items = copiedItems(rpc);
    expect(items).toHaveLength(2);
    // Same text, options with the right flag and the key, in the target bank, readable topics only.
    expect(items[0]).toEqual({
      question: {
        type: 'mcq',
        content: 'text-a',
        explanation: 'why-a',
        model_answer: null,
        organization_id: 'org-1',
        visibility: 'group',
        bank_id: 'bank-2',
      },
      options: [
        {
          content: 'A',
          is_correct: false,
          order_index: 0,
          match_group: null,
          match_side: null,
        },
        {
          content: 'B',
          is_correct: true,
          order_index: 1,
          match_group: null,
          match_side: null,
        },
      ],
      topic_ids: ['t-1'],
    });
    expect(check).toHaveBeenCalledWith(ctx, 'question_bank.update', bank);
  });

  it('sends the copies in the request order, so `created[i]` is the copy of `done[i]`', async () => {
    keys.readable = new Set(['a', 'b']);
    // The database answers a then b; the request names b then a, and the function answers in
    // the order of the items it received.
    const { client, rpc } = copyClient([source('a'), source('b')], {
      created: ['new-b', 'new-a'],
    });

    const result = await batchCopyQuestions(
      client,
      { ids: ['b', 'a'], targetBankId: bank.id },
      ctx,
      0,
    );

    expect(copiedItems(rpc)[0]).toMatchObject({ question: { content: 'text-b' } });
    expect(copiedItems(rpc)[1]).toMatchObject({ question: { content: 'text-a' } });
    expect(result.success && result.data).toMatchObject({
      done: ['b', 'a'],
      created: ['new-b', 'new-a'],
    });
  });

  it('skips an item that the read scope of the caller does not reach', async () => {
    keys.readable = new Set(['a', 'b']);
    const { client, rpc } = copyClient([source('a'), source('b')], {
      readable: ['a'],
    });

    const result = await batchCopyQuestions(
      client,
      { ids: ['a', 'b'], targetBankId: bank.id },
      ctx,
      0,
    );

    expect(result.success && result.data.done).toEqual(['a']);
    expect(result.success && result.data.skipped).toEqual([{ id: 'b', reason: 'NOT_FOUND' }]);
    expect(copiedItems(rpc)).toHaveLength(1);
  });

  it('reads the target bank by id and the sources by id, never a deleted one', async () => {
    keys.readable = new Set(['a', 'b']);
    const { client, banks, questions } = copyClient([source('a'), source('b')]);

    await batchCopyQuestions(client, { ids: ['a', 'b', 'a'], targetBankId: bank.id }, ctx, 0);

    expect(banks.eq).toHaveBeenCalledWith('id', 'bank-2');
    expect(questions.in).toHaveBeenCalledWith('id', ['a', 'b']);
    expect(questions.neq).toHaveBeenCalledWith('status', 'deleted');
  });

  it('checks the question limit once for the number of copies', async () => {
    keys.readable = new Set(['a', 'b']);
    const { client } = copyClient([source('a'), source('b')]);

    await batchCopyQuestions(client, { ids: ['a', 'b'], targetBankId: bank.id }, ctx, 7);

    expect(limitsResolver.checkLimit).toHaveBeenCalledOnce();
    expect(limitsResolver.checkLimit).toHaveBeenCalledWith(ctx, 'max_questions', 7, 2);
  });

  it('counts the copies, not the eligible items, against the question limit', async () => {
    keys.readable = new Set(['a', 'b']);
    // `b` passes the key check but its key cannot be read, so it is not copied.
    keys.missing = new Set(['b']);
    const { client, rpc } = copyClient([source('a'), source('b')], { created: ['new-1'] });

    const result = await batchCopyQuestions(
      client,
      { ids: ['a', 'b'], targetBankId: bank.id },
      ctx,
      5,
    );

    expect(limitsResolver.checkLimit).toHaveBeenCalledWith(ctx, 'max_questions', 5, 1);
    expect(result.success && result.data).toEqual({
      done: ['a'],
      skipped: [{ id: 'b', reason: 'NOT_FOUND' }],
      created: ['new-1'],
    });
    expect(copiedItems(rpc)).toHaveLength(1);
  });

  it('skips a sealed item and an item of another organisation', async () => {
    keys.readable = new Set(['a', 'b', 'no-key']);
    seal.ids = new Set(['a']);
    const { client, rpc } = copyClient([source('a'), source('b', 'org-2'), source('no-key')]);

    const result = await batchCopyQuestions(client, input, ctx, 0);

    expect(result.success && result.data.done).toEqual(['no-key']);
    expect(result.success && result.data.skipped).toEqual([
      { id: 'a', reason: 'NOT_FOUND' },
      { id: 'b', reason: 'NOT_FOUND' },
    ]);
    expect(copiedItems(rpc)).toHaveLength(1);
  });

  it('writes nothing when no item can be copied', async () => {
    const { client, rpc } = copyClient([source('a')]);

    const result = await batchCopyQuestions(client, input, ctx, 0);

    expect(result.success && result.data.created).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
    expect(limitsResolver.checkLimit).not.toHaveBeenCalled();
  });

  it('refuses a target bank that does not exist', async () => {
    const client = asSupabaseClient({ from: () => table(null) });

    const result = await batchCopyQuestions(client, input, ctx, 0);

    expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
  });

  it('refuses a target bank of another organisation', async () => {
    const client = asSupabaseClient({
      from: () => table({ ...bank, organization_id: 'org-2' }),
    });

    const result = await batchCopyQuestions(client, input, ctx, 0);

    expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
  });

  it('caps one action at 200 items', () => {
    const many = Array.from({ length: 201 }, () => crypto.randomUUID());
    expect(
      QuestionBatchCopySchema.safeParse({
        ids: many,
        targetBankId: crypto.randomUUID(),
      }).success,
    ).toBe(false);
  });
});

/** Whether a topic change with this many topic ids is a valid request. */
const topicsAccepted = (count: number) =>
  QuestionBatchTopicsSchema.safeParse({
    ids: [crypto.randomUUID()],
    operation: 'remove',
    topicIds: Array.from({ length: count }, () => crypto.randomUUID()),
  }).success;

describe('the bounds of a bulk request (#1333)', () => {
  const one = [crypto.randomUUID()];
  const topic = crypto.randomUUID();

  it('wants at least one id, whichever action', () => {
    const bank = crypto.randomUUID();
    expect(QuestionBatchDeleteSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(QuestionBatchDeleteSchema.safeParse({ ids: one }).success).toBe(true);
    expect(QuestionBatchCopySchema.safeParse({ ids: [], targetBankId: bank }).success).toBe(false);
    expect(QuestionBatchCopySchema.safeParse({ ids: one, targetBankId: bank }).success).toBe(true);
    const topics = { operation: 'add', topicIds: [topic] };
    expect(QuestionBatchTopicsSchema.safeParse({ ids: [], ...topics }).success).toBe(false);
    expect(QuestionBatchTopicsSchema.safeParse({ ids: one, ...topics }).success).toBe(true);
  });

  it('takes between 1 and 50 topics', () => {
    expect(topicsAccepted(0)).toBe(false);
    expect(topicsAccepted(1)).toBe(true);
    expect(topicsAccepted(50)).toBe(true);
    expect(topicsAccepted(51)).toBe(false);
  });
});
