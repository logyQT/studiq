import { AccountType, type RequestContext } from '@studiq/authz';
import { check } from '@studiq/server/lib/authz';
import { failure } from '@studiq/server/lib/service-result';
import { assertTopicsLinkable } from '@studiq/server/lib/topic-access';
import {
  batchCopyQuestions,
  batchDeleteQuestions,
  batchQuestionTopics,
} from '@studiq/server/lib/question-batch';
import { QuestionBatchCopySchema } from '@studiq/server/models/question-batch.model';
import { addTopicLinks } from '@studiq/server/lib/topic-links';
import { limitsResolver } from '@studiq/server/services/limits';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';

// #1333: bulk actions on questions. Delete and topics reach only the caller's own items; a copy
// needs the answer key, so it skips the items whose key the caller may not read.

vi.mock('@studiq/server/lib/authz', () => ({
  accessibleFilter: vi.fn().mockResolvedValue({}),
  check: vi.fn().mockResolvedValue(undefined),
  Permission: {
    QUESTION_READ: 'question.read' as const,
    QUESTION_BANK_UPDATE: 'question_bank.update' as const,
    TOPIC_READ: 'topic.read' as const,
  },
}));
vi.mock('@studiq/server/lib/query-list', () => ({
  applyAccessFilter: (query: unknown) => query,
}));

const keys = vi.hoisted(() => ({ readable: new Set<string>() }));
vi.mock('@studiq/server/lib/question-keys', () => ({
  canReadQuestionKey: (_ctx: unknown, question: { id: string }) => keys.readable.has(question.id),
  readQuestionKeys: vi.fn((ids: readonly string[]) =>
    Promise.resolve(
      new Map(
        ids.map((id) => [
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
  permissionScopes: {},
};

const ids = ['own-1', 'own-2', 'foreign'];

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
  seal.ids = new Set();
});

describe('batchDeleteQuestions (#1333)', () => {
  it('soft-deletes the items the caller authors and skips the others', async () => {
    const questions = table([{ id: 'own-1' }, { id: 'own-2' }]);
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

describe('batchQuestionTopics (#1333)', () => {
  it('adds the topics to the authored items only', async () => {
    const questions = table([{ id: 'own-1' }]);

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

  it('refuses the whole call, writing no link, when a topic cannot be linked', async () => {
    vi.mocked(assertTopicsLinkable).mockResolvedValueOnce(failure('NOT_FOUND'));

    const result = await batchQuestionTopics(
      asSupabaseClient({ from: () => table([{ id: 'own-1' }]) }),
      { ids, operation: 'add', topicIds: ['t-hidden'] },
      ctx,
    );

    expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
    expect(addTopicLinks).not.toHaveBeenCalled();
  });

  it('removes the topics from the authored items only', async () => {
    const links = table(null);
    const client = asSupabaseClient({
      from: (name: string) => (name === 'questions' ? table([{ id: 'own-1' }]) : links),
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
    // The first read of `questions` is the source rows, the second the readable ids.
    const from = vi
      .fn()
      .mockImplementation((name: string) =>
        name === 'question_banks' ? table(bank) : from.mock.calls.length === 2 ? questions : reads,
      );
    return { client: asSupabaseClient({ from, rpc }), rpc };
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

  it('names each copy against the item it was made from, in the order of the request', async () => {
    keys.readable = new Set(['a', 'b']);
    // The database answers a then b, the request names b then a.
    const { client } = copyClient([source('a'), source('b')], {
      created: ['new-a', 'new-b'],
    });

    const result = await batchCopyQuestions(
      client,
      { ids: ['b', 'a'], targetBankId: bank.id },
      ctx,
      0,
    );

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

  it('checks the question limit once for the number of copies', async () => {
    keys.readable = new Set(['a', 'b']);
    const { client } = copyClient([source('a'), source('b'), source('no-key')]);

    await batchCopyQuestions(client, input, ctx, 7);

    expect(limitsResolver.checkLimit).toHaveBeenCalledOnce();
    expect(limitsResolver.checkLimit).toHaveBeenCalledWith(ctx, 'max_questions', 7, 2);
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
