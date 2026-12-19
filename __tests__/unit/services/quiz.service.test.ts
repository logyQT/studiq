import { AccountType, type RequestContext } from '@studiq/authz';
import { accessibleFilter } from '@studiq/server/lib/authz';
import { AppError } from '@studiq/server/lib/errors';
import { limitsResolver } from '@studiq/server/services/limits';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { QuizService } from '@studiq/server/services/quiz.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { firstCall } from '#test/mocks/recorded';

vi.mock('@studiq/server/lib/authz', () => ({
  accessibleFilter: vi.fn().mockResolvedValue({}),
  Permission: {
    QUESTION_READ: 'question.read' as const,
  },
}));

vi.mock('@studiq/server/services/limits', () => ({
  limitsResolver: { checkLimit: vi.fn().mockResolvedValue(undefined) },
}));

/** Practice never draws a held item; these tests state the set to subtract. */
const sealState = vi.hoisted(() => ({
  seal: { ids: new Set<string>(), bankId: new Map<string, string | null>(), closesAt: new Map() },
}));
vi.mock('@studiq/server/lib/question-seal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-seal')>()),
  sealFor: vi.fn(() => Promise.resolve({ success: true, data: sealState.seal })),
}));

type ChainMock = ReturnType<typeof vi.fn>;

/** A thenable PostgREST builder stand-in: every chain method returns itself. */
interface QueryBuilder {
  select: ChainMock;
  insert: ChainMock;
  update: ChainMock;
  delete: ChainMock;
  eq: ChainMock;
  in: ChainMock;
  is: ChainMock;
  gte: ChainMock;
  order: ChainMock;
  limit: ChainMock;
  or: ChainMock;
  not: ChainMock;
  neq: ChainMock;
  rpc: ChainMock;
  single: ChainMock;
  maybeSingle: ChainMock;
  then: ChainMock;
  catch: ChainMock;
  finally: ChainMock;
}

const CHAIN_METHODS = [
  'select',
  'insert',
  'update',
  'delete',
  'eq',
  'in',
  'is',
  'gte',
  'order',
  'limit',
  'or',
  'not',
  'neq',
  'rpc',
] as const;

function qb(data: unknown, error: unknown = null, count?: number): QueryBuilder {
  const result =
    count !== undefined ? { data: data ?? null, count, error } : { data: data ?? null, error };
  const promise = Promise.resolve(result);
  const builder: QueryBuilder = {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    is: vi.fn(),
    gte: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    or: vi.fn(),
    not: vi.fn(),
    neq: vi.fn(),
    rpc: vi.fn(),
    single: vi.fn().mockResolvedValue(result),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: vi.fn(promise.then.bind(promise)),
    catch: vi.fn(promise.catch.bind(promise)),
    finally: vi.fn(promise.finally.bind(promise)),
  };
  for (const method of CHAIN_METHODS) {
    builder[method].mockReturnValue(builder);
  }
  return builder;
}

/** A recorded mock argument, narrowed to the projection string the test asserts on. */
function stringArg(value: unknown): string {
  if (typeof value !== 'string') throw new Error('expected a string argument');
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `generateQuiz` answers `ServiceResult<unknown>`; this narrows the questions it returned. */
function quizQuestions(result: ServiceResult<unknown>): unknown {
  if (!result.success || !isRecord(result.data) || !('questions' in result.data)) {
    throw new Error('expected a generated quiz');
  }
  return result.data.questions;
}

describe('QuizService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: QuizService;
  const ctx: RequestContext = {
    userId: 'test-user-id',
    accountType: AccountType.STUDENT,
    traceId: 'test',
    url: '',
    method: 'GET',
    activeOrgId: null,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    service = new QuizService(() => Promise.resolve(mock));
  });

  describe('generateQuiz', () => {
    it('generates quiz with questions and returns attempt', async () => {
      const questions = [
        { id: 'q-1', type: 'mcq', content: 'Q1', question_answers: [] },
        { id: 'q-2', type: 'mcq', content: 'Q2', question_answers: [] },
      ];
      const attempt = { id: 'attempt-1', user_id: ctx.userId, score: 0, total_questions: 2 };

      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(qb(questions));
      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.generateQuiz({ questionTypes: ['mcq'], questionCount: 2 }, ctx);

      expect(result.success).toBe(true);
      expect(quizQuestions(result)).toBeDefined();
    });

    it('returns NOT_FOUND when no questions available', async () => {
      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.generateQuiz({ questionTypes: ['mcq'], questionCount: 5 }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('returns INTERNAL_SERVER when fetch fails', async () => {
      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.generateQuiz({ questionTypes: ['mcq'], questionCount: 5 }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('returns an empty quiz without querying when the caller has no access', async () => {
      vi.mocked(accessibleFilter).mockResolvedValueOnce({ _impossible: true });

      const result = await service.generateQuiz({ questionTypes: ['mcq'], questionCount: 5 }, ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ questions: [], attemptId: '' });
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('scopes the question query to the NULL-org conjunct in the personal scope (#1710)', async () => {
      vi.mocked(accessibleFilter).mockResolvedValueOnce({
        created_by: 'test-user-id',
        organization_id_null: true,
      });
      const questionsBuilder = qb([
        { id: 'q-1', type: 'mcq', content: 'Q1', question_answers: [] },
      ]);
      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(qb({ id: 'attempt-1', user_id: ctx.userId }));
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.generateQuiz({ questionTypes: ['mcq'], questionCount: 1 }, ctx);

      expect(result.success).toBe(true);
      expect(questionsBuilder.is).toHaveBeenCalledWith('organization_id', null);
      expect(questionsBuilder.eq).not.toHaveBeenCalledWith('organization_id', expect.anything());
    });

    it('scopes the question query to the group-visibility filter instead of the whole org', async () => {
      vi.mocked(accessibleFilter).mockResolvedValueOnce({
        organization_id: 'org-1',
        or: 'created_by.eq.test-user-id,id.in.(q-1,q-2)',
      });
      const questionsBuilder = qb([
        { id: 'q-1', type: 'mcq', content: 'Q1', question_answers: [] },
      ]);
      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(qb({ id: 'attempt-1', user_id: ctx.userId }));
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.generateQuiz({ questionTypes: ['mcq'], questionCount: 1 }, ctx);

      expect(result.success).toBe(true);
      expect(questionsBuilder.eq).toHaveBeenCalledWith('organization_id', 'org-1');
      expect(questionsBuilder.or).toHaveBeenCalledWith(
        'created_by.eq.test-user-id,id.in.(q-1,q-2)',
      );
    });

    it('never exposes the answer key in the generated quiz payload (#331)', async () => {
      const questionsBuilder = qb([
        { id: 'q-1', type: 'mcq', content: 'Q1', question_answers: [] },
      ]);
      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(qb({ id: 'attempt-1', user_id: ctx.userId }));
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.generateQuiz({ questionTypes: ['mcq'], questionCount: 1 }, ctx);

      expect(result.success).toBe(true);
      const projection = stringArg(firstCall(questionsBuilder.select)[0]);
      expect(projection).not.toContain('*');
      expect(projection).not.toContain('is_correct');
      expect(projection).not.toContain('explanation');
      expect(projection).not.toContain('search_vector');
    });

    it('strips accepted spellings from a generated spelling quiz without touching choice options', async () => {
      const questionsBuilder = qb([
        {
          id: 'q-spell',
          type: 'spelling',
          content: 'dom',
          question_answers: [{ id: 'o-1', content: 'house' }],
        },
        {
          id: 'q-mcq',
          type: 'mcq',
          content: 'Stolica?',
          question_answers: [{ id: 'o-2', content: 'Warszawa' }],
        },
      ]);
      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(qb({ id: 'attempt-1', user_id: ctx.userId }));
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.generateQuiz(
        { questionTypes: ['spelling', 'mcq'], questionCount: 2 },
        ctx,
      );

      expect(result.success).toBe(true);
      const questions = quizQuestions(result);
      expect(questions).toHaveLength(2);
      expect(questions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'q-spell', question_answers: [] }),
          expect.objectContaining({
            id: 'q-mcq',
            question_answers: [{ id: 'o-2', content: 'Warszawa' }],
          }),
        ]),
      );
    });

    it('narrows the question query to the selected topics', async () => {
      const questionsBuilder = qb([
        { id: 'q-1', type: 'mcq', content: 'Q1', question_answers: [] },
      ]);
      const assignmentsBuilder = qb([{ question_id: 'q-1' }, { question_id: 'q-2' }]);
      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(assignmentsBuilder);
      mock.from.mockReturnValueOnce(qb({ id: 'attempt-1', user_id: ctx.userId }));
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.generateQuiz(
        { topicIds: ['topic-1'], questionTypes: ['mcq'], questionCount: 1 },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(mock.from).toHaveBeenCalledWith('question_topic_assignments');
      expect(assignmentsBuilder.in).toHaveBeenCalledWith('topic_id', ['topic-1']);
      expect(questionsBuilder.in).toHaveBeenCalledWith('id', ['q-1', 'q-2']);
    });

    it('returns NOT_FOUND when the selected topic has no questions', async () => {
      const questionsBuilder = qb([
        { id: 'q-1', type: 'mcq', content: 'Q1', question_answers: [] },
      ]);
      const questionsAwaited = vi.fn(questionsBuilder.then);
      questionsBuilder.then = questionsAwaited;
      mock.from.mockReturnValueOnce(qb(null, null, 0)); // daily attempt count
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(qb([])); // no question_topic_assignments rows

      const result = await service.generateQuiz(
        { topicIds: ['topic-without-questions'], questionTypes: ['mcq'], questionCount: 5 },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      // No attempt / attempt-question insert and no question fetch happened.
      expect(mock.from).toHaveBeenCalledTimes(3);
      expect(mock.from).not.toHaveBeenCalledWith('quiz_attempt_questions');
      expect(questionsAwaited).not.toHaveBeenCalled();
    });
  });

  describe('max_quiz_attempts_per_day limit', () => {
    it("counts only the caller's practice attempts started today", async () => {
      const countBuilder = qb(null, null, 2);
      mock.from.mockReturnValueOnce(countBuilder);
      mock.from.mockReturnValueOnce(
        qb([{ id: 'q-1', type: 'mcq', content: 'Q1', question_answers: [] }]),
      );
      mock.from.mockReturnValueOnce(qb({ id: 'attempt-1', user_id: ctx.userId }));
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.generateQuiz({ questionTypes: ['mcq'], questionCount: 1 }, ctx);

      expect(result.success).toBe(true);
      expect(mock.from).toHaveBeenCalledWith('quiz_attempts');
      expect(countBuilder.select).toHaveBeenCalledWith('*', { count: 'exact', head: true });
      expect(countBuilder.eq).toHaveBeenCalledWith('user_id', ctx.userId);
      expect(countBuilder.eq).toHaveBeenCalledWith('is_assignment_attempt', false);
      expect(countBuilder.gte).toHaveBeenCalledWith('started_at', expect.any(String));
      expect(limitsResolver.checkLimit).toHaveBeenCalledWith(ctx, 'max_quiz_attempts_per_day', 2);
    });

    it('rejects with USAGE_LIMIT_EXCEEDED and creates no attempt when over the daily limit', async () => {
      const countBuilder = qb(null, null, 10);
      mock.from.mockReturnValueOnce(countBuilder);
      vi.mocked(limitsResolver.checkLimit).mockRejectedValueOnce(
        new AppError('USAGE_LIMIT_EXCEEDED'),
      );

      await expect(
        service.generateQuiz({ questionTypes: ['mcq'], questionCount: 1 }, ctx),
      ).rejects.toThrow(AppError);

      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(countBuilder.insert).not.toHaveBeenCalled();
    });
  });
});
