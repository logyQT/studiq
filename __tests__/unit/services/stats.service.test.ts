import { AccountType, type RequestContext } from '@studiq/authz';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { StatsService } from '@studiq/server/services/stats.service';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

// The practice denominator counts with the service role, so a sealed item cannot shrink it
// (#1596). The seam shares the one mock client the fixtures queue on.
const serviceClient = vi.hoisted(() => ({
  current: null as ReturnType<typeof mockSupabaseClient> | null,
}));
vi.mock('@studiq/server/lib/supabase/service', () => ({
  createServiceClient: () => {
    if (!serviceClient.current) throw new Error('the service client is not set in this fixture');
    return serviceClient.current;
  },
}));

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

type DbError = { message?: string; code?: string };
type QueryResult<T> = { data: T | null; count?: number; error: DbError | null };

interface FakeQueryBuilder<T> {
  select: Mock;
  eq: Mock;
  neq: Mock;
  in: Mock;
  is: Mock;
  not: Mock;
  order: Mock;
  lte: Mock;
  range: Mock;
  then: Promise<QueryResult<T>>['then'];
  catch: Promise<QueryResult<T>>['catch'];
  finally: Promise<QueryResult<T>>['finally'];
}

function qb<T>(data: T, error: DbError | null = null, count?: number): FakeQueryBuilder<T> {
  const result: QueryResult<T> =
    count !== undefined ? { data: data ?? null, count, error } : { data: data ?? null, error };
  const promise = Promise.resolve(result);
  const b: FakeQueryBuilder<T> = {
    select: vi.fn(),
    eq: vi.fn(),
    neq: vi.fn(),
    in: vi.fn(),
    is: vi.fn(),
    not: vi.fn(),
    order: vi.fn(),
    lte: vi.fn(),
    // The gradable-question helper pages its query (PostgREST caps at 1000 rows).
    range: vi.fn(),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  for (const method of [b.select, b.eq, b.neq, b.in, b.is, b.not, b.order, b.lte, b.range]) {
    method.mockImplementation(() => b);
  }
  return b;
}

/** Gradable (`questions.type`) rows for the `quiz_attempt_questions` join. */
function gradableRows(attemptId: string, count: number, type = 'mcq') {
  return Array.from({ length: count }, () => ({ attempt_id: attemptId, questions: { type } }));
}

/** The payload `get_due_breakdown` answers: the practice queue's due rule. */
function dueBreakdown(total: number) {
  return { data: { total, nextReviewAt: null, byTopic: [], byDeck: [] }, error: null };
}

/** The scope filters `getWeakPoints` puts on its card and topic reads. */
async function weakPointFilters(mock: ReturnType<typeof mockSupabaseClient>, ctx: RequestContext) {
  const cards = qb<unknown[]>([]);
  const topics = qb<unknown[]>([]);
  mock.from
    .mockReturnValueOnce(qb<unknown[]>([]))
    .mockReturnValueOnce(cards)
    .mockReturnValueOnce(topics);

  expectSuccess(await new StatsService(() => Promise.resolve(mock)).getWeakPoints(ctx));
  return {
    cards: [...cards.eq.mock.calls, ...cards.is.mock.calls],
    topics: [...topics.eq.mock.calls, ...topics.is.mock.calls],
  };
}

describe('StatsService', () => {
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
  const service = new StatsService(() => Promise.resolve(mock));

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    serviceClient.current = mock;
  });

  describe('getTeacherStats', () => {
    beforeEach(() => {
      mock.rpc.mockResolvedValue({ data: [], error: null });
    });

    it('returns totals, the type split and the subject distribution', async () => {
      mock.from.mockReturnValueOnce(qb([{ id: 'q-1', type: 'mcq', bank_id: 'bank-1' }]));
      mock.from.mockReturnValueOnce(qb([{ id: 'fc-1' }]));
      mock.from.mockReturnValueOnce(qb([{ id: 'bank-1', name: 'Historia' }]));

      const result = await service.getTeacherStats(ctx);

      expect(expectSuccess(result)).toEqual({
        totalQuestions: 1,
        totalFlashcards: 1,
        subject: { byType: { mcq: 1 }, problematicQuestions: [] },
        bySubject: [{ subjectId: 'bank-1', subjectName: 'Historia', questionCount: 1 }],
      });
    });

    it('scopes question/flashcard counts to the active organization', async () => {
      const orgCtx: RequestContext = { ...ctx, activeOrgId: 'org-1' };
      const questionsBuilder = qb([{ id: 'q-1', type: 'mcq', bank_id: 'bank-1' }]);
      const flashcardsBuilder = qb([{ id: 'fc-1' }]);
      const banksBuilder = qb([{ id: 'bank-1', name: 'Historia' }]);
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(flashcardsBuilder);
      mock.from.mockReturnValueOnce(banksBuilder);

      const result = await service.getTeacherStats(orgCtx);

      expect(result.success).toBe(true);
      expect(questionsBuilder.eq).toHaveBeenCalledWith('organization_id', 'org-1');
      expect(flashcardsBuilder.eq).toHaveBeenCalledWith('organization_id', 'org-1');
      // The org answer is unchanged: no NULL branch runs inside an org.
      expect(questionsBuilder.is).not.toHaveBeenCalled();
      expect(flashcardsBuilder.is).not.toHaveBeenCalled();
    });

    it('counts only personal content outside an org (#1710)', async () => {
      const questionsBuilder = qb([{ id: 'q-1', type: 'mcq', bank_id: 'bank-1' }]);
      const flashcardsBuilder = qb([{ id: 'fc-1' }]);
      const banksBuilder = qb([{ id: 'bank-1', name: 'Historia' }]);
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(flashcardsBuilder);
      mock.from.mockReturnValueOnce(banksBuilder);

      const result = await service.getTeacherStats(ctx);

      expect(result.success).toBe(true);
      // A NULL org is the personal scope, never "every org of the caller".
      expect(questionsBuilder.is).toHaveBeenCalledWith('organization_id', null);
      expect(flashcardsBuilder.is).toHaveBeenCalledWith('organization_id', null);
      expect(questionsBuilder.eq).not.toHaveBeenCalledWith('organization_id', expect.anything());
      expect(flashcardsBuilder.eq).not.toHaveBeenCalledWith('organization_id', expect.anything());
    });

    it('groups questions by bank and counts types, sorted by Polish name', async () => {
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'q-1', type: 'mcq', bank_id: 'bank-geo' },
          { id: 'q-2', type: 'true_false', bank_id: 'bank-his' },
          { id: 'q-3', type: 'open', bank_id: 'bank-his' },
          { id: 'q-4', type: 'mcq', bank_id: 'bank-his' },
          { id: 'q-5', type: 'mcq', bank_id: 'bank-gone' },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'bank-his', name: 'Historia' },
          { id: 'bank-geo', name: 'Geografia i Nauka' },
        ]),
      );

      const result = await service.getTeacherStats(ctx);

      expect(expectSuccess(result).subject.byType).toEqual({ mcq: 3, true_false: 1, open: 1 });
      // localeCompare('pl'): Geografia before Historia; the bank missing from the
      // lookup (RLS / left-org edge case) keeps a null name and sorts last.
      expect(expectSuccess(result).bySubject).toEqual([
        { subjectId: 'bank-geo', subjectName: 'Geografia i Nauka', questionCount: 1 },
        { subjectId: 'bank-his', subjectName: 'Historia', questionCount: 3 },
        { subjectId: 'bank-gone', subjectName: null, questionCount: 1 },
      ]);
    });

    it('narrows only the type split when a subject is selected', async () => {
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'q-1', type: 'mcq', bank_id: 'bank-his' },
          { id: 'q-2', type: 'mcq', bank_id: 'bank-his' },
          { id: 'q-3', type: 'true_false', bank_id: 'bank-his' },
          { id: 'q-4', type: 'mcq', bank_id: 'bank-geo' },
          { id: 'q-5', type: 'open', bank_id: 'bank-geo' },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'bank-his', name: 'Historia' },
          { id: 'bank-geo', name: 'Geografia i Nauka' },
        ]),
      );

      const result = await service.getTeacherStats(ctx, { subjectId: 'bank-his' });

      expect(expectSuccess(result).subject.byType).toEqual({ mcq: 2, true_false: 1 });
      // Totals and the by-subject overview stay global.
      expect(expectSuccess(result).totalQuestions).toBe(5);
      expect(expectSuccess(result).bySubject).toEqual([
        { subjectId: 'bank-geo', subjectName: 'Geografia i Nauka', questionCount: 2 },
        { subjectId: 'bank-his', subjectName: 'Historia', questionCount: 3 },
      ]);
    });

    it('matches an uppercase subject id as Postgres would', async () => {
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'q-1', type: 'mcq', bank_id: 'bank-his' },
          { id: 'q-2', type: 'mcq', bank_id: 'bank-his' },
          { id: 'q-3', type: 'true_false', bank_id: 'bank-his' },
          { id: 'q-4', type: 'mcq', bank_id: 'bank-geo' },
          { id: 'q-5', type: 'open', bank_id: 'bank-geo' },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'bank-his', name: 'Historia' },
          { id: 'bank-geo', name: 'Geografia i Nauka' },
        ]),
      );

      const result = await service.getTeacherStats(ctx, { subjectId: 'BANK-HIS' });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).subject.byType).toEqual({ mcq: 2, true_false: 1 });
      expect(expectSuccess(result).totalQuestions).toBe(5);
      expect(expectSuccess(result).bySubject).toHaveLength(2);
    });

    it('yields an empty type split for a foreign subject id without widening the query', async () => {
      const questionsBuilder = qb([{ id: 'q-1', type: 'mcq', bank_id: 'bank-his' }]);
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([{ id: 'bank-his', name: 'Historia' }]));

      const result = await service.getTeacherStats(ctx, {
        subjectId: '00000000-0000-4000-8020-000000000099',
      });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).subject.byType).toEqual({});
      expect(expectSuccess(result).totalQuestions).toBe(1);
      expect(questionsBuilder.eq).toHaveBeenCalledWith('created_by', 'test-user-id');
    });

    it('skips the bank lookup when there are no questions', async () => {
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([{ id: 'fc-1' }]));

      const result = await service.getTeacherStats(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual({
        totalQuestions: 0,
        totalFlashcards: 1,
        subject: { byType: {}, problematicQuestions: [] },
        bySubject: [],
      });
      expect(mock.from).toHaveBeenCalledTimes(2);
      expect(mock.from).not.toHaveBeenCalledWith('question_banks');
    });

    it('returns the problematic questions from the RPC (#204)', async () => {
      const problematic = [
        {
          id: 'q-1',
          content: 'Który rok uważa się za datę chrztu Polski?',
          type: 'mcq',
          bankId: 'bank-1',
          correctRate: 0.4,
          totalAnswers: 5,
        },
      ];
      mock.rpc.mockResolvedValue({ data: problematic, error: null });
      mock.from.mockReturnValueOnce(qb([{ id: 'q-1', type: 'mcq', bank_id: 'bank-1' }]));
      mock.from.mockReturnValueOnce(qb([{ id: 'fc-1' }]));
      mock.from.mockReturnValueOnce(qb([{ id: 'bank-1', name: 'Historia' }]));

      const result = await service.getTeacherStats(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).subject.problematicQuestions).toEqual(problematic);
      // No active org: the personal scope travels as an explicit flag, so the RPC
      // cannot read a NULL organization as "every org of the caller" (#1710).
      expect(mock.rpc).toHaveBeenCalledWith('get_teacher_problematic_questions', {
        p_user_id: 'test-user-id',
        p_organization_id: undefined,
        p_bank_id: undefined,
        p_personal_only: true,
      });
    });

    it('passes the active org and the normalized bank id to the RPC', async () => {
      const orgCtx: RequestContext = { ...ctx, activeOrgId: 'org-1' };
      mock.from.mockReturnValueOnce(qb([{ id: 'q-1', type: 'mcq', bank_id: 'bank-his' }]));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([{ id: 'bank-his', name: 'Historia' }]));

      await service.getTeacherStats(orgCtx, { subjectId: 'BANK-HIS' });

      expect(mock.rpc).toHaveBeenCalledWith('get_teacher_problematic_questions', {
        p_user_id: 'test-user-id',
        p_organization_id: 'org-1',
        p_bank_id: 'bank-his',
        p_personal_only: false,
      });
    });

    it('returns a failure when the problematic-questions RPC fails', async () => {
      mock.rpc.mockResolvedValue({ data: null, error: { message: 'boom', code: 'XX000' } });
      mock.from.mockReturnValueOnce(qb([{ id: 'q-1', type: 'mcq', bank_id: 'bank-1' }]));
      mock.from.mockReturnValueOnce(qb([{ id: 'fc-1' }]));
      mock.from.mockReturnValueOnce(qb([{ id: 'bank-1', name: 'Historia' }]));

      const result = await service.getTeacherStats(ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('falls back to an empty list when the RPC returns null', async () => {
      mock.rpc.mockResolvedValue({ data: null, error: null });
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([{ id: 'fc-1' }]));

      const result = await service.getTeacherStats(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).subject.problematicQuestions).toEqual([]);
    });
  });

  describe('getStudentStats', () => {
    // `dueToday` reads the practice queue's RPC, so every case needs its answer.
    beforeEach(() => {
      mock.rpc.mockResolvedValue(dueBreakdown(0));
    });

    it('returns student stats with attempts and practice', async () => {
      const attempts = [
        {
          id: 'a-1',
          score: 8,
          total_questions: 10,
          started_at: '2024-01-01',
          config: {},
          assignment_id: null,
          is_assignment_attempt: false,
        },
        {
          id: 'a-2',
          score: 6,
          total_questions: 10,
          started_at: '2024-01-02',
          config: {},
          assignment_id: null,
          is_assignment_attempt: false,
        },
      ];
      const practice = [
        { was_correct: true, practiced_at: '2024-01-01' },
        { was_correct: false, practiced_at: '2024-01-02' },
      ];

      mock.from
        .mockReturnValueOnce(qb(attempts)) // quiz_attempts
        // Closed-only practice: the denominator is unchanged (#619).
        .mockReturnValueOnce(qb([...gradableRows('a-1', 10), ...gradableRows('a-2', 10)]))
        .mockReturnValueOnce(qb(practice)) // flashcard_practice
        .mockReturnValueOnce(qb([], null, 1)) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(expectSuccess(result).totalQuizzes).toBe(2);
      expect(expectSuccess(result).avgScore).toBe(70);
      expect(expectSuccess(result).bestScore).toBe(80);
      expect(expectSuccess(result).totalQuestionsCreated).toBe(1);
      expect(expectSuccess(result).flashcardsPracticed).toBe(2);
      expect(expectSuccess(result).flashcardAccuracy).toBe(50);
      expect(expectSuccess(result).attemptsOverTime).toEqual([
        { date: '2024-01-01', score: 8, total: 10, percentage: 80 },
        { date: '2024-01-02', score: 6, total: 10, percentage: 60 },
      ]);
    });

    it('divides a mixed practice attempt by its closed questions, not total_questions (#619)', async () => {
      const attempts = [
        {
          id: 'a-1',
          score: 2,
          total_questions: 3,
          started_at: '2024-01-01',
          config: {},
          assignment_id: null,
        },
      ];
      // Two closed questions + one open answer: the review headline says 2 of 2
      // closed, so stats must not report 67 %.
      const gradable = qb([...gradableRows('a-1', 2), ...gradableRows('a-1', 1, 'open')]);

      mock.from
        .mockReturnValueOnce(qb(attempts)) // quiz_attempts
        .mockReturnValueOnce(gradable) // quiz_attempt_questions
        .mockReturnValueOnce(qb([])) // flashcard_practice
        .mockReturnValueOnce(qb([])) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(gradable.in).toHaveBeenCalledWith('attempt_id', ['a-1']);
      expect(expectSuccess(result).avgScore).toBe(100);
      expect(expectSuccess(result).bestScore).toBe(100);
      expect(expectSuccess(result).attemptsOverTime).toEqual([
        { date: '2024-01-01', score: 2, total: 2, percentage: 100 },
      ]);
    });

    it('leaves an all-open practice attempt out of the score aggregates (#619)', async () => {
      const attempts = [
        {
          id: 'a-open',
          score: 0,
          total_questions: 1,
          started_at: '2024-01-01',
          config: {},
          assignment_id: null,
        },
        {
          id: 'a-closed',
          score: 2,
          total_questions: 2,
          started_at: '2024-01-02',
          config: {},
          assignment_id: null,
        },
      ];
      const gradable = qb([...gradableRows('a-open', 1, 'open'), ...gradableRows('a-closed', 2)]);

      mock.from
        .mockReturnValueOnce(qb(attempts))
        .mockReturnValueOnce(gradable)
        .mockReturnValueOnce(qb([]))
        .mockReturnValueOnce(qb([]))
        .mockReturnValueOnce(qb([], null, 0))
        .mockReturnValueOnce(qb([], null, 0))
        .mockReturnValueOnce(qb([], null, 0));

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      // The open attempt is still a taken quiz (a count is not a result), but it
      // has no denominator, so it never contributes a fabricated 0 %.
      expect(expectSuccess(result).totalQuizzes).toBe(2);
      expect(expectSuccess(result).avgScore).toBe(100);
      expect(expectSuccess(result).bestScore).toBe(100);
      expect(expectSuccess(result).attemptsOverTime).toEqual([
        { date: '2024-01-02', score: 2, total: 2, percentage: 100 },
      ]);
    });

    it('reports null averages when every practice attempt is all-open (#619)', async () => {
      const attempts = [
        {
          id: 'a-open',
          score: 0,
          total_questions: 1,
          started_at: '2024-01-01',
          config: {},
          assignment_id: null,
        },
      ];

      mock.from
        .mockReturnValueOnce(qb(attempts))
        .mockReturnValueOnce(qb(gradableRows('a-open', 1, 'open')))
        .mockReturnValueOnce(qb([]))
        .mockReturnValueOnce(qb([]))
        .mockReturnValueOnce(qb([], null, 0))
        .mockReturnValueOnce(qb([], null, 0))
        .mockReturnValueOnce(qb([], null, 0));

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).totalQuizzes).toBe(1);
      expect(expectSuccess(result).avgScore).toBeNull();
      expect(expectSuccess(result).bestScore).toBeNull();
      expect(expectSuccess(result).attemptsOverTime).toEqual([]);
    });

    it('fails closed when the gradable-question lookup fails (#619)', async () => {
      mock.from
        .mockReturnValueOnce(
          qb([
            {
              id: 'a-1',
              score: 2,
              total_questions: 3,
              started_at: '2024-01-01',
              config: {},
              assignment_id: null,
            },
          ]),
        )
        .mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('uses total_points as the denominator for assignment attempts (#167)', async () => {
      const attemptsBuilder = qb([
        {
          id: 'a-1',
          score: 3,
          total_questions: 4,
          total_points: 5,
          started_at: '2024-01-01',
          config: {},
          assignment_id: 'assignment-1',
          is_assignment_attempt: true,
        },
      ]);

      mock.from
        .mockReturnValueOnce(attemptsBuilder) // quiz_attempts
        .mockReturnValueOnce(qb([{ id: 'assignment-1', show_results: true }])) // teacher_assignments
        .mockReturnValueOnce(qb([])) // flashcard_practice
        .mockReturnValueOnce(qb([])) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).avgScore).toBe(60);
      expect(expectSuccess(result).bestScore).toBe(60);
      expect(expectSuccess(result).attemptsOverTime[0]).toEqual({
        date: '2024-01-01',
        score: 3,
        total: 5,
        percentage: 60,
      });
      // Assignment attempts stay teacher-graded: no closed-question lookup.
      expect(mock.from).not.toHaveBeenCalledWith('quiz_attempt_questions');
    });

    it('excludes hidden assignment attempts from the score aggregates (#374)', async () => {
      const attemptsBuilder = qb([
        {
          id: 'a-practice',
          score: 8,
          total_questions: 10,
          started_at: '2024-01-01',
          config: {},
          assignment_id: null,
          is_assignment_attempt: false,
        },
        {
          score: 3,
          total_questions: 4,
          total_points: 4,
          started_at: '2024-01-02',
          config: {},
          assignment_id: 'assignment-visible',
          is_assignment_attempt: true,
        },
        {
          score: 4,
          total_questions: 4,
          total_points: 4,
          started_at: '2024-01-03',
          config: {},
          assignment_id: 'assignment-hidden',
          is_assignment_attempt: true,
        },
      ]);
      const assignmentsBuilder = qb([
        { id: 'assignment-visible', show_results: true },
        { id: 'assignment-hidden', show_results: false },
      ]);

      mock.from
        .mockReturnValueOnce(attemptsBuilder) // quiz_attempts
        .mockReturnValueOnce(assignmentsBuilder) // teacher_assignments
        .mockReturnValueOnce(qb(gradableRows('a-practice', 10))) // quiz_attempt_questions
        .mockReturnValueOnce(qb([])) // flashcard_practice
        .mockReturnValueOnce(qb([])) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(assignmentsBuilder.in).toHaveBeenCalledWith('id', [
        'assignment-visible',
        'assignment-hidden',
      ]);
      // Practice (80 %) + visible assignment (75 %) — the hidden attempt is gone.
      expect(expectSuccess(result).avgScore).toBe(78);
      expect(expectSuccess(result).bestScore).toBe(80);
      expect(expectSuccess(result).attemptsOverTime.map((a: { score: number }) => a.score)).toEqual(
        [8, 3],
      );
      // A count is not a result, so the hidden attempt still counts as taken.
      expect(expectSuccess(result).totalQuizzes).toBe(3);
    });

    it('does not turn a deleted assignment attempt into a practice quiz (#1141)', async () => {
      const attemptsBuilder = qb([
        {
          id: 'a-orphan',
          score: 7,
          total_questions: 5,
          total_points: 10,
          started_at: '2024-01-01',
          config: {},
          // What the database holds once the assignment is gone: the FK is
          // nulled, the durable marker is not.
          assignment_id: null,
          is_assignment_attempt: true,
        },
        {
          id: 'a-practice',
          score: 8,
          total_questions: 10,
          started_at: '2024-01-02',
          config: {},
          assignment_id: null,
          is_assignment_attempt: false,
        },
      ]);
      const gradableBuilder = qb(gradableRows('a-practice', 10));

      mock.from
        .mockReturnValueOnce(attemptsBuilder) // quiz_attempts
        .mockReturnValueOnce(gradableBuilder) // quiz_attempt_questions
        .mockReturnValueOnce(qb([])) // flashcard_practice
        .mockReturnValueOnce(qb([])) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(attemptsBuilder.select).toHaveBeenCalledWith(
        expect.stringContaining('is_assignment_attempt'),
      );
      // The orphan is never sent to the practice denominator lookup.
      expect(gradableBuilder.in).toHaveBeenCalledWith('attempt_id', ['a-practice']);
      // It is still a taken quiz (a count is not a result), but its score does
      // not enter any aggregate: only the practice attempt's 8/10 remains.
      expect(expectSuccess(result).totalQuizzes).toBe(2);
      expect(expectSuccess(result).avgScore).toBe(80);
      expect(expectSuccess(result).bestScore).toBe(80);
      expect(expectSuccess(result).attemptsOverTime).toEqual([
        { date: '2024-01-02', score: 8, total: 10, percentage: 80 },
      ]);
    });

    it('reports no result for a deleted assignment attempt on its own (#1141)', async () => {
      mock.from
        .mockReturnValueOnce(
          qb([
            {
              id: 'a-orphan',
              score: 7,
              total_questions: 5,
              total_points: 10,
              started_at: '2024-01-01',
              config: {},
              assignment_id: null,
              is_assignment_attempt: true,
            },
          ]),
        )
        .mockReturnValueOnce(qb([])) // flashcard_practice
        .mockReturnValueOnce(qb([])) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).totalQuizzes).toBe(1);
      // No `show_results` survives the deleted assignment, so the score fails
      // closed rather than being re-derived as a practice percentage.
      expect(expectSuccess(result).avgScore).toBeNull();
      expect(expectSuccess(result).bestScore).toBeNull();
      expect(expectSuccess(result).attemptsOverTime).toEqual([]);
      expect(mock.from).not.toHaveBeenCalledWith('quiz_attempt_questions');
    });

    it('scores a legitimate 7 of 10 assignment attempt as 70 (#1141)', async () => {
      const attemptsBuilder = qb([
        {
          id: 'a-1',
          score: 7,
          total_questions: 5,
          total_points: 10,
          started_at: '2024-01-01',
          config: {},
          assignment_id: 'assignment-1',
          is_assignment_attempt: true,
        },
      ]);

      mock.from
        .mockReturnValueOnce(attemptsBuilder) // quiz_attempts
        .mockReturnValueOnce(qb([{ id: 'assignment-1', show_results: true }])) // teacher_assignments
        .mockReturnValueOnce(qb([])) // flashcard_practice
        .mockReturnValueOnce(qb([])) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).avgScore).toBe(70);
      expect(expectSuccess(result).bestScore).toBe(70);
      expect(expectSuccess(result).attemptsOverTime).toEqual([
        { date: '2024-01-01', score: 7, total: 10, percentage: 70 },
      ]);
      // Assignment attempts stay teacher-graded: no closed-question lookup.
      expect(mock.from).not.toHaveBeenCalledWith('quiz_attempt_questions');
    });

    it('clamps a percentage above 100 instead of rendering 140 (#1141)', async () => {
      const attemptsBuilder = qb([
        {
          id: 'a-1',
          score: 7,
          total_questions: 5,
          started_at: '2024-01-01',
          config: {},
          assignment_id: null,
          is_assignment_attempt: false,
        },
      ]);

      mock.from
        .mockReturnValueOnce(attemptsBuilder) // quiz_attempts
        .mockReturnValueOnce(qb(gradableRows('a-1', 5))) // quiz_attempt_questions
        .mockReturnValueOnce(qb([])) // flashcard_practice
        .mockReturnValueOnce(qb([])) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      // 7 correct answers over a 5-question denominator is a bad pair, not 140 %.
      expect(expectSuccess(result).avgScore).toBe(100);
      expect(expectSuccess(result).bestScore).toBe(100);
      expect(expectSuccess(result).attemptsOverTime[0]).toEqual({
        date: '2024-01-01',
        score: 7,
        total: 5,
        percentage: 100,
      });
    });

    it('fails closed when the hidden-assignment lookup fails (#374)', async () => {
      mock.from
        .mockReturnValueOnce(
          qb([
            {
              score: 3,
              total_questions: 4,
              assignment_id: 'assignment-1',
              is_assignment_attempt: true,
            },
          ]),
        )
        .mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('reports no averages when no data exists', async () => {
      mock.from.mockReturnValue(qb([]));

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).totalQuizzes).toBe(0);
      // No attempt has a gradable denominator, so there is no result to show
      // (#619) — `—` in the UI, never a fabricated 0 %.
      expect(expectSuccess(result).avgScore).toBeNull();
      expect(expectSuccess(result).bestScore).toBeNull();
      expect(expectSuccess(result).attemptsOverTime).toEqual([]);
      expect(expectSuccess(result).flashcardsPracticed).toBe(0);
      expect(expectSuccess(result).flashcardAccuracy).toBe(0);
      // Nothing to look up: the gradable query only runs for practice attempts.
      expect(mock.from).not.toHaveBeenCalledWith('quiz_attempt_questions');
    });

    it('scopes content counts to the active organization, but not activity logs', async () => {
      const orgCtx: RequestContext = {
        ...ctx,
        activeOrgId: 'org-1',
        permissionScopes: { 'flashcard.read': 'own' },
      };
      const attemptsBuilder = qb([]);
      const practiceBuilder = qb([]);
      const questionsBuilder = qb([], null, 1);
      const decksBuilder = qb([], null, 0);
      const flashcardsBuilder = qb([], null, 0);
      mock.from.mockReturnValueOnce(attemptsBuilder);
      mock.from.mockReturnValueOnce(practiceBuilder);
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(decksBuilder);
      mock.from.mockReturnValueOnce(flashcardsBuilder);

      const result = await service.getStudentStats(orgCtx);

      expect(result.success).toBe(true);
      expect(questionsBuilder.eq).toHaveBeenCalledWith('organization_id', 'org-1');
      expect(decksBuilder.eq).toHaveBeenCalledWith('organization_id', 'org-1');
      expect(flashcardsBuilder.eq).toHaveBeenCalledWith('organization_id', 'org-1');
      expect(attemptsBuilder.eq).not.toHaveBeenCalledWith('organization_id', 'org-1');
      expect(practiceBuilder.eq).not.toHaveBeenCalledWith('organization_id', 'org-1');
      // The due count reads the practice queue's rule for the same scope.
      expect(mock.rpc).toHaveBeenCalledWith('get_due_breakdown', {
        p_user_id: ctx.userId,
        p_created_by: ctx.userId,
        p_organization_id: 'org-1',
        p_topic_ids: undefined,
        p_deck_ids: undefined,
        p_personal_only: false,
      });
    });

    it('counts only the personal content when no org is active (#1785)', async () => {
      mock.rpc.mockResolvedValue(dueBreakdown(1));
      const attemptsBuilder = qb([]);
      const practiceBuilder = qb([]);
      const questionsBuilder = qb([], null, 1);
      const decksBuilder = qb([], null, 1);
      const flashcardsBuilder = qb([], null, 2);
      mock.from.mockReturnValueOnce(attemptsBuilder);
      mock.from.mockReturnValueOnce(practiceBuilder);
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(decksBuilder);
      mock.from.mockReturnValueOnce(flashcardsBuilder);

      const result = await service.getStudentStats(ctx);

      expect(result.success).toBe(true);
      expect(questionsBuilder.is).toHaveBeenCalledWith('organization_id', null);
      expect(decksBuilder.is).toHaveBeenCalledWith('organization_id', null);
      expect(flashcardsBuilder.is).toHaveBeenCalledWith('organization_id', null);
      // A NULL org means "any org" in the RPC, so the personal scope travels as
      // its own flag (#1785).
      expect(mock.rpc).toHaveBeenCalledWith('get_due_breakdown', {
        p_user_id: ctx.userId,
        p_created_by: ctx.userId,
        p_organization_id: undefined,
        p_topic_ids: undefined,
        p_deck_ids: undefined,
        p_personal_only: true,
      });
      expect(expectSuccess(result).totalQuestionsCreated).toBe(1);
      expect(expectSuccess(result).totalDecks).toBe(1);
      expect(expectSuccess(result).totalFlashcards).toBe(2);
      expect(expectSuccess(result).dueToday).toBe(1);
    });

    it('answers a due-count failure instead of reporting zero due (#1815)', async () => {
      // A database fault in the shared practice rule must not become "nothing
      // due": the caller sees the failure, not a fabricated 0.
      mock.rpc.mockResolvedValue({ data: null, error: { message: 'boom', code: 'XX000' } });
      mock.from
        .mockReturnValueOnce(qb([])) // quiz_attempts
        .mockReturnValueOnce(qb([])) // flashcard_practice
        .mockReturnValueOnce(qb([], null, 0)) // questions
        .mockReturnValueOnce(qb([], null, 0)) // flashcard_decks
        .mockReturnValueOnce(qb([], null, 0)); // flashcards

      const result = await service.getStudentStats(ctx);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    });
  });

  describe('getTeacherQuizStats', () => {
    const orgCtx: RequestContext = {
      ...ctx,
      accountType: AccountType.EDUCATOR,
      activeOrgId: 'org-1',
      orgRoleId: 'role-1',
    };
    const item = {
      id: 'Quiz A',
      title: 'Quiz A',
      totalAttempts: 3,
      avgScore: 70,
      avgCompletionRate: 67,
    };

    beforeEach(() => {
      mock.rpc.mockResolvedValue({ data: [item], error: null });
    });

    it('returns an empty list without an active organization and never calls the RPC or a table', async () => {
      const result = await service.getTeacherQuizStats({
        ...orgCtx,
        activeOrgId: null,
        orgRoleId: null,
      });

      expect(expectSuccess(result)).toEqual([]);
      expect(mock.rpc).not.toHaveBeenCalled();
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('returns an empty list when the org membership was not verified', async () => {
      // active_org_id is a client-controlled cookie; withAuth only sets
      // orgRoleId once it confirmed the caller belongs to that org.
      const result = await service.getTeacherQuizStats({ ...orgCtx, orgRoleId: null });

      expect(expectSuccess(result)).toEqual([]);
      expect(mock.rpc).not.toHaveBeenCalled();
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('reads the aggregate with one RPC and returns its items', async () => {
      const result = await service.getTeacherQuizStats(orgCtx);

      expect(mock.rpc).toHaveBeenCalledTimes(1);
      expect(mock.rpc).toHaveBeenCalledWith('get_teacher_quiz_stats', {
        p_organization_id: 'org-1',
      });
      expect(mock.from).not.toHaveBeenCalled();
      expect(expectSuccess(result)).toEqual([item]);
    });

    it.each([null, undefined, { rows: [item] }])(
      'returns an empty list for an invalid RPC payload (%j)',
      async (payload) => {
        mock.rpc.mockResolvedValue({ data: payload, error: null });

        const result = await service.getTeacherQuizStats(orgCtx);

        expect(expectSuccess(result)).toEqual([]);
        expect(mock.from).not.toHaveBeenCalled();
      },
    );

    it('rejects an item whose fields do not match the contract', async () => {
      mock.rpc.mockResolvedValue({
        data: [{ ...item, avgCompletionRate: '67' }],
        error: null,
      });

      const result = await service.getTeacherQuizStats(orgCtx);

      expect(expectSuccess(result)).toEqual([]);
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('maps an RPC database error with toDbFailure and reads no table', async () => {
      mock.rpc.mockResolvedValue({ data: null, error: { message: 'boom', code: 'XX000' } });

      const result = await service.getTeacherQuizStats(orgCtx);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(mock.from).not.toHaveBeenCalled();
    });
  });

  describe('getWeakPoints scope (#1777)', () => {
    it('lists no topic for an assignment whose topic is not readable', async () => {
      mock = mockSupabaseClient();
      const attempts = Array.from({ length: 5 }, () => ({ flashcard_id: 'c1', was_correct: true }));
      mock.from
        .mockReturnValueOnce(qb<unknown[]>(attempts))
        .mockReturnValueOnce(qb<unknown[]>([]))
        .mockReturnValueOnce(qb<unknown[]>([{ flashcard_id: 'c1', topic_id: 't1', topics: null }]));

      const result = await new StatsService(() => Promise.resolve(mock)).getWeakPoints(ctx);

      expectSuccess(result);
      expect(result.data).toEqual({ weakDecks: [], weakTopics: [] });
    });

    it('names only the personal rows of the caller while the scope is personal', async () => {
      mock = mockSupabaseClient();

      await expect(weakPointFilters(mock, ctx)).resolves.toEqual({
        cards: [
          ['created_by', ctx.userId],
          ['organization_id', null],
          ['flashcard_decks.organization_id', null],
        ],
        topics: [
          ['flashcards.created_by', ctx.userId],
          ['topics.organization_id', null],
          ['flashcards.organization_id', null],
        ],
      });
    });

    it('names only the rows of the active organization under an organization', async () => {
      mock = mockSupabaseClient();

      await expect(weakPointFilters(mock, { ...ctx, activeOrgId: 'org-1' })).resolves.toEqual({
        cards: [
          ['organization_id', 'org-1'],
          ['flashcard_decks.organization_id', 'org-1'],
        ],
        topics: [
          ['topics.organization_id', 'org-1'],
          ['flashcards.organization_id', 'org-1'],
        ],
      });
    });
  });
});
