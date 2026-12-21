import { AccountType, type RequestContext } from '@studiq/authz';
import { accessibleFilter, Permission } from '@studiq/server/lib/authz';
import { QuestionService } from '@studiq/server/services/question.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { linkTable } from '#test/helpers/topic-link-table';
import { firstCall } from '#test/mocks/recorded';
import { readQuestionKeys } from '@studiq/server/lib/question-keys';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';

vi.mock('@studiq/server/lib/authz', () => ({
  accessibleFilter: vi.fn().mockResolvedValue({}),
  Permission: {
    QUESTION_READ: 'question.read' as const,
    QUESTION_UPDATE: 'question.update' as const,
    TOPIC_READ: 'topic.read' as const,
  },
}));

/**
 * The key seam (#1170/#1180): whether a row may carry the key is decided here, and the key itself is
 * read with the service role. Unit tests switch the decision per test, seed the stored key per id
 * and never touch a database.
 */
const keyAccess = vi.hoisted(() => ({
  canReadQuestionKey: vi.fn(() => false),
  byId: new Map<
    string,
    {
      explanation: string | null;
      modelAnswer: string | null;
      correctOptionIds: string[];
      acceptedAnswers?: string[];
    }
  >(),
}));

/** The exposure write (#1175): the reveal's only side effect, asserted per test. */
const exposure = vi.hoisted(() => ({
  recordExposure: vi.fn().mockResolvedValue({ success: true, data: 1 }),
}));
vi.mock('@studiq/server/lib/exposure-ledger', () => ({
  recordExposure: exposure.recordExposure,
}));
vi.mock('@studiq/server/lib/question-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-keys')>()),
  canReadQuestionKey: keyAccess.canReadQuestionKey,
  readQuestionKeys: vi.fn((ids: readonly string[]) => {
    const keys = new Map<
      string,
      {
        explanation: string | null;
        modelAnswer: string | null;
        correctOptionIds: string[];
        acceptedAnswers?: string[];
      }
    >();
    for (const id of ids) {
      keys.set(
        id,
        keyAccess.byId.get(id) ?? {
          explanation: `explanation-${id}`,
          modelAnswer: `model-answer-${id}`,
          correctOptionIds: ['ans-2'],
        },
      );
    }
    return Promise.resolve(keys);
  }),
}));

vi.mock('@studiq/server/services/limits', () => ({
  limitsResolver: { checkLimit: vi.fn().mockResolvedValue(undefined) },
}));

/**
 * The seal is derived from the database (integration-covered); these tests state the set the
 * reader path must subtract, and assert the query carries the exclusion.
 */
const sealState = vi.hoisted(() => ({
  seal: { ids: new Set<string>(), bankId: new Map<string, string | null>(), closesAt: new Map() },
  failure: null as null | { success: false; error: 'INTERNAL_SERVER' },
}));
vi.mock('@studiq/server/lib/question-seal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-seal')>()),
  sealFor: vi.fn(() =>
    Promise.resolve(sealState.failure ?? { success: true, data: sealState.seal }),
  ),
}));

type QueryResult = { data: unknown; error: unknown; count?: number };
type QueryChain = {
  select: Mock<(columns: string) => QueryChain>;
  eq: Mock<(...args: unknown[]) => QueryChain>;
  is: Mock<(...args: unknown[]) => QueryChain>;
  neq: Mock<(...args: unknown[]) => QueryChain>;
  not: Mock<(...args: unknown[]) => QueryChain>;
  range: Mock<(...args: unknown[]) => QueryChain>;
  in: Mock<(...args: unknown[]) => QueryChain>;
  or: Mock<(...args: unknown[]) => QueryChain>;
  order: Mock<(...args: unknown[]) => QueryChain>;
  filter: Mock<(...args: unknown[]) => QueryChain>;
  limit: Mock<(...args: unknown[]) => QueryChain>;
  single: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  maybeSingle: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  insert: Mock<(...args: unknown[]) => QueryChain>;
  update: Mock<(...args: unknown[]) => QueryChain>;
  delete: Mock<(...args: unknown[]) => QueryChain>;
  upsert: Mock<(...args: unknown[]) => QueryChain>;
  then: Promise<QueryResult>['then'];
};

function chain(result: unknown, count?: number) {
  const resolved: QueryResult =
    count !== undefined ? { data: result, count, error: null } : { data: result, error: null };
  const promise = Promise.resolve(resolved);
  const terminal = vi.fn().mockResolvedValue(resolved);
  const c: QueryChain = {
    select: vi.fn(() => c),
    eq: vi.fn(() => c),
    is: vi.fn(() => c),
    neq: vi.fn(() => c),
    not: vi.fn(() => c),
    range: vi.fn(() => c),
    in: vi.fn(() => c),
    or: vi.fn(() => c),
    order: vi.fn(() => c),
    filter: vi.fn(() => c),
    limit: vi.fn(() => c),
    single: terminal,
    maybeSingle: terminal,
    insert: vi.fn(() => c),
    update: vi.fn(() => c),
    delete: vi.fn(() => c),
    upsert: vi.fn(() => c),
    then: promise.then.bind(promise),
  };
  return c;
}

describe('QuestionService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  const ctx: RequestContext = {
    userId: 'test-user-id',
    accountType: AccountType.STUDENT,
    traceId: 't',
    url: '',
    method: 'GET',
    activeOrgId: null,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };
  const service = new QuestionService(() => Promise.resolve(mock));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(accessibleFilter).mockResolvedValue({});
    mock = mockSupabaseClient();
    keyAccess.canReadQuestionKey.mockReset();
    keyAccess.canReadQuestionKey.mockReturnValue(false);
    keyAccess.byId.clear();
    sealState.seal.ids = new Set();
    sealState.seal.bankId = new Map();
    sealState.seal.closesAt = new Map();
    sealState.failure = null;
  });

  describe('sealed items', () => {
    it('excludes the held items from the page and from its total', async () => {
      sealState.seal.ids = new Set(['q-sealed']);
      sealState.seal.bankId = new Map([['q-sealed', 'bank-1']]);
      const pageChain = chain([]);
      mock.from.mockReturnValueOnce(pageChain);

      await service.list(ctx, { bankId: 'bank-1', page: 1, limit: 25 });

      expect(pageChain.not).toHaveBeenCalledWith('id', 'in', '(q-sealed)');
    });

    it('answers a held item exactly like a missing one', async () => {
      sealState.seal.ids = new Set(['q-sealed']);

      const result = await service.getById('q-sealed', ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      // The refusal is decided before any row is read.
      expect(mock.from).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('inserts question and answers and returns it', async () => {
      const mockQuestion = { id: 'q-1', type: 'mcq', content: 'Q1' };

      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValueOnce(chain(mockQuestion));
      mock.from.mockReturnValueOnce(chain(null));
      mock.from.mockReturnValueOnce(chain(mockQuestion));

      const result = await service.create(
        {
          type: 'mcq',
          content: 'Q1',
          answers: [{ content: 'A1', isCorrect: true, orderIndex: 0 }],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(mock.from).toHaveBeenCalledWith('questions');
    });

    it('inserts a spelling answer on the protected column with empty content and is_correct', async () => {
      const mockQuestion = { id: 'q-spell', type: 'spelling', content: 'dom' };
      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValueOnce(chain(mockQuestion));
      const options = chain(null);
      mock.from.mockReturnValueOnce(options);
      mock.from.mockReturnValueOnce(chain(mockQuestion));

      const result = await service.create(
        {
          bankId: '00000000-0000-4000-8020-000000000001',
          type: 'spelling',
          content: 'dom',
          answers: [
            { content: 'house', isCorrect: true, orderIndex: 0 },
            { content: 'home', isCorrect: true, orderIndex: 1 },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(options.insert).toHaveBeenCalledWith([
        {
          question_id: 'q-spell',
          content: '',
          is_correct: true,
          order_index: 0,
          spelling_answer: 'house',
        },
        {
          question_id: 'q-spell',
          content: '',
          is_correct: true,
          order_index: 1,
          spelling_answer: 'home',
        },
      ]);
    });

    it('never asks PostgREST for `*` on questions (#1173)', async () => {
      // `select()` after an insert is `*`, and `*` needs SELECT on the revoked `model_answer`:
      // the write would answer 403 instead of creating the item.
      const countChain = chain([], 0);
      const insertChain = chain({ id: 'q-1' });
      mock.from.mockReturnValueOnce(countChain);
      mock.from.mockReturnValueOnce(insertChain);
      mock.from.mockReturnValueOnce(chain(null));

      await service.create({ type: 'open', content: 'Q1', answers: [] }, ctx);

      expect(countChain.select).toHaveBeenCalledWith(
        'id',
        expect.objectContaining({ count: 'exact' }),
      );
      expect(insertChain.select).toHaveBeenCalledWith('id');
    });

    it('counts only the caller content in the active org (#233)', async () => {
      const mockQuestion = { id: 'q-1', type: 'open', content: 'Q1' };
      const countChain = chain([], 0);
      mock.from.mockReturnValueOnce(countChain);
      mock.from.mockReturnValue(chain(mockQuestion));

      await service.create(
        { type: 'open', content: 'Q1', answers: [] },
        { ...ctx, activeOrgId: 'org-1' },
      );

      expect(countChain.eq).toHaveBeenCalledWith('created_by', ctx.userId);
      expect(countChain.eq).toHaveBeenCalledWith('organization_id', 'org-1');
    });

    it("counts only the caller's personal rows outside an org context (#1710)", async () => {
      const mockQuestion = { id: 'q-1', type: 'open', content: 'Q1' };
      const countChain = chain([], 0);
      mock.from.mockReturnValueOnce(countChain);
      mock.from.mockReturnValue(chain(mockQuestion));

      await service.create({ type: 'open', content: 'Q1', answers: [] }, ctx);

      expect(countChain.eq).toHaveBeenCalledWith('created_by', ctx.userId);
      expect(countChain.eq).not.toHaveBeenCalledWith('organization_id', expect.anything());
      // The personal scope is the NULL branch, not an omitted filter (#1710).
      expect(countChain.is).toHaveBeenCalledWith('organization_id', null);
    });

    it('creates an open question without inserting any options', async () => {
      const mockQuestion = { id: 'q-open', type: 'open', content: 'Explain' };

      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValueOnce(chain(mockQuestion));
      // getById
      mock.from.mockReturnValueOnce(chain(mockQuestion));

      const result = await service.create(
        {
          bankId: '00000000-0000-4000-8020-000000000001',
          type: 'open',
          content: 'Explain',
          answers: [],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(mock.from).not.toHaveBeenCalledWith('question_options');
    });

    it('inserts topic assignments and returns the question with topics', async () => {
      const mockQuestion = { id: 'q-topic', type: 'mcq', content: 'Q1' };

      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValueOnce(chain([{ id: 't-1' }])); // readable topics
      mock.from.mockReturnValueOnce(chain(mockQuestion));
      mock.from.mockReturnValueOnce(chain(null));
      mock.from.mockReturnValueOnce(chain(null));
      mock.from.mockReturnValueOnce(
        chain({
          ...mockQuestion,
          question_answers: [],
          question_topic_assignments: [
            { topic_id: 't-1', topics: { id: 't-1', name: 'Kinematyka' } },
          ],
        }),
      );

      const result = await service.create(
        {
          bankId: '00000000-0000-4000-8020-000000000001',
          type: 'mcq',
          content: 'Q1',
          topicIds: ['t-1'],
          answers: [{ content: 'A1', isCorrect: true, orderIndex: 0 }],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        ...mockQuestion,
        question_answers: [],
        topics: [{ id: 't-1', name: 'Kinematyka' }],
      });
      expect(mock.from).toHaveBeenCalledWith('question_topic_assignments');
    });

    it('refuses an unreadable topic and writes no question (#1541)', async () => {
      const writes = chain({ id: 'q-new' });
      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValueOnce(chain([{ id: 't-1' }]));
      mock.from.mockReturnValue(writes);

      const result = await service.create(
        {
          bankId: '00000000-0000-4000-8020-000000000001',
          type: 'mcq',
          content: 'Q1',
          topicIds: ['t-1', 't-x'],
          answers: [{ content: 'A1', isCorrect: true, orderIndex: 0 }],
        },
        ctx,
      );

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(writes.insert).not.toHaveBeenCalled();
    });

    it('returns INTERNAL_SERVER when insert fails', async () => {
      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValue({
        insert: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } }),
          }),
        }),
      });

      const result = await service.create(
        {
          type: 'mcq',
          content: 'Q1',
          answers: [{ content: 'A1', isCorrect: true, orderIndex: 0 }],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('listBankQuestions', () => {
    it('scopes by the bank only, never by the caller or their active organisation', async () => {
      const questions = [{ id: 'q-1', content: 'Q1', question_answers: [] }];
      const query = chain(questions, 7);
      mock.from.mockReturnValue(query);

      const result = await service.listBankQuestions('bank-1');

      expect(result.success).toBe(true);
      // `total` comes from the query's own count, so a clamped result is still detectable.
      expect(result.data).toEqual({
        questions: [
          {
            id: 'q-1',
            content: 'Q1',
            question_answers: [],
            explanation: 'explanation-q-1',
            model_answer: 'model-answer-q-1',
            topics: [],
          },
        ],
        total: 7,
      });
      // The caller already checked `question_bank.read`; adding `question.read` here is what
      // made an authorised export return a partial file (#669 review).
      expect(query.eq).toHaveBeenCalledWith('bank_id', 'bank-1');
      expect(query.eq).toHaveBeenCalledTimes(1);
      expect(query.or).not.toHaveBeenCalled();
    });

    it('reports a database error instead of an empty bank', async () => {
      const query = chain(null);
      const failure = Promise.resolve<QueryResult>({
        data: null,
        error: { code: 'XX000', message: 'boom' },
      });
      query.then = failure.then.bind(failure);
      mock.from.mockReturnValue(query);

      const result = await service.listBankQuestions('bank-1');

      expect(result.success).toBe(false);
    });
  });

  describe('list', () => {
    it('returns all questions when no filter', async () => {
      const questions = [{ id: 'q-1', content: 'Q1' }];
      mock.from.mockReturnValue(chain(questions));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual([{ id: 'q-1', content: 'Q1', topics: [] }]);
    });

    it('filters by bankId when provided', async () => {
      const questions = [{ id: 'q-1', content: 'Q1' }];

      const listChain = chain(questions);
      mock.from.mockReturnValue(listChain);

      const result = await service.list(ctx, { bankId: 'bank-1' });

      expect(result.success).toBe(true);
      expect(result.data).toEqual([{ id: 'q-1', content: 'Q1', topics: [] }]);
      expect(listChain.eq).toHaveBeenCalledWith('bank_id', 'bank-1');
    });

    it('flattens topic assignments into topics and drops unreadable ones', async () => {
      const questions = [
        {
          id: 'q-1',
          content: 'Q1',
          question_topic_assignments: [
            { topic_id: 't-1', topics: { id: 't-1', name: 'Kinematyka' } },
            { topic_id: 't-hidden', topics: null },
          ],
        },
      ];
      mock.from.mockReturnValue(chain(questions));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual([
        { id: 'q-1', content: 'Q1', topics: [{ id: 't-1', name: 'Kinematyka' }] },
      ]);
    });

    it('selects the topic names embed for the question list', async () => {
      const listChain = chain([]);
      mock.from.mockReturnValue(listChain);

      await service.list(ctx);

      expect(listChain.select).toHaveBeenCalledWith(
        'id, type, content, visibility, status, version, created_by, organization_id, bank_id, created_at, updated_at, question_answers:question_options(id, content, order_index, match_group, match_side), question_topic_assignments(topic_id, topics(id, name))',
      );
    });

    it('inner-joins topic assignments when filtering by topicIds', async () => {
      const c = chain([{ id: 'q-1', content: 'Q1' }]);
      mock.from.mockReturnValue(c);

      const result = await service.list(ctx, { topicIds: ['topic-1', 'topic-2'] });

      expect(result.success).toBe(true);
      expect(c.select).toHaveBeenCalledWith(
        expect.stringContaining('question_topic_assignments!inner(topic_id, topics(id, name))'),
      );
      expect(c.filter).toHaveBeenCalledWith(
        'question_topic_assignments.topic_id',
        'in',
        '(topic-1,topic-2)',
      );
    });

    it('keeps a plain topic embed when no topicIds are given', async () => {
      const c = chain([]);
      mock.from.mockReturnValue(c);

      await service.list(ctx, { type: 'mcq' });

      const selectArg = firstCall(c.select)[0];
      expect(selectArg).toContain('question_topic_assignments(topic_id, topics(id, name))');
      expect(selectArg).not.toContain('!inner');
      expect(c.filter).not.toHaveBeenCalledWith(
        'question_topic_assignments.topic_id',
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe('getById', () => {
    it('returns question when found', async () => {
      const question = { id: 'q-1', content: 'Q1' };
      mock.from.mockReturnValue(chain(question));

      const result = await service.getById('q-1', ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ id: 'q-1', content: 'Q1', topics: [] });
    });

    it('returns the question with its topics', async () => {
      const question = {
        id: 'q-1',
        content: 'Q1',
        question_topic_assignments: [{ topic_id: 't-1', topics: { id: 't-1', name: 'Dynamika' } }],
      };
      mock.from.mockReturnValue(chain(question));

      const result = await service.getById('q-1', ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        id: 'q-1',
        content: 'Q1',
        topics: [{ id: 't-1', name: 'Dynamika' }],
      });
    });

    it('returns NOT_FOUND when question does not exist', async () => {
      mock.from.mockReturnValue(chain(null));

      const result = await service.getById('nonexistent', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('update', () => {
    // The authoring rules judge the merged item, so every update first reads the stored one. The
    // stored explanation and model answer are not selectable through the caller's client (#1180,
    // #1173): they come from the key reader, so the tests seed that copy.
    const CURRENT = {
      type: 'mcq',
      question_answers: [{ id: 'ans-1', content: 'A' }],
    };
    const STORED_EXPLANATION =
      'Cztery jest poprawne, bo dodanie dwóch jedynek daje dokładnie cztery, a nie pięć — to pierwszy krok do dodawania.';

    beforeEach(() => {
      keyAccess.byId.set('q-1', {
        explanation: STORED_EXPLANATION,
        modelAnswer: 'model-answer-q-1',
        correctOptionIds: [],
      });
    });

    it('updates question and returns it', async () => {
      const updated = { id: 'q-1', content: 'Updated' };
      const stored = chain(CURRENT);
      const write = chain(updated);

      mock.from.mockReturnValueOnce(stored);
      mock.from.mockReturnValueOnce(write);
      mock.from.mockReturnValueOnce(chain(updated));

      const result = await service.update('q-1', { content: 'Updated' }, ctx);

      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      // The stored item is read without the explanation: a user-session select of it is refused at
      // the database boundary (#1180).
      expect(firstCall(stored.select)[0]).not.toContain('explanation');
      expect(write.eq).toHaveBeenCalledWith('id', 'q-1');
      expect(write.neq).toHaveBeenCalledWith('status', 'deleted');
    });

    it('moves a question to another bank without a scalar PATCH', async () => {
      const updated = { id: 'q-1', content: 'Question' };
      const move = chain(null);

      mock.from.mockReturnValueOnce(chain(CURRENT));
      mock.from.mockReturnValueOnce(move);
      mock.from.mockReturnValueOnce(chain(updated));

      const result = await service.update('q-1', { bankId: 'bank-2' }, ctx);

      expect(result.success).toBe(true);
      expect(move.update).toHaveBeenCalledWith({ bank_id: 'bank-2' });
      expect(move.update).not.toHaveBeenCalledWith({});
      expect(mock.from).toHaveBeenCalledTimes(3);
    });

    it('keeps an update inside the caller NULL-org rows without an active org (#1710)', async () => {
      const updated = { id: 'q-1', content: 'Updated' };
      const stored = chain(CURRENT);
      const write = chain(updated);

      mock.from.mockReturnValueOnce(stored);
      mock.from.mockReturnValueOnce(write);
      mock.from.mockReturnValueOnce(chain(updated));

      const result = await service.update('q-1', { content: 'Updated' }, ctx);

      expect(result.success).toBe(true);
      // `ctx.activeOrgId` is null: both the read that proves authorship and the
      // write are narrowed to the caller's own NULL-org rows.
      expect(stored.is).toHaveBeenCalledWith('organization_id', null);
      expect(write.is).toHaveBeenCalledWith('organization_id', null);
    });

    it('refuses an update that leaves a choice item without a usable explanation (R16)', async () => {
      // The stored item is legacy (no explanation) and the patch does not resend one: the merged
      // item is what R16 judges, so the update is a 422 with the field path, not a silent save.
      keyAccess.byId.set('q-1', {
        explanation: null,
        modelAnswer: null,
        correctOptionIds: [],
      });
      mock.from.mockReturnValueOnce(chain({ type: 'mcq', question_answers: [{ content: 'A' }] }));

      const result = await service.update('q-1', { content: 'Updated' }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe('UNPROCESSABLE_ENTITY');
        expect(result.details?.[0]?.path).toEqual(['explanation']);
        expect(result.details?.[0]?.message).toBe(ValidationErrorCode.EXPLANATION_REQUIRED);
      }
    });

    it('judges a renamed option against the untouched explanation (R17)', async () => {
      // The patch only renames an option; the stored explanation is what now quotes it.
      keyAccess.byId.set('q-1', {
        explanation:
          'Warszawa jest stolicą Polski od 1596 roku, więc wybór wynika z historii kraju i z przeniesienia stolicy.',
        modelAnswer: null,
        correctOptionIds: [],
      });
      mock.from.mockReturnValueOnce(
        chain({ type: 'mcq', question_answers: [{ id: 'ans-1', content: 'Kraków' }] }),
      );

      const result = await service.update(
        'q-1',
        { answers: [{ content: 'Warszawa jest stolicą Polski', isCorrect: true, orderIndex: 0 }] },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.details?.[0]?.message).toBe(ValidationErrorCode.EXPLANATION_QUOTES_OPTION);
      }
    });

    it('judges a patch that omits the model answer against the stored one (R16)', async () => {
      // `model_answer` is revoked from `authenticated`, so a caller cannot resend what it cannot
      // read: renaming an open item must not demand its answer back.
      const updated = { id: 'q-1', content: 'Updated' };

      mock.from.mockReturnValueOnce(chain({ type: 'open', question_answers: [] }));
      mock.from.mockReturnValueOnce(chain(updated));
      mock.from.mockReturnValueOnce(chain(updated));

      const result = await service.update('q-1', { content: 'Updated' }, ctx);

      expect(result.success).toBe(true);
      expect(readQuestionKeys).toHaveBeenCalledWith(['q-1']);
    });

    it('refuses an open-item update that clears the model answer (R16)', async () => {
      mock.from.mockReturnValueOnce(chain({ type: 'open', question_answers: [] }));

      const result = await service.update('q-1', { modelAnswer: '' }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.details?.[0]?.path).toEqual(['modelAnswer']);
        expect(result.details?.[0]?.message).toBe(ValidationErrorCode.MODEL_ANSWER_REQUIRED);
      }
    });

    it('refuses a new unreadable topic before any write (#1541)', async () => {
      const writes = chain({ id: 'q-1' });
      mock.from.mockReturnValueOnce(chain(CURRENT));
      mock.from.mockReturnValueOnce(chain([])); // readable topics
      mock.from.mockReturnValueOnce(chain([])); // links the question has
      mock.from.mockReturnValue(writes);

      const result = await service.update('q-1', { content: 'New', topicIds: ['t-x'] }, ctx);

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(writes.update).not.toHaveBeenCalled();
      expect(writes.delete).not.toHaveBeenCalled();
      expect(writes.insert).not.toHaveBeenCalled();
    });

    /** The stored item, the topics the caller can read, and a link table that holds `links`. */
    function routeQuestionLinks(links: string[], readable: string[] = []) {
      const store = linkTable('question_id', links);
      mock.rpc.mockImplementation(store.rpc);
      const row = { id: 'q-1', question_answers: [], question_topic_assignments: [] };
      const stored = chain(CURRENT);
      const written = chain(row);
      let questionReads = 0;
      mock.from.mockImplementation((table: string) => {
        if (table === 'question_topic_assignments') return store.table();
        if (table === 'topics') return chain(readable.map((id) => ({ id })));
        questionReads += 1;
        return questionReads === 1 ? stored : written;
      });
      return store;
    }

    it('keeps an unreadable topic that the question already has (#1541)', async () => {
      const store = routeQuestionLinks(['q-1:t-x']);

      const result = await service.update('q-1', { topicIds: ['t-x'] }, ctx);

      expect(result.success).toBe(true);
      expect(store.pairs()).toEqual(['q-1:t-x']);
    });

    it('replaces the topic links of the question', async () => {
      const store = routeQuestionLinks(['q-1:t-old', 'q-2:t-old'], ['t-1']);

      const result = await service.update('q-1', { topicIds: ['t-1'] }, ctx);

      expect(result.success).toBe(true);
      expect(store.pairs()).toEqual(['q-1:t-1', 'q-2:t-old']);
    });

    it('fails the update and keeps the topic links when the new ones cannot be written', async () => {
      const store = routeQuestionLinks(['q-1:t-old'], ['t-1']);
      store.fail('replace');

      const result = await service.update('q-1', { topicIds: ['t-1'] }, ctx);

      expect(result).toMatchObject({ success: false, error: 'INTERNAL_SERVER' });
      expect(store.pairs()).toEqual(['q-1:t-old']);
    });

    it('returns FORBIDDEN when question not owned by user', async () => {
      mock.from.mockReturnValue(chain(null));

      const result = await service.update('q-1', { content: 'Updated' }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
    });

    it('clears options when converting a question to open', async () => {
      const updated = { id: 'q-1', content: 'Updated', type: 'open' };
      mock.rpc.mockResolvedValue({ data: null, error: null });
      mock.from.mockReturnValueOnce(chain(CURRENT));
      mock.from.mockReturnValue(chain(updated));

      const result = await service.update(
        'q-1',
        { type: 'open', answers: [], modelAnswer: 'Woda paruje, skrapla się i wraca jako opad.' },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(mock.rpc).toHaveBeenCalledWith('replace_question_options', {
        p_question_id: 'q-1',
        p_options: [],
      });
    });

    it('replaces the answers with one database function call (#1647)', async () => {
      const row = chain({ id: 'q-1', content: 'Updated' });
      mock.rpc.mockResolvedValue({ data: null, error: null });
      mock.from.mockReturnValueOnce(chain(CURRENT));
      mock.from.mockReturnValue(row);

      const result = await service.update(
        'q-1',
        {
          content: 'Updated',
          answers: [
            { content: 'A1', isCorrect: true, orderIndex: 0 },
            { content: 'A2', isCorrect: false, orderIndex: 1 },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(mock.rpc.mock.calls).toEqual([
        [
          'replace_question_options',
          {
            p_question_id: 'q-1',
            p_options: [
              { content: 'A1', is_correct: true, order_index: 0 },
              { content: 'A2', is_correct: false, order_index: 1 },
            ],
          },
        ],
      ]);
      // A delete or an insert of its own would run outside the transaction of the function.
      expect(row.delete).not.toHaveBeenCalled();
      expect(row.insert).not.toHaveBeenCalled();
    });

    it('fails the update and writes nothing more when the replacement fails (#1647)', async () => {
      mock.rpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'refused' } });
      mock.from.mockReturnValueOnce(chain(CURRENT));
      mock.from.mockReturnValue(chain({ id: 'q-1' }));

      const result = await service.update(
        'q-1',
        {
          content: 'Updated',
          answers: [{ content: 'A1', isCorrect: true, orderIndex: 0 }],
          bankId: 'bank-1',
        },
        ctx,
      );

      expect(result).toMatchObject({ success: false, error: 'INTERNAL_SERVER' });
      // The stored item and the column update: no bank move and no read after the failure.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('writes a spelling update as accepted spellings on the protected column', async () => {
      keyAccess.byId.set('q-spell', {
        explanation: null,
        modelAnswer: null,
        correctOptionIds: ['ans-1'],
        acceptedAnswers: ['house'],
      });
      mock.rpc.mockResolvedValue({ data: null, error: null });
      mock.from.mockReturnValueOnce(
        chain({
          type: 'spelling',
          question_answers: [{ id: 'ans-1', content: '', order_index: 0 }],
        }),
      );
      mock.from.mockReturnValue(chain({ id: 'q-spell', type: 'spelling' }));

      const result = await service.update(
        'q-spell',
        {
          answers: [
            { content: 'house', isCorrect: true, orderIndex: 0 },
            { content: 'home', isCorrect: true, orderIndex: 1 },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(mock.rpc).toHaveBeenCalledWith('replace_question_options', {
        p_question_id: 'q-spell',
        p_options: [
          { content: '', is_correct: true, order_index: 0, spelling_answer: 'house' },
          { content: '', is_correct: true, order_index: 1, spelling_answer: 'home' },
        ],
      });
    });

    it('refuses a spelling update that marks an option incorrect without a type in the patch', async () => {
      keyAccess.byId.set('q-spell', {
        explanation: null,
        modelAnswer: null,
        correctOptionIds: ['ans-1', 'ans-2'],
        acceptedAnswers: ['house', 'home'],
      });
      mock.from.mockReturnValueOnce(
        chain({
          type: 'spelling',
          question_answers: [
            { id: 'ans-1', content: '', order_index: 0 },
            { id: 'ans-2', content: '', order_index: 1 },
          ],
        }),
      );

      const result = await service.update(
        'q-spell',
        { answers: [{ content: 'wrong', isCorrect: false, orderIndex: 0 }] },
        ctx,
      );

      expect(result).toMatchObject({ success: false, error: 'UNPROCESSABLE_ENTITY' });
      if (!result.success) expect(result.details?.[0]?.path).toEqual(['answers']);
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('refuses a spelling update that marks an option incorrect when the type is sent', async () => {
      keyAccess.byId.set('q-spell', {
        explanation: null,
        modelAnswer: null,
        correctOptionIds: ['ans-1'],
        acceptedAnswers: ['house'],
      });
      mock.from.mockReturnValueOnce(
        chain({
          type: 'spelling',
          question_answers: [{ id: 'ans-1', content: '', order_index: 0 }],
        }),
      );

      const result = await service.update(
        'q-spell',
        {
          type: 'spelling',
          answers: [{ content: 'wrong', isCorrect: false, orderIndex: 0 }],
        },
        ctx,
      );

      expect(result).toMatchObject({ success: false, error: 'UNPROCESSABLE_ENTITY' });
      if (!result.success) expect(result.details?.[0]?.path).toEqual(['answers']);
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('leaves the answers alone when the patch has none (#1647)', async () => {
      mock.rpc.mockResolvedValue({ data: null, error: null });
      mock.from.mockReturnValueOnce(chain(CURRENT));
      mock.from.mockReturnValue(chain({ id: 'q-1', content: 'Updated' }));

      const result = await service.update('q-1', { content: 'Updated' }, ctx);

      expect(result.success).toBe(true);
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('does not filter by organization_id when there is no active org (#148)', async () => {
      const updated = { id: 'q-1', content: 'Updated' };
      const updateChain = chain(updated);

      mock.from.mockReturnValueOnce(chain(CURRENT));
      mock.from.mockReturnValueOnce(updateChain);
      mock.from.mockReturnValueOnce(chain(updated));

      const result = await service.update('q-1', { content: 'Updated' }, ctx);

      expect(result.success).toBe(true);
      expect(updateChain.eq).toHaveBeenCalledWith('created_by', ctx.userId);
      // `.eq('organization_id', null)` would serialise to `eq.null` → 22P02 → 500, so the
      // tenant filter must be absent entirely (not merely "not null").
      expect(
        updateChain.eq.mock.calls.filter(([column]: unknown[]) => column === 'organization_id'),
      ).toEqual([]);
    });

    it('filters by organization_id when an org is active (#148)', async () => {
      const updated = { id: 'q-1', content: 'Updated' };
      const updateChain = chain(updated);

      mock.from.mockReturnValueOnce(chain(CURRENT));
      mock.from.mockReturnValueOnce(updateChain);
      mock.from.mockReturnValueOnce(chain(updated));

      const result = await service.update(
        'q-1',
        { content: 'Updated' },
        { ...ctx, activeOrgId: 'org-1' },
      );

      expect(result.success).toBe(true);
      expect(updateChain.eq).toHaveBeenCalledWith('organization_id', 'org-1');
    });
  });

  describe('delete', () => {
    it('soft-deletes the item: the row survives with status deleted (#1171)', async () => {
      const c = chain({ id: 'q-1' });
      mock.from.mockReturnValue(c);

      const result = await service.delete('q-1', ctx);

      expect(result.success).toBe(true);
      expect(c.update).toHaveBeenCalledWith({ status: 'deleted' });
      expect(c.delete).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN when question not owned by user', async () => {
      mock.from.mockReturnValue(chain(null));

      const result = await service.delete('q-1', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
    });

    it('stays in the caller NULL-org rows when no org is active (#1711)', async () => {
      const c = chain({ id: 'q-1' });
      mock.from.mockReturnValue(c);

      const result = await service.delete('q-1', ctx);

      expect(result.success).toBe(true);
      expect(c.is).toHaveBeenCalledWith('organization_id', null);
    });

    it('filters by the active org when one is active (#1711)', async () => {
      const c = chain({ id: 'q-1' });
      mock.from.mockReturnValue(c);

      const result = await service.delete('q-1', { ...ctx, activeOrgId: 'org-1' });

      expect(result.success).toBe(true);
      expect(c.eq).toHaveBeenCalledWith('organization_id', 'org-1');
    });
  });

  describe('answer key projection (#1170)', () => {
    const questionRow = {
      id: 'q-1',
      content: 'Q1',
      question_answers: [
        { id: 'ans-1', content: 'A', order_index: 0 },
        { id: 'ans-2', content: 'B', order_index: 1 },
      ],
    };

    it('serves a reader neither is_correct nor explanation', async () => {
      keyAccess.canReadQuestionKey.mockReturnValue(false);
      mock.from.mockReturnValue(chain(questionRow));

      const result = await service.getById('q-1', ctx);

      expect(result.success).toBe(true);
      expect(result.data).toStrictEqual({
        id: 'q-1',
        content: 'Q1',
        question_answers: [
          { id: 'ans-1', content: 'A', order_index: 0 },
          { id: 'ans-2', content: 'B', order_index: 1 },
        ],
        topics: [],
      });
      expect(readQuestionKeys).not.toHaveBeenCalled();
    });

    it('hides accepted spellings from a reader who cannot read the key', async () => {
      keyAccess.canReadQuestionKey.mockReturnValue(false);
      mock.from.mockReturnValue(
        chain({
          id: 'q-spell',
          type: 'spelling',
          content: 'dom',
          question_answers: [{ id: 'ans-1', content: 'house', order_index: 0 }],
        }),
      );

      const result = await service.getById('q-spell', ctx);

      expect(result.success).toBe(true);
      expect(result.data).toStrictEqual({
        id: 'q-spell',
        type: 'spelling',
        content: 'dom',
        question_answers: [],
        topics: [],
      });
    });

    it('restores accepted spellings from the key reader for a key reader', async () => {
      keyAccess.canReadQuestionKey.mockReturnValue(true);
      keyAccess.byId.set('q-spell', {
        explanation: null,
        modelAnswer: null,
        correctOptionIds: ['ans-1', 'ans-2'],
        acceptedAnswers: ['house', 'home'],
      });
      mock.from.mockReturnValue(
        chain({
          id: 'q-spell',
          type: 'spelling',
          content: 'dom',
          question_answers: [
            { id: 'ans-1', content: '', order_index: 0 },
            { id: 'ans-2', content: '', order_index: 1 },
          ],
        }),
      );

      const result = await service.getById('q-spell', ctx);

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({
        id: 'q-spell',
        type: 'spelling',
        question_answers: [
          { id: 'ans-1', content: 'house', order_index: 0, is_correct: true },
          { id: 'ans-2', content: 'home', order_index: 1, is_correct: true },
        ],
      });
    });

    it('adds the key and the explanation for a staff caller, from that question id', async () => {
      keyAccess.canReadQuestionKey.mockReturnValue(true);
      mock.from.mockReturnValue(chain(questionRow));

      const result = await service.getById('q-1', ctx);

      expect(result.success).toBe(true);
      expect(result.data).toStrictEqual({
        id: 'q-1',
        content: 'Q1',
        explanation: 'explanation-q-1',
        model_answer: 'model-answer-q-1',
        question_answers: [
          { id: 'ans-1', content: 'A', order_index: 0, is_correct: false },
          { id: 'ans-2', content: 'B', order_index: 1, is_correct: true },
        ],
        topics: [],
      });
      // The ids come from the row the caller was authorized to read, never from the request.
      expect(readQuestionKeys).toHaveBeenCalledWith(['q-1']);
    });
  });

  describe('studyReveal (#1175)', () => {
    const item = {
      id: 'q-1',
      type: 'mcq',
      status: 'open',
      created_by: ctx.userId,
      organization_id: null,
    };

    it('returns the explanation and no correct option ids by default', async () => {
      keyAccess.byId.set('q-1', {
        explanation: 'Because A',
        modelAnswer: null,
        correctOptionIds: ['ans-1'],
      });
      mock.from.mockReturnValueOnce(chain(item));

      const result = await service.studyReveal('q-1', {}, ctx);

      expect(result).toEqual({
        success: true,
        data: {
          type: 'mcq',
          explanation: 'Because A',
          modelAnswer: null,
          correctOptionIds: [],
          acceptedAnswers: [],
        },
      });
    });

    it('returns the correct option ids only when includeKey is true', async () => {
      keyAccess.byId.set('q-1', {
        explanation: 'Because A',
        modelAnswer: null,
        correctOptionIds: ['ans-1', 'ans-3'],
      });
      mock.from.mockReturnValueOnce(chain(item));

      const result = await service.studyReveal('q-1', { includeKey: true }, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data.correctOptionIds).toEqual(['ans-1', 'ans-3']);
    });

    it('answers a sealed item like a missing one and reads no key', async () => {
      sealState.seal.ids = new Set(['q-1']);
      mock.from.mockReturnValueOnce(chain(item));

      const result = await service.studyReveal('q-1', {}, ctx);

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(readQuestionKeys).not.toHaveBeenCalled();
      expect(exposure.recordExposure).not.toHaveBeenCalled();
    });

    it('answers a missing row with NOT_FOUND', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.studyReveal('q-missing', {}, ctx);

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(readQuestionKeys).not.toHaveBeenCalled();
      expect(exposure.recordExposure).not.toHaveBeenCalled();
    });

    it('loads the reveal row through the caller question.read scope', async () => {
      vi.mocked(accessibleFilter).mockResolvedValueOnce({
        created_by: ctx.userId,
        organization_id_null: true,
      });
      const query = chain(item);
      mock.from.mockReturnValueOnce(query);

      const result = await service.studyReveal('q-1', {}, ctx);

      expect(result.success).toBe(true);
      expect(accessibleFilter).toHaveBeenCalledWith(ctx, Permission.QUESTION_READ, 'question');
      expect(query.eq).toHaveBeenCalledWith('id', 'q-1');
      expect(query.eq).toHaveBeenCalledWith('created_by', ctx.userId);
      expect(query.is).toHaveBeenCalledWith('organization_id', null);
    });

    it('answers NOT_FOUND without reading a key when the readable scope is impossible', async () => {
      vi.mocked(accessibleFilter).mockResolvedValueOnce({ _impossible: true });

      const result = await service.studyReveal('q-1', { includeKey: true }, ctx);

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(mock.from).not.toHaveBeenCalled();
      expect(readQuestionKeys).not.toHaveBeenCalled();
      expect(exposure.recordExposure).not.toHaveBeenCalled();
    });

    it('filters a deleted item out of the readable row', async () => {
      const query = chain(item);
      mock.from.mockReturnValueOnce(query);

      await service.studyReveal('q-1', {}, ctx);

      expect(query.neq).toHaveBeenCalledWith('status', 'deleted');
    });

    it('returns a failed seal instead of reading the key', async () => {
      sealState.failure = { success: false, error: 'INTERNAL_SERVER' };
      mock.from.mockReturnValueOnce(chain(item));

      const result = await service.studyReveal('q-1', {}, ctx);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(readQuestionKeys).not.toHaveBeenCalled();
      expect(exposure.recordExposure).not.toHaveBeenCalled();
    });

    it('returns a failed exposure write instead of a success', async () => {
      exposure.recordExposure.mockResolvedValueOnce({ success: false, error: 'INTERNAL_SERVER' });
      mock.from.mockReturnValueOnce(chain(item));

      const result = await service.studyReveal('q-1', {}, ctx);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      // The key was read, but the caller gets no success without its ledger event.
      expect(readQuestionKeys).toHaveBeenCalledWith(['q-1']);
    });

    it('records no exposure when the item carries no explanation, model answer or key', async () => {
      keyAccess.byId.set('q-1', {
        explanation: null,
        modelAnswer: null,
        correctOptionIds: [],
      });
      mock.from.mockReturnValueOnce(chain(item));

      const result = await service.studyReveal('q-1', {}, ctx);

      expect(result).toEqual({
        success: true,
        data: {
          type: 'mcq',
          explanation: null,
          modelAnswer: null,
          correctOptionIds: [],
          acceptedAnswers: [],
        },
      });
      expect(exposure.recordExposure).not.toHaveBeenCalled();
    });

    it('does not return or record accepted spellings when includeKey is false', async () => {
      keyAccess.byId.set('q-spell', {
        explanation: null,
        modelAnswer: null,
        correctOptionIds: ['ans-1', 'ans-2'],
        acceptedAnswers: ['dom', 'house'],
      });
      mock.from.mockReturnValueOnce(chain({ ...item, id: 'q-spell', type: 'spelling' }));

      const result = await service.studyReveal('q-spell', {}, ctx);

      expect(result).toEqual({
        success: true,
        data: {
          type: 'spelling',
          explanation: null,
          modelAnswer: null,
          correctOptionIds: [],
          acceptedAnswers: [],
        },
      });
      expect(exposure.recordExposure).not.toHaveBeenCalled();
    });

    it('does not return accepted spellings for an mcq reveal', async () => {
      keyAccess.byId.set('q-1', {
        explanation: 'Because A',
        modelAnswer: null,
        correctOptionIds: ['ans-1'],
        acceptedAnswers: ['krowa'],
      });
      mock.from.mockReturnValueOnce(chain({ ...item, type: 'mcq' }));

      const result = await service.studyReveal('q-1', { includeKey: true }, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data.acceptedAnswers).toEqual([]);
    });

    it('does not return accepted spellings for a true_false reveal', async () => {
      keyAccess.byId.set('q-1', {
        explanation: 'Because true',
        modelAnswer: null,
        correctOptionIds: ['ans-1'],
        acceptedAnswers: ['Prawda'],
      });
      mock.from.mockReturnValueOnce(chain({ ...item, type: 'true_false' }));

      const result = await service.studyReveal('q-1', { includeKey: true }, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data.acceptedAnswers).toEqual([]);
    });

    it('returns accepted spellings and records exposure when includeKey is true', async () => {
      keyAccess.byId.set('q-spell', {
        explanation: null,
        modelAnswer: null,
        correctOptionIds: ['ans-1', 'ans-2'],
        acceptedAnswers: ['dom', 'house'],
      });
      mock.from.mockReturnValueOnce(chain({ ...item, id: 'q-spell', type: 'spelling' }));

      const result = await service.studyReveal('q-spell', { includeKey: true }, ctx);

      expect(result).toEqual({
        success: true,
        data: {
          type: 'spelling',
          explanation: null,
          modelAnswer: null,
          correctOptionIds: ['ans-1', 'ans-2'],
          acceptedAnswers: ['dom', 'house'],
        },
      });
      expect(exposure.recordExposure).toHaveBeenCalledTimes(1);
      expect(exposure.recordExposure).toHaveBeenCalledWith({
        studentId: ctx.userId,
        questionIds: ['q-spell'],
      });
    });

    it('records no exposure for an empty explanation', async () => {
      keyAccess.byId.set('q-1', { explanation: '', modelAnswer: '', correctOptionIds: [] });
      mock.from.mockReturnValueOnce(chain(item));

      await service.studyReveal('q-1', {}, ctx);

      expect(exposure.recordExposure).not.toHaveBeenCalled();
    });

    it('records no exposure when the caller already holds the key', async () => {
      keyAccess.canReadQuestionKey.mockReturnValue(true);
      mock.from.mockReturnValueOnce(chain(item));

      const result = await service.studyReveal('q-1', {}, ctx);

      expect(result.success).toBe(true);
      expect(exposure.recordExposure).not.toHaveBeenCalled();
    });

    it('records exactly one exposure event with the item id on a normal reveal', async () => {
      mock.from.mockReturnValueOnce(chain(item));

      await service.studyReveal('q-1', {}, ctx);

      expect(exposure.recordExposure).toHaveBeenCalledTimes(1);
      expect(exposure.recordExposure).toHaveBeenCalledWith({
        studentId: ctx.userId,
        questionIds: ['q-1'],
      });
    });
  });
});
