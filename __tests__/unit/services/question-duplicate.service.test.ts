import { AccountType, type RequestContext } from '@studiq/authz';
import { accessibleFilter, check } from '@studiq/server/lib/authz';
import { readQuestionKeys } from '@studiq/server/lib/question-keys';
import { AppError } from '@studiq/server/lib/errors';
import { readableTopicIds } from '@studiq/server/lib/topic-access';
import { success } from '@studiq/server/lib/service-result';
import { limitsResolver } from '@studiq/server/services/limits';
import { QuestionService } from '@studiq/server/services/question.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

// #1357: a copy of one item in the same bank. The copy carries the answer key, so it is judged
// like a read of the key; one function writes the question, its options and its topic links.

vi.mock('@studiq/server/lib/authz', () => ({
  accessibleFilter: vi.fn().mockResolvedValue({}),
  check: vi.fn().mockResolvedValue(undefined),
  Permission: {
    QUESTION_READ: 'question.read' as const,
    QUESTION_BANK_UPDATE: 'question_bank.update' as const,
    TOPIC_READ: 'topic.read' as const,
  },
}));

interface Key {
  explanation: string | null;
  modelAnswer: string | null;
  correctOptionIds: string[];
}
const keyAccess = vi.hoisted(() => {
  const state: { key: Key; missing: boolean } = {
    key: {
      explanation: 'Because two and two make four.',
      modelAnswer: null,
      correctOptionIds: ['a-2'],
    },
    missing: false,
  };
  return { canReadQuestionKey: vi.fn(() => true), state };
});
vi.mock('@studiq/server/lib/question-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-keys')>()),
  canReadQuestionKey: keyAccess.canReadQuestionKey,
  readQuestionKeys: vi.fn((ids: readonly string[]) =>
    Promise.resolve(
      keyAccess.state.missing
        ? new Map()
        : new Map(ids.map((id) => [id, { ...keyAccess.state.key }])),
    ),
  ),
}));

const sealState = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock('@studiq/server/lib/question-seal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-seal')>()),
  sealFor: vi.fn(() =>
    Promise.resolve({
      success: true,
      data: { ids: sealState.ids, bankId: new Map(), closesAt: new Map() },
    }),
  ),
}));

vi.mock('@studiq/server/services/limits', () => ({
  limitsResolver: { checkLimit: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('@studiq/server/lib/topic-access', () => ({
  assertTopicsLinkable: vi.fn().mockResolvedValue(null),
  readableTopicIds: vi.fn(),
}));

type QueryResult = { data: unknown; error: unknown; count?: number };
type QueryChain = Record<string, Mock> & { then: Promise<QueryResult>['then'] };

/** A PostgREST chain that answers `result` however it is walked. */
function chain(data: unknown, options: { count?: number; error?: unknown } = {}): QueryChain {
  const resolved: QueryResult = { data, error: options.error ?? null, count: options.count };
  const promise = Promise.resolve(resolved);
  const terminal = vi.fn().mockResolvedValue(resolved);
  const c: QueryChain = {
    select: vi.fn(() => c),
    eq: vi.fn(() => c),
    is: vi.fn(() => c),
    neq: vi.fn(() => c),
    maybeSingle: terminal,
    single: terminal,
    then: promise.then.bind(promise),
  };
  return c;
}

const ctx: RequestContext = {
  userId: 'author',
  accountType: AccountType.EDUCATOR,
  traceId: 't',
  url: '',
  method: 'POST',
  activeOrgId: 'org-1',
  orgRoleId: 'role-1',
  groupIds: [],
  permissionScopes: {},
};

const option = (id: string, content: string, order: number) => ({
  id,
  content,
  order_index: order,
  match_group: null,
  match_side: null,
});

const SOURCE = {
  id: 'q-1',
  type: 'mcq',
  content: 'What is 2 + 2?',
  visibility: 'group',
  bank_id: 'bank-1',
  created_by: 'author',
  organization_id: 'org-1',
  question_answers: [option('a-1', '3', 0), option('a-2', '4', 1), option('a-3', '5', 2)],
  question_topic_assignments: [{ topic_id: 't-1' }, { topic_id: 't-2' }],
};

interface Payload {
  p_question: Record<string, unknown>;
  p_options: Array<Record<string, unknown>>;
  p_topic_ids: string[];
}

function isPayload(value: unknown): value is Payload {
  return (
    typeof value === 'object' &&
    value !== null &&
    'p_question' in value &&
    'p_options' in value &&
    'p_topic_ids' in value
  );
}

describe('QuestionService.duplicate (#1357)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let questions: QueryChain;
  let banks: QueryChain;
  let scoped: QueryChain;
  const service = new QuestionService(() => Promise.resolve(mock));

  /** Routes `from`: the source row first, then the count that the limit check reads. */
  function route(source: unknown = SOURCE, owned = 4) {
    questions = chain(source, { count: owned });
    const count = chain(null, { count: owned });
    scoped = chain({ id: 'q-1' });
    let reads = 0;
    banks = chain({ id: 'bank-1', created_by: 'author', organization_id: 'org-1' });
    mock.from.mockImplementation((table: string) => {
      if (table === 'question_banks') return banks;
      reads += 1;
      if (reads === 1) return questions;
      return reads === 2 ? scoped : count;
    });
  }

  function rpcPayload() {
    const call = mock.rpc.mock.calls[0];
    if (!call) throw new Error('the function was not called');
    const args: unknown = call[1];
    if (!isPayload(args)) throw new Error('the function got an unexpected payload');
    return args;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    keyAccess.canReadQuestionKey.mockReset();
    keyAccess.canReadQuestionKey.mockReturnValue(true);
    keyAccess.state.key = {
      explanation: 'Because two and two make four.',
      modelAnswer: null,
      correctOptionIds: ['a-2'],
    };
    keyAccess.state.missing = false;
    sealState.ids = new Set();
    vi.mocked(check).mockResolvedValue(undefined);
    vi.mocked(limitsResolver.checkLimit).mockResolvedValue(undefined);
    vi.mocked(readableTopicIds).mockResolvedValue(success(new Set(['t-1', 't-2'])));
    mock.rpc.mockResolvedValue({ data: 'q-copy', error: null });
    vi.spyOn(service, 'getById').mockResolvedValue(success({ id: 'q-copy' }));
    route();
  });

  it('writes the copy with one function call, with the key and the correct flags', async () => {
    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: true, data: { id: 'q-copy' } });
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(mock.rpc.mock.calls[0]?.[0]).toBe('create_question_with_options');
    expect(rpcPayload()).toStrictEqual({
      p_question: {
        type: 'mcq',
        content: '(copy) What is 2 + 2?',
        explanation: 'Because two and two make four.',
        model_answer: null,
        organization_id: 'org-1',
        visibility: 'group',
        bank_id: 'bank-1',
      },
      p_options: [
        { content: '3', is_correct: false, order_index: 0, match_group: null, match_side: null },
        { content: '4', is_correct: true, order_index: 1, match_group: null, match_side: null },
        { content: '5', is_correct: false, order_index: 2, match_group: null, match_side: null },
      ],
      p_topic_ids: ['t-1', 't-2'],
    });
  });

  it('answers the copy as `getById` reads it, for the id the function returned', async () => {
    await service.duplicate('q-1', {}, ctx);

    expect(service.getById).toHaveBeenCalledWith('q-copy', ctx);
  });

  it('copies the model answer of an open item and no options', async () => {
    keyAccess.state.key = {
      explanation: null,
      modelAnswer: 'It evaporates.',
      correctOptionIds: [],
    };
    route({ ...SOURCE, type: 'open', question_answers: [], question_topic_assignments: [] });

    await service.duplicate('q-1', {}, ctx);

    expect(rpcPayload().p_question).toMatchObject({
      type: 'open',
      explanation: null,
      model_answer: 'It evaporates.',
    });
    expect(rpcPayload().p_options).toEqual([]);
    expect(rpcPayload().p_topic_ids).toEqual([]);
  });

  it('keeps the match columns of an option', async () => {
    const group = '00000000-0000-4000-8000-0000000000aa';
    route({
      ...SOURCE,
      question_answers: [{ ...option('a-1', 'left', 0), match_group: group, match_side: 'left' }],
    });

    await service.duplicate('q-1', {}, ctx);

    expect(rpcPayload().p_options).toEqual([
      {
        content: 'left',
        is_correct: false,
        order_index: 0,
        match_group: group,
        match_side: 'left',
      },
    ]);
  });

  it('uses the label of the request, and the default one when there is none', async () => {
    await service.duplicate('q-1', { label: '(kopia)' }, ctx);
    expect(rpcPayload().p_question.content).toBe('(kopia) What is 2 + 2?');

    mock.rpc.mockClear();
    route();
    await service.duplicate('q-1', {}, ctx);
    expect(rpcPayload().p_question.content).toBe('(copy) What is 2 + 2?');
  });

  it('cuts the end of a long text so that the copy is never over 255 characters', async () => {
    route({ ...SOURCE, content: 'q'.repeat(255) });

    await service.duplicate('q-1', {}, ctx);

    const content = String(rpcPayload().p_question.content);
    expect(content).toHaveLength(255);
    expect(content.startsWith('(copy) q')).toBe(true);
  });

  it('copies only the topics the caller can read', async () => {
    vi.mocked(readableTopicIds).mockResolvedValue(success(new Set(['t-2'])));

    await service.duplicate('q-1', {}, ctx);

    expect(readableTopicIds).toHaveBeenCalledWith(mock, ['t-1', 't-2'], ctx);
    expect(rpcPayload().p_topic_ids).toEqual(['t-2']);
  });

  it('reads a deleted item as missing, through the caller own client', async () => {
    await service.duplicate('q-1', {}, ctx);

    expect(questions.neq).toHaveBeenCalledWith('status', 'deleted');
    expect(questions.eq).toHaveBeenCalledWith('id', 'q-1');
  });

  it.each([
    ['a missing item', null],
    ['an item of another organisation', { ...SOURCE, organization_id: 'org-other' }],
  ])('answers NOT_FOUND for %s, and never reads the key', async (_name, source) => {
    route(source);

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
    expect(readQuestionKeys).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('checks the source against the read scope of the caller', async () => {
    vi.mocked(accessibleFilter).mockResolvedValueOnce({ organization_id: 'org-1' });

    await service.duplicate('q-1', {}, ctx);

    expect(scoped.eq).toHaveBeenCalledWith('organization_id', 'org-1');
  });

  it('answers NOT_FOUND to a caller who can read no question, and writes nothing', async () => {
    vi.mocked(accessibleFilter).mockResolvedValueOnce({ _impossible: true });

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('answers NOT_FOUND for a source outside the read scope, and writes nothing', async () => {
    route();
    scoped.maybeSingle?.mockResolvedValue({ data: null, error: null });

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('copies a personal item of its author while no organisation is active', async () => {
    route({ ...SOURCE, organization_id: null });

    const result = await service.duplicate('q-1', {}, { ...ctx, activeOrgId: null });

    expect(result.success).toBe(true);
    expect(rpcPayload().p_question.organization_id).toBeNull();
  });

  it('answers NOT_FOUND for an item that an open assessment holds, without a query', async () => {
    sealState.ids = new Set(['q-1']);

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('answers FORBIDDEN to a reader without the key, and reads and writes nothing', async () => {
    keyAccess.canReadQuestionKey.mockReturnValue(false);

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error: 'FORBIDDEN' });
    expect(keyAccess.canReadQuestionKey).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ id: 'q-1', created_by: 'author', organization_id: 'org-1' }),
    );
    expect(readQuestionKeys).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('needs the right to update the bank of the item', async () => {
    await service.duplicate('q-1', {}, ctx);

    expect(banks.eq).toHaveBeenCalledWith('id', 'bank-1');
    expect(check).toHaveBeenCalledWith(ctx, 'question_bank.update', {
      id: 'bank-1',
      created_by: 'author',
      organization_id: 'org-1',
    });
  });

  it('writes nothing when the right to update the bank is refused', async () => {
    vi.mocked(check).mockRejectedValue(new AppError('FORBIDDEN'));

    await expect(service.duplicate('q-1', {}, ctx)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(readQuestionKeys).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('answers NOT_FOUND when the bank cannot be read', async () => {
    banks = chain(null);

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('checks the plan limit against the questions the caller owns, and writes nothing over it', async () => {
    vi.mocked(limitsResolver.checkLimit).mockRejectedValue(new AppError('USAGE_LIMIT_EXCEEDED'));

    await expect(service.duplicate('q-1', {}, ctx)).rejects.toMatchObject({
      code: 'USAGE_LIMIT_EXCEEDED',
    });

    expect(limitsResolver.checkLimit).toHaveBeenCalledWith(ctx, 'max_questions', 4);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('answers NOT_FOUND when the key cannot be read, and writes nothing', async () => {
    keyAccess.state.missing = true;

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['42501', 'FORBIDDEN'],
    ['XX000', 'INTERNAL_SERVER'],
  ])('maps the database error %s to %s, and does not read a copy', async (code, error) => {
    mock.rpc.mockResolvedValue({ data: null, error: { code, message: 'refused' } });

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error });
    expect(service.getById).not.toHaveBeenCalled();
  });

  it('passes the topic read failure on, and writes nothing', async () => {
    vi.mocked(readableTopicIds).mockResolvedValue({ success: false, error: 'INTERNAL_SERVER' });

    const result = await service.duplicate('q-1', {}, ctx);

    expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});
