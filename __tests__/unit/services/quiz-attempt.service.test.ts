import { AccountType, type RequestContext } from '@studiq/authz';
import { QuizAttemptService } from '@studiq/server/services/quiz-attempt.service';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { firstCall } from '#test/mocks/recorded';
import { readQuestionKeys } from '@studiq/server/lib/question-keys';
import { recordExposure } from '@studiq/server/lib/exposure-ledger';
import { sealFor } from '@studiq/server/lib/question-seal';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@studiq/server/types/database';
import {
  readAttemptQuestions,
  type QuestionSnapshot,
} from '@studiq/server/lib/assignment-snapshot';

type AttemptRef = { id: string; assignment_id: string | null };

/**
 * The answer key is read through the service-role seam (#1170), not through the caller's
 * client. Unit tests set which option ids are correct per question; a question left out has
 * no correct option.
 */
const questionKeys = vi.hoisted(() => new Map<string, string[]>());
const questionAcceptedAnswers = vi.hoisted(() => new Map<string, string[]>());
vi.mock('@studiq/server/lib/question-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-keys')>()),
  readQuestionKeys: vi.fn((ids: readonly string[]) => {
    const keys = new Map<
      string,
      {
        explanation: string | null;
        correctOptionIds: string[];
        acceptedAnswers: string[];
      }
    >();
    for (const id of ids) {
      keys.set(id, {
        explanation: `explanation-${id}`,
        correctOptionIds: questionKeys.get(id) ?? [],
        acceptedAnswers: questionAcceptedAnswers.get(id) ?? [],
      });
    }
    return Promise.resolve(keys);
  }),
}));

// Assignment link rows are staff-only at the RLS boundary (slice 2), so the points come from the
// service-role reader; each assignment test states its own points here.
const assignmentPoints = vi.hoisted(() => ({
  points: new Map<string, number>(),
  fail: false,
}));

// The practice-review seal intersects the caller's seal with the ids the attempt was served
// (#1595); the fixture rows below carry those ids so the held branch stays out.

// `readAssignmentSnapshots` also reads with the service role now; each assignment test declares
// the frozen items it serves here.
const assignmentSnapshots = vi.hoisted(() => ({
  rows: [] as Array<[string, QuestionSnapshot]>,
}));

// An assignment attempt is graded against the frozen published key (#1171); the same fixture
// answers it so a test describes the correct option ids once.
vi.mock('@studiq/server/lib/assignment-snapshot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@studiq/server/lib/assignment-snapshot')>();
  return {
    ...actual,
    // Practice attempts keep reading the live item through the injected client; an assignment
    // attempt is served the frozen items declared by the test.
    readAttemptQuestions: vi.fn((supabase: SupabaseClient<Database>, attempt: AttemptRef) =>
      attempt.assignment_id
        ? Promise.resolve({
            success: true as const,
            data: assignmentSnapshots.rows.map(([, snapshot]) => snapshot),
          })
        : actual.readAttemptQuestions(supabase, attempt),
    ),
    readAssignmentSnapshots: vi.fn(() =>
      Promise.resolve({ success: true as const, data: new Map(assignmentSnapshots.rows) }),
    ),
    // The practice-review seal intersects the caller's seal with the ids the attempt was served.
    readServedQuestionIds: vi.fn(() => Promise.reject(new Error('duplicate served read'))),
    readAssignmentPoints: vi.fn(() =>
      Promise.resolve(
        assignmentPoints.fail
          ? { success: false as const, error: 'INTERNAL_SERVER' as const }
          : { success: true as const, data: new Map(assignmentPoints.points) },
      ),
    ),
    readAssignmentSnapshotKeys: vi.fn((assignmentId: string) => {
      const keys = new Map<
        string,
        {
          explanation: string | null;
          correctOptionIds: string[];
          acceptedAnswers: string[];
        }
      >();
      for (const [id, ids] of questionKeys) {
        keys.set(id, {
          explanation: `explanation-${id}-${assignmentId}`,
          correctOptionIds: ids,
          acceptedAnswers: questionAcceptedAnswers.get(id) ?? [],
        });
      }
      return Promise.resolve(keys);
    }),
    // The review reads the same frozen items with their published key (#1171).
    readReviewItems: vi.fn((assignmentId: string) =>
      Promise.resolve({
        success: true as const,
        data: assignmentSnapshots.rows.map(([id, snapshot]) => ({
          questionId: id,
          snapshot,
          key: {
            explanation: `explanation-${id}-${assignmentId}`,
            correctOptionIds: questionKeys.get(id) ?? [],
            acceptedAnswers: questionAcceptedAnswers.get(id) ?? [],
          },
        })),
      }),
    ),
  };
});

// The exposure ledger writes with the service role (#1171, R8); a unit test only needs it to be a
// no-op that succeeds — the rows are asserted against a real database in the integration suite.
vi.mock('@studiq/server/lib/exposure-ledger', () => ({
  recordExposure: vi.fn(() => Promise.resolve({ success: true as const, data: 0 })),
  recordReviewExposure: vi.fn(() => Promise.resolve({ success: true as const, data: 0 })),
}));

// The practice-review seal reads the assignment tables with the service role; these fixtures are
// unheld, and the held notice itself is pinned by the integration suite (#1209).
vi.mock('@studiq/server/lib/question-seal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-seal')>()),
  sealFor: vi.fn(() =>
    Promise.resolve({
      success: true as const,
      data: { ids: new Set<string>(), bankId: new Map(), closesAt: new Map() },
    }),
  ),
}));

// `list` and the held branch of `getById` count the denominator with the service role, so a sealed
// item cannot shrink it (#1209). Both seams share the one mock client the fixtures queue on.
const serviceClient = vi.hoisted(() => ({
  current: null as SupabaseClient<Database> | null,
}));
vi.mock('@studiq/server/lib/supabase/service', () => ({
  createServiceClient: () => {
    if (!serviceClient.current) throw new Error('the service client is not set in this fixture');
    return serviceClient.current;
  },
}));

type QueryResult = { data: unknown; error: unknown };
type QueryChain = {
  select: Mock<(...args: unknown[]) => QueryChain>;
  insert: Mock<(...args: unknown[]) => QueryChain>;
  upsert: Mock<(...args: unknown[]) => QueryChain>;
  update: Mock<(...args: unknown[]) => QueryChain>;
  delete: Mock<(...args: unknown[]) => QueryChain>;
  eq: Mock<(...args: unknown[]) => QueryChain>;
  in: Mock<(...args: unknown[]) => QueryChain>;
  order: Mock<(...args: unknown[]) => QueryChain>;
  limit: Mock<(...args: unknown[]) => QueryChain>;
  range: Mock<(...args: unknown[]) => QueryChain>;
  or: Mock<(...args: unknown[]) => QueryChain>;
  not: Mock<(...args: unknown[]) => QueryChain>;
  neq: Mock<(...args: unknown[]) => QueryChain>;
  is: Mock<(...args: unknown[]) => QueryChain>;
  rpc: Mock<(...args: unknown[]) => QueryChain>;
  single: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  maybeSingle: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  then: Promise<QueryResult>['then'];
  catch: Promise<QueryResult>['catch'];
  finally: Promise<QueryResult>['finally'];
};

/** The serialised attempt detail (`getById` types its payload as `Record<string, unknown>`). */
type AttemptAnswers = Record<
  string,
  {
    selected_answer_id: string | null;
    text_answer: string | null;
    is_correct?: boolean;
    teacher_points?: number;
    teacher_feedback?: string;
  }
>;
type AttemptDetailView = { answers: AttemptAnswers };

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The `list` payload: one row per attempt, with the gradable count the service adds. */
function attemptRows(result: ServiceResult<unknown>): Array<{ gradable_questions: number }> {
  const data = expectSuccess(result);
  if (!Array.isArray(data)) throw new Error('expected an attempt list');
  return data.map((row: unknown) => {
    if (!isRecord(row) || !('gradable_questions' in row)) {
      throw new Error('expected gradable_questions on every attempt row');
    }
    if (typeof row.gradable_questions !== 'number') {
      throw new Error('expected gradable_questions to be a number');
    }
    return { gradable_questions: row.gradable_questions };
  });
}

function isAnswerRow(value: unknown): value is AttemptAnswers[string] {
  return (
    isRecord(value) &&
    'selected_answer_id' in value &&
    (value.selected_answer_id === null || typeof value.selected_answer_id === 'string') &&
    'text_answer' in value &&
    (value.text_answer === null || typeof value.text_answer === 'string')
  );
}

function attemptAnswers(value: unknown): AttemptAnswers {
  if (!isRecord(value)) throw new Error('expected an answers map');
  const answers: AttemptAnswers = {};
  for (const [key, row] of Object.entries(value)) {
    if (!isAnswerRow(row)) throw new Error(`expected an answer row for ${key}`);
    answers[key] = row;
  }
  return answers;
}

/** The `getById` payload, narrowed to the answers map the tests read. */
function attemptDetail(result: ServiceResult<unknown>): AttemptDetailView {
  const data = expectSuccess(result);
  if (!isRecord(data) || !('answers' in data)) {
    throw new Error('expected an answers map on the attempt detail');
  }
  return { answers: attemptAnswers(data.answers) };
}

/** A recorded mock argument, narrowed to the projection string the test asserts on. */
function stringArg(value: unknown): string {
  if (typeof value !== 'string') throw new Error('expected a string argument');
  return value;
}

function qb(data: unknown, error: unknown = null) {
  const result: QueryResult = { data: data ?? null, error };
  const promise = Promise.resolve(result);
  const b: QueryChain = {
    select: vi.fn(() => b),
    insert: vi.fn(() => b),
    upsert: vi.fn(() => b),
    update: vi.fn(() => b),
    delete: vi.fn(() => b),
    eq: vi.fn(() => b),
    in: vi.fn(() => b),
    order: vi.fn(() => b),
    limit: vi.fn(() => b),
    range: vi.fn(() => b),
    or: vi.fn(() => b),
    not: vi.fn(() => b),
    neq: vi.fn(() => b),
    is: vi.fn(() => b),
    rpc: vi.fn(() => b),
    single: vi.fn().mockResolvedValue(result),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  return b;
}

type AttemptQuestionFixture = { id: string; type?: string; options?: string[] };

interface ConcurrencyTracker {
  active: number;
  max: number;
}

/** A query builder whose `then` records how many reads overlap on a shared tracker. */
function trackedQb(data: unknown, tracker: ConcurrencyTracker) {
  const b = qb(data);
  const result: QueryResult = { data: data ?? null, error: null };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the test needs the builder's `then` hook to observe overlap
  b.then = ((
    onFulfilled?: (value: QueryResult) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => {
    tracker.active += 1;
    tracker.max = Math.max(tracker.max, tracker.active);
    return Promise.resolve(result).then((value) => {
      tracker.active -= 1;
      return onFulfilled ? onFulfilled(value) : value;
    }, onRejected);
  }) as QueryChain['then'];
  return b;
}

/** A promise-like result whose `then` records overlap on the same tracker. */
function trackedResult<T>(value: T, tracker: ConcurrencyTracker): Promise<T> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a thenable that reports when a pending read overlaps another
  return {
    then(onFulfilled?: (resolved: T) => unknown, onRejected?: (reason: unknown) => unknown) {
      tracker.active += 1;
      tracker.max = Math.max(tracker.max, tracker.active);
      return Promise.resolve(value).then((resolved) => {
        tracker.active -= 1;
        return onFulfilled ? onFulfilled(resolved) : resolved;
      }, onRejected);
    },
  } as unknown as Promise<T>;
}

/** The atomic submit RPC answers the attempt it completed; `[]` means another submit won (#1064). */
const rpcCompleted = (data: unknown = [{ completed_attempt_id: 'a-1' }]) => ({ data, error: null });

/** What every read of the racing attempt answers, keyed by table. */
function racingReadResult(table: string): QueryResult {
  switch (table) {
    case 'quiz_attempts':
      return { data: { id: 'a-1', assignment_id: null, completed_at: null }, error: null };
    case 'quiz_attempt_questions':
      return {
        data: [
          {
            question_id: 'q-1',
            questions: { type: 'mcq', question_options: [{ id: 'ans-1' }] },
          },
        ],
        error: null,
      };
    case 'questions':
      return { data: [{ id: 'q-1', type: 'mcq' }], error: null };
    case 'question_options':
      return { data: { is_correct: true }, error: null };
    default:
      return { data: null, error: null };
  }
}

/**
 * A client double whose submit call is the arbiter: both requests read the same
 * open attempt, the first transaction completes it and the second re-reads
 * `completed_at` set, so it answers no rows — the interleaving a queue of
 * `mockReturnValueOnce` cannot express. Each call records the attempt and owner
 * it named, because the function's row lock is what serialises them.
 */
function racingClient() {
  const calls: [string, string][] = [];

  const from = vi.fn((table: string) => {
    const read = Promise.resolve(racingReadResult(table));
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    Object.assign(chain, {
      select: vi.fn(self),
      eq: vi.fn(self),
      in: vi.fn(self),
      is: vi.fn(self),
      maybeSingle: vi.fn(() => Promise.resolve(racingReadResult(table))),
      single: vi.fn(() => Promise.resolve(racingReadResult(table))),
      then: read.then.bind(read),
      catch: read.catch.bind(read),
      finally: read.finally.bind(read),
    });
    return chain;
  });

  const rpc = vi.fn((name: string, args: { p_attempt_id: string; p_user_id: string }) => {
    calls.push([args.p_attempt_id, args.p_user_id]);
    // One transaction completes the attempt; the other re-reads it completed.
    return Promise.resolve(calls.length === 1 ? rpcCompleted() : rpcCompleted([]));
  });

  return {
    // The double only implements `from` and `rpc`, the entrypoints the service drives.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial SupabaseClient test double
    client: { from, rpc } as unknown as ReturnType<typeof mockSupabaseClient>,
    calls,
  };
}

/**
 * The attempt snapshot `submit` and `saveDraft` validate the answers against:
 * each row carries the question's type and its option ids alongside the id
 * (#1161), so one query is enough to gate both the question and its value.
 */
const attemptQuestionsQb = (...questions: AttemptQuestionFixture[]) =>
  qb(
    questions.map(({ id, type = 'mcq', options = [] }) => ({
      question_id: id,
      questions: {
        type,
        question_options: options.map((optionId) => ({ id: optionId })),
      },
    })),
  );

/** The service-role insert that stores one checked answer before its verdict is returned. */
const checkedStored = (questionId: string) => qb([{ question_id: questionId }]);

/** Frozen snapshot rows as `readAssignmentSnapshots` reads them (#1171). */
const setAssignmentSnapshot = (...questions: AttemptQuestionFixture[]) => {
  assignmentSnapshots.rows = questions.map(({ id, type = 'mcq', options = [] }) => [
    id,
    {
      id,
      content: `content-${id}`,
      type,
      question_answers: options.map((optionId, index) => ({
        id: optionId,
        content: `option-${optionId}`,
        order_index: index,
        match_group: null,
        match_side: null,
      })),
    },
  ]);
};

/** The two-question snapshot the draft tests share: one mcq, one open. */
const questionsQb = () =>
  attemptQuestionsQb({ id: 'q-1', options: ['ans-1', 'ans-2'] }, { id: 'q-2', type: 'open' });

describe('QuizAttemptService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: QuizAttemptService;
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
    questionKeys.clear();
    questionAcceptedAnswers.clear();
    assignmentPoints.points = new Map();
    assignmentPoints.fail = false;
    assignmentSnapshots.rows = [];
    mock = mockSupabaseClient();
    serviceClient.current = mock;
    service = new QuizAttemptService(() => Promise.resolve(mock));
  });

  describe('list', () => {
    it('returns attempts for user', async () => {
      const attempts = [{ id: 'a-1', user_id: ctx.userId, score: 5 }];
      mock.from.mockReturnValueOnce(qb(attempts));
      mock.from.mockReturnValueOnce(qb([{ attempt_id: 'a-1', questions: { type: 'mcq' } }]));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual([{ ...attempts[0], gradable_questions: 1 }]);
    });

    it('returns INTERNAL_SERVER when query fails', async () => {
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.list(ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('does not look up assignments when the caller has only practice attempts (#374)', async () => {
      mock.from.mockReturnValueOnce(qb([{ id: 'a-1', user_id: ctx.userId, score: 5 }]));
      mock.from.mockReturnValueOnce(qb([{ attempt_id: 'a-1', questions: { type: 'mcq' } }]));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      // Fail closed would be pointless here: there is no assignment flag to read.
      expect(mock.from.mock.calls.map((call: unknown[]) => call[0])).not.toContain(
        'teacher_assignments',
      );
    });

    it('withholds the score of a hidden assignment attempt (#374)', async () => {
      mock.from.mockReturnValueOnce(
        qb([
          {
            id: 'a-1',
            user_id: ctx.userId,
            score: 3,
            assignment_id: 'assignment-hidden',
            is_assignment_attempt: true,
          },
          {
            id: 'a-2',
            user_id: ctx.userId,
            score: 2,
            assignment_id: 'assignment-visible',
            is_assignment_attempt: true,
          },
          {
            id: 'a-3',
            user_id: ctx.userId,
            score: 1,
            assignment_id: null,
            is_assignment_attempt: false,
          },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([{ attempt_id: 'a-1', questions: { type: 'mcq' } }]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'assignment-hidden', show_results: false },
          { id: 'assignment-visible', show_results: true },
        ]),
      );

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual([
        expect.objectContaining({ id: 'a-1', score: null }),
        expect.objectContaining({ id: 'a-2', score: 2 }),
        expect.objectContaining({ id: 'a-3', score: 1 }),
      ]);
    });

    it("withholds a deleted assignment's attempt instead of turning it into practice (#1141)", async () => {
      mock.from.mockReturnValueOnce(
        qb([
          {
            id: 'a-orphan',
            user_id: ctx.userId,
            score: 7,
            assignment_id: null,
            is_assignment_attempt: true,
          },
          {
            id: 'a-practice',
            user_id: ctx.userId,
            score: 2,
            assignment_id: null,
            is_assignment_attempt: false,
          },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([{ attempt_id: 'a-practice', questions: { type: 'mcq' } }]));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      // No assignment row survives, so there is no `show_results` to honour and
      // the orphan's score is withheld; the practice attempt is untouched.
      expect(result.data).toEqual([
        expect.objectContaining({ id: 'a-orphan', score: null }),
        expect.objectContaining({ id: 'a-practice', score: 2 }),
      ]);
    });

    it('fails closed when the assignment lookup fails (#374)', async () => {
      mock.from.mockReturnValueOnce(
        qb([
          {
            id: 'a-1',
            score: 3,
            assignment_id: 'assignment-1',
            is_assignment_attempt: true,
          },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.list(ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    /**
     * #329 — `total_questions` includes `open` questions, which are never
     * auto-graded, so the practice score needs its own denominator.
     */
    it('excludes open questions and treats an attempt with no rows as 0', async () => {
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'a-1', user_id: ctx.userId, score: 2, assignment_id: null },
          { id: 'a-2', user_id: ctx.userId, score: 0, assignment_id: null },
        ]),
      );
      mock.from.mockReturnValueOnce(
        qb([
          { attempt_id: 'a-1', questions: { type: 'mcq' } },
          { attempt_id: 'a-1', questions: { type: 'true_false' } },
          { attempt_id: 'a-1', questions: { type: 'open' } },
          // A missing / RLS-hidden question embed must not count as gradable.
          { attempt_id: 'a-1', questions: null },
        ]),
      );

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual([
        expect.objectContaining({ id: 'a-1', gradable_questions: 2 }),
        expect.objectContaining({ id: 'a-2', gradable_questions: 0 }),
      ]);
    });

    it('splits a long attempt history into one request per 100 ids (#619)', async () => {
      const attempts = Array.from({ length: 101 }, (_, index) => ({
        id: `a-${index}`,
        user_id: ctx.userId,
        score: 1,
        assignment_id: null,
      }));

      mock.from.mockReturnValueOnce(qb(attempts));
      // The helper chunks the `attempt_id` filter so a long history cannot blow
      // the gateway URL limit.
      mock.from.mockReturnValueOnce(qb([{ attempt_id: 'a-0', questions: { type: 'mcq' } }]));
      mock.from.mockReturnValueOnce(qb([{ attempt_id: 'a-100', questions: { type: 'mcq' } }]));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      expect(mock.from).toHaveBeenCalledTimes(3);
      const rows = attemptRows(result);
      expect(rows).toHaveLength(101);
      expect(rows[0]?.gradable_questions).toBe(1);
      expect(rows[100]?.gradable_questions).toBe(1);
      expect(rows[1]?.gradable_questions).toBe(0);
    });

    it('returns INTERNAL_SERVER when the gradable lookup fails', async () => {
      mock.from.mockReturnValueOnce(qb([{ id: 'a-1', user_id: ctx.userId, score: 2 }]));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.list(ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('does not query questions when the caller has no attempts', async () => {
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
      expect(mock.from).toHaveBeenCalledTimes(1);
    });
  });

  describe('checkAnswer', () => {
    it('returns the verdict and accepted spellings for a misspelling', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom', 'house']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(checkedStored('q-spell'));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'dome' },
        },
        ctx,
      );
      const data = expectSuccess(result);

      expect(data.correct).toBe(false);
      expect(data.acceptedAnswers).toEqual(['dom', 'house']);
      expect(data.explanation).toBe('explanation-q-spell');
    });

    it('refuses to check a skipped answer', async () => {
      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', skipped: true },
        },
        ctx,
      );

      expect(result).toEqual({ success: false, error: 'BAD_REQUEST' });
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('refuses to release a key when the quiz did not opt into immediate feedback', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom']);
      mock.from.mockReturnValueOnce(
        qb({ id: 'a-1', assignment_id: null, config: {}, completed_at: null }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'dom' },
        },
        ctx,
      );

      expect(result).toEqual({ success: false, error: 'BAD_REQUEST' });
      expect(vi.mocked(readQuestionKeys)).not.toHaveBeenCalled();
    });

    it('never releases a key for an assignment attempt', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: 'assignment-1',
          is_assignment_attempt: true,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(qb([{ question_id: 'q-1' }]));
      assignmentSnapshots.rows = [
        [
          'q-1',
          {
            id: 'q-1',
            content: 'content-q-1',
            type: 'spelling',
            question_answers: [],
          },
        ],
      ];

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-1', textAnswer: 'dom' },
        },
        ctx,
      );

      expect(result).toEqual({ success: false, error: 'BAD_REQUEST' });
    });

    it('never releases a key for an orphaned assignment attempt (marker without assignment_id)', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          is_assignment_attempt: true,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'dom' },
        },
        ctx,
      );

      expect(result).toEqual({ success: false, error: 'BAD_REQUEST' });
      expect(vi.mocked(readQuestionKeys)).not.toHaveBeenCalled();
    });

    it('records an exposure for a key-carrying check with the student and checked question', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          is_assignment_attempt: false,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(checkedStored('q-spell'));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'dom' },
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(recordExposure).toHaveBeenCalledTimes(1);
      expect(recordExposure).toHaveBeenCalledWith({
        studentId: ctx.userId,
        questionIds: ['q-spell'],
      });
    });

    it('records no exposure when the key carries no artefact', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          is_assignment_attempt: false,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-mcq', options: ['ans-1'] }));
      mock.from.mockReturnValueOnce(checkedStored('q-mcq'));
      vi.mocked(readQuestionKeys).mockResolvedValueOnce(
        new Map([
          [
            'q-mcq',
            {
              explanation: null,
              modelAnswer: null,
              correctOptionIds: [],
              acceptedAnswers: [],
            },
          ],
        ]),
      );

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-mcq', selectedAnswerId: 'ans-1' },
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(recordExposure).not.toHaveBeenCalled();
    });

    it('accepts a correct spelling with different letter case', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(checkedStored('q-spell'));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'DOM' },
        },
        ctx,
      );

      expect(expectSuccess(result).correct).toBe(true);
    });

    it('checks a choice answer against the correct option ids', async () => {
      questionKeys.set('q-mcq', ['ans-1']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-mcq', options: ['ans-1'] }));
      mock.from.mockReturnValueOnce(checkedStored('q-mcq'));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-mcq', selectedAnswerId: 'ans-1' },
        },
        ctx,
      );

      expect(expectSuccess(result).correct).toBe(true);
      expect(expectSuccess(result).correctOptionIds).toEqual(['ans-1']);
    });

    it('returns a self-check model answer for an open question', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-open', type: 'open' }));
      mock.from.mockReturnValueOnce(checkedStored('q-open'));
      vi.mocked(readQuestionKeys).mockResolvedValueOnce(
        new Map([
          [
            'q-open',
            {
              explanation: null,
              modelAnswer: 'model answer for q-open',
              correctOptionIds: [],
              acceptedAnswers: [],
            },
          ],
        ]),
      );

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-open', textAnswer: 'moja odpowiedź' },
        },
        ctx,
      );
      const data = expectSuccess(result);

      expect(data.correct).toBeNull();
      expect(data.correctOptionIds).toEqual([]);
      expect(data.modelAnswer).toBe('model answer for q-open');
    });

    it('does not return correct option ids for a spelling question', async () => {
      questionKeys.set('q-spell', ['ans-1', 'ans-2']);
      questionAcceptedAnswers.set('q-spell', ['dom']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(checkedStored('q-spell'));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'dom' },
        },
        ctx,
      );
      const data = expectSuccess(result);

      expect(data.correct).toBe(true);
      expect(data.correctOptionIds).toEqual([]);
    });

    it('does not return correct option ids for an open question', async () => {
      questionKeys.set('q-open', ['ans-1']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-open', type: 'open' }));
      mock.from.mockReturnValueOnce(checkedStored('q-open'));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-open', textAnswer: 'moja odpowiedź' },
        },
        ctx,
      );
      const data = expectSuccess(result);

      expect(data.correctOptionIds).toEqual([]);
    });

    it('stores the checked answer before releasing the key', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom']);
      const stored = qb([{ question_id: 'q-spell' }]);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(stored);

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: ' dom ' },
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(mock.from).toHaveBeenCalledWith('quiz_attempt_checked_answers');
      expect(stored.upsert).toHaveBeenCalledWith(
        {
          attempt_id: 'a-1',
          question_id: 'q-spell',
          selected_option_id: null,
          text_answer: 'dom',
        },
        { onConflict: 'attempt_id,question_id', ignoreDuplicates: true },
      );
    });

    it('stores a checked choice answer as its selected option id', async () => {
      questionKeys.set('q-mcq', ['ans-1']);
      const stored = qb([{ question_id: 'q-mcq' }]);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-mcq', options: ['ans-1'] }));
      mock.from.mockReturnValueOnce(stored);

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-mcq', selectedAnswerId: 'ans-1' },
        },
        ctx,
      );

      expect(expectSuccess(result).correct).toBe(true);
      expect(stored.upsert).toHaveBeenCalledWith(
        {
          attempt_id: 'a-1',
          question_id: 'q-mcq',
          selected_option_id: 'ans-1',
          text_answer: null,
        },
        { onConflict: 'attempt_id,question_id', ignoreDuplicates: true },
      );
    });

    it('refuses a second check with a different answer and releases no new key', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom']);
      const existing = qb({ selected_option_id: null, text_answer: 'dom' });
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(existing);

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'house' },
        },
        ctx,
      );

      expect(result).toEqual({ success: false, error: 'CONFLICT' });
      expect(existing.eq).toHaveBeenCalledWith('attempt_id', 'a-1');
      expect(existing.eq).toHaveBeenCalledWith('question_id', 'q-spell');
      expect(vi.mocked(readQuestionKeys)).not.toHaveBeenCalled();
      expect(recordExposure).not.toHaveBeenCalled();
    });

    it('fails closed when the conflicting checked answer cannot be read back', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'dom' },
        },
        ctx,
      );

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    });

    it('accepts a repeated check with the same stored answer', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          assignment_id: null,
          config: { feedbackMode: 'immediate' },
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb({ selected_option_id: null, text_answer: 'dom' }));

      const result = await service.checkAnswer(
        {
          attemptId: 'a-1',
          answer: { questionId: 'q-spell', textAnswer: 'dom' },
        },
        ctx,
      );

      expect(expectSuccess(result).correct).toBe(true);
    });
  });

  describe('getById', () => {
    it('returns attempt with questions and answers', async () => {
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: '2026-10-24T10:00:00.000Z' };
      questionKeys.set('q-1', ['ans-1']);
      const attemptQuestions = [
        {
          order_index: 0,
          question_id: 'q-1',
          questions: { id: 'q-1', question_answers: [{ id: 'ans-1' }] },
        },
      ];
      const answers = [
        {
          question_id: 'q-1',
          selected_option_id: 'ans-1',
          text_answer: null,
          is_correct: true,
          teacher_points: null,
          teacher_feedback: null,
        },
      ];

      const answersBuilder = qb(answers);
      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb(attemptQuestions));
      mock.from.mockReturnValueOnce(answersBuilder);

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).questions).toBeDefined();
      expect(expectSuccess(result).answers).toBeDefined();
      expect(answersBuilder.eq).toHaveBeenCalledWith('attempt_id', 'a-1');
    });

    it('returns NOT_FOUND when attempt does not exist', async () => {
      mock.from.mockReturnValueOnce(qb(null, null));

      const result = await service.getById('nonexistent', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('projects only take-page columns while the attempt is in progress (#331)', async () => {
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: null };
      const questionsBuilder = qb([
        {
          order_index: 0,
          question_id: 'q-1',
          questions: { id: 'q-1', question_answers: [{ id: 'ans-1' }] },
        },
      ]);

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      const projection = stringArg(firstCall(questionsBuilder.select)[0]);
      expect(projection).not.toContain('*');
      expect(projection).not.toContain('is_correct');
      expect(projection).not.toContain('explanation');
      expect(projection).not.toContain('search_vector');
      expect(projection).toContain(
        'question_answers:question_options(id, content, order_index, match_group, match_side)',
      );
      expect(questionsBuilder.eq).toHaveBeenCalledWith('attempt_id', 'a-1');
      expect(questionsBuilder.order).toHaveBeenCalledWith('order_index', { ascending: true });
      // The key reader is not consulted before submission.
      expect(questionKeys.size).toBe(0);
      expect(expectSuccess(result).questions).toEqual([
        { id: 'q-1', question_answers: [{ id: 'ans-1' }] },
      ]);
    });

    it('adds the answer key once the attempt is completed (#331)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: '2026-10-24T10:00:00.000Z',
      };
      questionKeys.set('q-1', ['ans-1']);
      const questionsBuilder = qb([
        {
          order_index: 0,
          question_id: 'q-1',
          questions: { id: 'q-1', question_answers: [{ id: 'ans-1' }, { id: 'ans-2' }] },
        },
      ]);

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(questionsBuilder);
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      // The projection stays reader-safe; the key is added from the service-role reader, for
      // the ids of this attempt's own questions.
      const projection = stringArg(firstCall(questionsBuilder.select)[0]);
      expect(projection).not.toContain('is_correct');
      expect(expectSuccess(result).questions).toEqual([
        {
          id: 'q-1',
          explanation: 'explanation-q-1',
          model_answer: null,
          question_answers: [
            { id: 'ans-1', is_correct: true },
            { id: 'ans-2', is_correct: false },
          ],
        },
      ]);
    });

    it('omits is_correct from the answers map while the attempt is in progress (#331)', async () => {
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: null };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb([]));
      // Graded rows cannot appear before submission — only the draft is served.
      mock.from.mockReturnValueOnce(
        qb([
          {
            question_id: 'q-1',
            selected_option_id: 'ans-1',
            text_answer: null,
            is_correct: true,
          },
        ]),
      );

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).answers).toEqual({});
    });

    it('serves the saved draft as `answers` for an in-progress attempt (#349)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: null,
        draft_answers: {
          'q-1': { selected_answer_id: 'ans-1', text_answer: null },
          'q-2': { selected_answer_id: null, text_answer: 'Wisła' },
        },
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-1',
            questions: { id: 'q-1', question_answers: [{ id: 'ans-1' }] },
          },
          {
            order_index: 1,
            question_id: 'q-2',
            questions: { id: 'q-2', type: 'open', question_answers: [] },
          },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      const data = attemptDetail(result);
      expect(data.answers).toEqual({
        'q-1': { selected_answer_id: 'ans-1', text_answer: null },
        'q-2': { selected_answer_id: null, text_answer: 'Wisła' },
      });
      expect(data.answers['q-1']).not.toHaveProperty('is_correct');
      // The raw column must never be serialised.
      expect(data).not.toHaveProperty('draft_answers');
    });

    it('drops anything but the student selection out of a tampered draft (#331)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: null,
        draft_answers: {
          'q-1': { selected_answer_id: 'ans-1', text_answer: null, is_correct: true },
          'q-2': 'not-an-object',
          'q-3': null,
        },
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-1',
            questions: { id: 'q-1', question_answers: [{ id: 'ans-1' }] },
          },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      const data = attemptDetail(result);
      expect(data.answers).toEqual({
        'q-1': { selected_answer_id: 'ans-1', text_answer: null },
      });
      expect(data.answers['q-1']).not.toHaveProperty('is_correct');
    });

    it('ignores the draft once the attempt is completed (#349)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: '2026-10-24T10:00:00.000Z',
        draft_answers: { 'q-1': { selected_answer_id: 'stale', text_answer: null } },
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-1',
            questions: { id: 'q-1', question_answers: [{ id: 'ans-1' }] },
          },
        ]),
      );
      mock.from.mockReturnValueOnce(
        qb([
          {
            question_id: 'q-1',
            selected_option_id: 'ans-1',
            text_answer: null,
            is_correct: true,
          },
        ]),
      );

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).answers).toEqual({
        'q-1': { selected_answer_id: 'ans-1', text_answer: null, is_correct: true },
      });
    });

    it('keeps is_correct in the answers map for a completed attempt (#331)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: '2026-10-24T10:00:00.000Z',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-1',
            questions: { id: 'q-1', question_answers: [{ id: 'ans-1' }] },
          },
        ]),
      );
      mock.from.mockReturnValueOnce(
        qb([
          {
            question_id: 'q-1',
            selected_option_id: 'ans-1',
            text_answer: null,
            is_correct: true,
          },
        ]),
      );

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(attemptDetail(result).answers['q-1']?.is_correct).toBe(true);
    });

    it('includes teacher grading in the answers map for a completed attempt (#175)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        assignment_id: 'assignment-1',
        completed_at: '2026-10-24T10:00:00.000Z',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      // The review exists only after the close (R5): the fixture is a closed run.
      mock.from.mockReturnValueOnce(
        qb({ id: 'assignment-1', show_results: true, deadline: '2020-01-01T00:00:00.000Z' }),
      );
      setAssignmentSnapshot({ id: 'q-open', type: 'open' });
      mock.from.mockReturnValueOnce(
        qb([
          {
            question_id: 'q-open',
            selected_option_id: null,
            text_answer: 'Rozbiory',
            is_correct: false,
            teacher_points: 2,
            teacher_feedback: 'Dobrze, ale brakuje liberum veto.',
          },
        ]),
      );

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(attemptDetail(result).answers['q-open']).toEqual({
        selected_answer_id: null,
        text_answer: 'Rozbiory',
        is_correct: false,
        teacher_points: 2,
        teacher_feedback: 'Dobrze, ale brakuje liberum veto.',
      });
    });

    it('refuses the review of a completed attempt when show_results is off (#374)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        assignment_id: 'assignment-1',
        completed_at: '2026-10-24T10:00:00.000Z',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb([{ id: 'assignment-1', show_results: false }]));

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      // No answer key / graded rows may even be loaded.
      expect(mock.from.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        'quiz_attempts',
        'teacher_assignments',
      ]);
    });

    it('fails closed when the assignment row is missing (#374)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        assignment_id: 'assignment-1',
        completed_at: '2026-10-24T10:00:00.000Z',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
    });

    it('refuses the review of a completed attempt until the assessment closes (R5)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        assignment_id: 'assignment-1',
        completed_at: '2026-10-24T10:00:00.000Z',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(
        qb({
          id: 'assignment-1',
          status: 'published',
          show_results: true,
          deadline: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      );

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('REVIEW_LOCKED');
    });

    it('keeps resuming a running assignment attempt without reading show_results (#374)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        assignment_id: 'assignment-1',
        completed_at: null,
        draft_answers: { 'q-1': { selected_answer_id: 'ans-1', text_answer: null } },
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      setAssignmentSnapshot({ id: 'q-1', options: ['ans-1', 'ans-2'] });
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([])); // saved photos

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).answers).toEqual({
        'q-1': { selected_answer_id: 'ans-1', text_answer: null },
      });
      expect(mock.from).not.toHaveBeenCalledWith('teacher_assignments');
    });

    it('serves the saved photos of a running assignment attempt, per question (#1544)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        assignment_id: 'assignment-1',
        completed_at: null,
      };
      const images = qb([
        { question_id: 'q-1', image_url: 'https://x/1.png' },
        { question_id: 'q-2', image_url: 'https://x/2.png' },
        { question_id: 'q-1', image_url: 'https://x/3.png' },
        { question_id: null, image_url: 'https://x/orphan.png' },
      ]);

      mock.from.mockReturnValueOnce(qb(attempt));
      setAssignmentSnapshot({ id: 'q-1', options: [] });
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(images);

      const result = await service.getById('a-1', ctx);

      expect(expectSuccess(result).images).toEqual({
        'q-1': ['https://x/1.png', 'https://x/3.png'],
        'q-2': ['https://x/2.png'],
      });
      expect(mock.from).toHaveBeenCalledWith('assignment_answer_images');
      // Only this attempt's rows: the attempt read before it proved whose it is.
      expect(images.eq).toHaveBeenCalledWith('attempt_id', 'a-1');
    });

    it('withholds the accepted spellings of a running spelling question', async () => {
      mock.from.mockReturnValueOnce(
        qb({ id: 'a-1', user_id: ctx.userId, assignment_id: null, completed_at: null }),
      );
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-spell',
            questions: {
              id: 'q-spell',
              type: 'spelling',
              question_answers: [{ id: 'o-1', content: 'dom' }],
            },
          },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);
      const data = expectSuccess(result);

      expect(data.questions).toEqual([
        expect.objectContaining({ type: 'spelling', question_answers: [] }),
      ]);
    });

    it('reads no photos for a practice attempt (#1544)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-1',
            questions: { id: 'q-1', question_answers: [] },
          },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);

      expect(expectSuccess(result).images).toEqual({});
      expect(mock.from).not.toHaveBeenCalledWith('assignment_answer_images');
    });

    it('restores checked answers and their verdict while an immediate-feedback attempt runs', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom', 'house']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          user_id: ctx.userId,
          assignment_id: null,
          completed_at: null,
          config: { feedbackMode: 'immediate' },
          draft_answers: {},
        }),
      );
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-spell',
            questions: {
              id: 'q-spell',
              type: 'spelling',
              question_answers: [{ id: 'o-1', content: 'dom' }],
            },
          },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));
      const checkedRows = qb([
        { question_id: 'q-spell', selected_option_id: null, text_answer: 'dom' },
      ]);
      mock.from.mockReturnValueOnce(checkedRows);

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(checkedRows.eq).toHaveBeenCalledWith('attempt_id', 'a-1');
      expect(expectSuccess(result).checkedAnswers).toEqual({
        'q-spell': {
          questionId: 'q-spell',
          correct: true,
          correctOptionIds: [],
          acceptedAnswers: ['dom', 'house'],
          explanation: 'explanation-q-spell',
          modelAnswer: null,
        },
      });
      expect(attemptDetail(result).answers).toEqual({
        'q-spell': { selected_answer_id: null, text_answer: 'dom' },
      });
      expect(recordExposure).toHaveBeenCalledWith({
        studentId: ctx.userId,
        questionIds: ['q-spell'],
      });
    });

    it('does not restore a checked answer whose question this read hides', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          user_id: ctx.userId,
          assignment_id: null,
          completed_at: null,
          config: { feedbackMode: 'immediate' },
          draft_answers: {},
        }),
      );
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(
        qb([{ question_id: 'q-held', selected_option_id: null, text_answer: 'dom' }]),
      );

      const result = await service.getById('a-1', ctx);

      expect(expectSuccess(result).checkedAnswers).toBeUndefined();
      expect(expectSuccess(result).answers).toEqual({});
      expect(recordExposure).not.toHaveBeenCalled();
    });

    it('reads the practice questions and served ids in one query and reports a hidden item as held', async () => {
      vi.mocked(sealFor).mockResolvedValueOnce({
        success: true,
        data: {
          ids: new Set(['q-hidden']),
          bankId: new Map([['q-hidden', 'bank-1']]),
          closesAt: new Map([['q-hidden', null]]),
        },
      });
      mock.from.mockReturnValueOnce(
        qb({ id: 'a-1', user_id: ctx.userId, assignment_id: null, completed_at: null }),
      );
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-1',
            questions: { id: 'q-1', question_answers: [] },
          },
          { order_index: 1, question_id: 'q-hidden', questions: null },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);
      const data = expectSuccess(result);

      expect(data.questions).toEqual([{ id: 'q-1', question_answers: [] }]);
      expect(data.heldCount).toBe(1);
      expect(data.heldUntil).toBeNull();
      // The served id came from the same read as the rendered questions.
      const questionReads = mock.from.mock.calls.filter(
        (call: unknown[]) => call[0] === 'quiz_attempt_questions',
      );
      expect(questionReads).toHaveLength(1);
    });

    it('maps a practice question read failure to INTERNAL_SERVER', async () => {
      mock.from.mockReturnValueOnce(
        qb({ id: 'a-1', user_id: ctx.userId, assignment_id: null, completed_at: null }),
      );
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    });

    it('maps a stored answers read failure to INTERNAL_SERVER', async () => {
      mock.from.mockReturnValueOnce(
        qb({ id: 'a-1', user_id: ctx.userId, assignment_id: null, completed_at: null }),
      );
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.getById('a-1', ctx);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    });

    it('returns the question-read failure before an answers read rejection', async () => {
      const rejecting = qb(null);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a rejecting thenable answers the stored-answers query
      rejecting.then = ((
        onFulfilled?: (value: QueryResult) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) =>
        Promise.reject(new Error('answers read failed')).then(
          onFulfilled,
          onRejected,
        )) as QueryChain['then'];
      mock.from.mockReturnValueOnce(
        qb({ id: 'a-1', user_id: ctx.userId, assignment_id: null, completed_at: null }),
      );
      mock.from.mockReturnValueOnce(qb(null, { code: '23505', message: 'duplicate' }));
      mock.from.mockReturnValueOnce(rejecting);

      const result = await service.getById('a-1', ctx);

      expect(result).toEqual({ success: false, error: 'CONFLICT' });
    });

    it('starts the practice question and stored-answer reads concurrently', async () => {
      const tracker: ConcurrencyTracker = { active: 0, max: 0 };
      mock.from.mockReturnValueOnce(
        qb({ id: 'a-1', user_id: ctx.userId, assignment_id: null, completed_at: null }),
      );
      mock.from.mockReturnValueOnce(
        trackedQb(
          [
            {
              order_index: 0,
              question_id: 'q-1',
              questions: { id: 'q-1', question_answers: [] },
            },
          ],
          tracker,
        ),
      );
      mock.from.mockReturnValueOnce(trackedQb([], tracker));

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(tracker.max).toBe(2);
    });

    it('starts the assignment question and stored-answer reads concurrently', async () => {
      const tracker: ConcurrencyTracker = { active: 0, max: 0 };
      vi.mocked(readAttemptQuestions).mockReturnValueOnce(
        trackedResult({ success: true as const, data: [] as QuestionSnapshot[] }, tracker),
      );
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          user_id: ctx.userId,
          assignment_id: 'assignment-1',
          completed_at: null,
        }),
      );
      mock.from.mockReturnValueOnce(trackedQb([], tracker));
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getById('a-1', ctx);

      expect(result.success).toBe(true);
      expect(tracker.max).toBe(2);
    });
  });

  describe('readAttemptQuestions practice branch', () => {
    it('returns the live questions from the shared practice read', async () => {
      mock.from.mockReturnValueOnce(
        qb([
          {
            order_index: 0,
            question_id: 'q-1',
            questions: { id: 'q-1', question_answers: [] },
          },
        ]),
      );

      const result = await readAttemptQuestions(mock, { id: 'a-1', assignment_id: null });

      expect(expectSuccess(result)).toEqual([{ id: 'q-1', question_answers: [] }]);
    });

    it('returns the read failure unchanged', async () => {
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await readAttemptQuestions(mock, { id: 'a-1', assignment_id: null });

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    });
  });

  describe('submit', () => {
    it('submits answers and returns score', async () => {
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: null };
      questionKeys.set('q-1', ['ans-1']);

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-1', options: ['ans-1', 'ans-2'] }));
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(1);
      // Practice quizzes must not look up assignment points.
      expect(mock.from).not.toHaveBeenCalledWith('assignment_questions');
      // The sheet and the completion are one call, so a failed insert can never
      // leave the attempt completed without its answers (#1064).
      expect(mock.rpc).toHaveBeenCalledWith('submit_quiz_attempt', {
        p_attempt_id: 'a-1',
        p_user_id: ctx.userId,
        p_score: 1,
        p_answers: [
          {
            question_id: 'q-1',
            question_type: 'mcq',
            selected_option_id: 'ans-1',
            text_answer: null,
            is_correct: true,
          },
        ],
      });
    });

    it('counts a practice-quiz question once even when it produced several answer rows', async () => {
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: null };
      questionKeys.set('q-1', ['ans-1', 'ans-2']);

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-1', options: ['ans-1', 'ans-2'] }));
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-1', selectedAnswerId: 'ans-2' },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(1);
      expect(mock.from).not.toHaveBeenCalledWith('assignment_questions');
    });

    it('stores an open answer as text and does not auto-score it', async () => {
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: null };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-open', type: 'open' }));
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [
            {
              questionId: 'q-open',
              textAnswer: '  Rozbiory, słaba władza centralna, liberum veto.  ',
            },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      // R16: an open item is ungraded, so a sheet of open items has no score at all.
      expect(expectSuccess(result).score).toBeNull();
      expect(mock.rpc).toHaveBeenCalledWith('submit_quiz_attempt', {
        p_attempt_id: 'a-1',
        p_user_id: ctx.userId,
        p_score: 0,
        p_answers: [
          {
            question_id: 'q-open',
            question_type: 'open',
            selected_option_id: null,
            text_answer: 'Rozbiory, słaba władza centralna, liberum veto.',
            is_correct: false,
          },
        ],
      });
      // No option lookup is performed for an open question.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('awards assignment points instead of counting correct answers (#167)', async () => {
      questionKeys.set('q-1', ['ans-1']);
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: null,
        assignment_id: 'assignment-1',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb([{ question_id: 'q-1' }]));
      setAssignmentSnapshot({ id: 'q-1', options: ['ans-1', 'ans-2'] });
      mock.from.mockReturnValueOnce(qb({ deadline: null, show_results: true })); // teacher_assignments
      assignmentPoints.points = new Map([['q-1', 2]]);
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(2);
    });

    it('withholds the score of a hidden assignment after submission (#374)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: null,
        assignment_id: 'assignment-1',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb([{ question_id: 'q-1' }]));
      setAssignmentSnapshot({ id: 'q-1', options: ['ans-1', 'ans-2'] });
      mock.from.mockReturnValueOnce(qb({ deadline: null, show_results: false }));
      assignmentPoints.points = new Map([['q-1', 2]]);
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }] },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBeNull();
      // The attempt itself is still scored and stored.
      expect(expectSuccess(result).totalQuestions).toBe(1);
    });

    it('withholds the score when the assignment row is missing (#374)', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: null,
        assignment_id: 'assignment-1',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb([{ question_id: 'q-1' }]));
      setAssignmentSnapshot({ id: 'q-1', options: ['ans-1', 'ans-2'] });
      mock.from.mockReturnValueOnce(qb(null));
      assignmentPoints.points = new Map([['q-1', 2]]);
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }] },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBeNull();
    });

    it('awards a question once even when it produced several answer rows', async () => {
      questionKeys.set('q-1', ['ans-1', 'ans-2']);
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: null,
        assignment_id: 'assignment-1',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb([{ question_id: 'q-1' }]));
      setAssignmentSnapshot({ id: 'q-1', options: ['ans-1', 'ans-2'] });
      mock.from.mockReturnValueOnce(qb({ deadline: null, show_results: true }));
      assignmentPoints.points = new Map([['q-1', 2]]);
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-1', selectedAnswerId: 'ans-2' },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(2);
    });

    it('returns INTERNAL_SERVER when assignment points cannot be loaded', async () => {
      const attempt = {
        id: 'a-1',
        user_id: ctx.userId,
        completed_at: null,
        assignment_id: 'assignment-1',
      };

      mock.from.mockReturnValueOnce(qb(attempt));
      mock.from.mockReturnValueOnce(qb([{ question_id: 'q-1' }]));
      setAssignmentSnapshot({ id: 'q-1', options: ['ans-1', 'ans-2'] });
      mock.from.mockReturnValueOnce(qb({ deadline: null, show_results: true }));
      assignmentPoints.fail = true;

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('returns NOT_FOUND when attempt does not exist', async () => {
      mock.from.mockReturnValueOnce(qb(null, null));

      const result = await service.submit({ attemptId: 'nonexistent', answers: [] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('returns BAD_REQUEST when attempt already completed', async () => {
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: '2024-01-01' };
      mock.from.mockReturnValueOnce(qb(attempt));

      const result = await service.submit({ attemptId: 'a-1', answers: [] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
    });

    it('rejects an answer for a question outside the attempt and writes nothing (#1065)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }, { id: 'q-2', options: ['ans-2'] }),
      );

      const result = await service.submit(
        {
          attemptId: 'a-1',
          // q-1 belongs to the attempt; the stranger must sink the whole payload.
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-stranger', selectedAnswerId: 'ans-2' },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      // The 422 names the offending entry, like the schema-level errors do.
      if (!result.success) {
        expect(result.details).toEqual([
          {
            code: 'custom',
            path: ['answers', 1, 'questionId'],
            message: 'VALIDATION_INVALID_INPUT',
          },
        ]);
      }
      // No score lookup, no completion, no answer rows: the payload is refused whole.
      expect(mock.from.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        'quiz_attempts',
        'quiz_attempt_questions',
      ]);
    });

    it('rejects a payload longer than the attempt, not a fixed cap (#1065)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }, { id: 'q-2', options: ['ans-2'] }),
      );

      const result = await service.submit(
        {
          attemptId: 'a-1',
          // Three distinct questions is more than this attempt can contain, even
          // though it is far below the parser bound.
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-2', selectedAnswerId: 'ans-2' },
            { questionId: 'q-3', selectedAnswerId: 'ans-3' },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details).toEqual([
          { code: 'custom', path: ['answers'], message: 'VALIDATION_INVALID_TOO_MANY' },
        ]);
      }
    });

    it('rejects an option that belongs to another question and writes nothing (#1161)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }, { id: 'q-2', options: ['ans-2'] }),
      );
      // The exploit path, stubbed: without the value gate this option id is
      // scored as correct and the attempt completes.

      const result = await service.submit(
        {
          attemptId: 'a-1',
          // `ans-2` is the correct option of q-2; sending it under q-1 used to
          // score the answer because the lookup saw only the option id.
          answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-2' }],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details).toEqual([
          {
            code: 'custom',
            path: ['answers', 0, 'selectedAnswerId'],
            message: 'VALIDATION_INVALID_INPUT',
          },
        ]);
      }
      // No option lookup, no scoring, no completion, no rows.
      expect(mock.from.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        'quiz_attempts',
        'quiz_attempt_questions',
      ]);
    });

    it('rejects an option id sent for an open question (#1161)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-open', type: 'open' }));

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-open', selectedAnswerId: 'ans-1' }],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details).toEqual([
          {
            code: 'custom',
            path: ['answers', 0, 'selectedAnswerId'],
            message: 'VALIDATION_INVALID_INPUT',
          },
        ]);
      }
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('rejects an option id that still sits on the open question itself (#1161)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      // Editing an mcq question to `open` keeps its old option rows (the update
      // only replaces them when answers are sent), so the type has to refuse
      // them and not only the option's question id.
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb({ id: 'q-open', type: 'open', options: ['ans-1'] }),
      );

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-open', selectedAnswerId: 'ans-1' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details).toEqual([
          {
            code: 'custom',
            path: ['answers', 0, 'selectedAnswerId'],
            message: 'VALIDATION_INVALID_INPUT',
          },
        ]);
      }
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('rejects free text sent for a choice question (#1161)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }));

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', textAnswer: 'Wisła' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details).toEqual([
          {
            code: 'custom',
            path: ['answers', 0, 'textAnswer'],
            message: 'VALIDATION_INVALID_INPUT',
          },
        ]);
      }
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('fails closed for an entry with no value that bypassed the schema (#1161)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }));

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details).toEqual([
          { code: 'custom', path: ['answers', 0], message: 'VALIDATION_REQUIRED' },
        ]);
      }
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('does not store or score an explicitly skipped answer (#1161)', async () => {
      questionKeys.set('q-1', ['ans-1']);
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }, { id: 'q-2', type: 'open' }),
      );
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-2', skipped: true },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(1);
      // The skipped question is still one of the attempt's questions.
      expect(expectSuccess(result).totalQuestions).toBe(2);
      // Exactly one row: a skip is stored as nothing.
      expect(mock.rpc).toHaveBeenCalledWith('submit_quiz_attempt', {
        p_attempt_id: 'a-1',
        p_user_id: ctx.userId,
        p_score: 1,
        p_answers: [expect.objectContaining({ question_id: 'q-1', selected_option_id: 'ans-1' })],
      });
    });

    it('scores mcq, true_false and open answers as before and feeds the key reader question ids (#1161)', async () => {
      questionKeys.set('q-mcq', ['ans-1']);

      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb(
          { id: 'q-mcq', options: ['ans-1', 'ans-2'] },
          { id: 'q-tf', type: 'true_false', options: ['ans-3', 'ans-4'] },
          { id: 'q-open', type: 'open' },
        ),
      );
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-mcq', selectedAnswerId: 'ans-1' },
            { questionId: 'q-tf', selectedAnswerId: 'ans-3' },
            { questionId: 'q-open', textAnswer: 'Wisła' },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(1);
      // The key is read for the attempt's own question ids, never for an option id or any
      // other value from the request.
      expect(vi.mocked(readQuestionKeys)).toHaveBeenCalledWith(['q-mcq', 'q-tf', 'q-open']);
      expect(mock.rpc).toHaveBeenCalledWith('submit_quiz_attempt', {
        p_attempt_id: 'a-1',
        p_user_id: ctx.userId,
        p_score: 1,
        p_answers: [
          expect.objectContaining({
            question_id: 'q-mcq',
            question_type: 'mcq',
            selected_option_id: 'ans-1',
            is_correct: true,
          }),
          expect.objectContaining({
            question_id: 'q-tf',
            question_type: 'true_false',
            selected_option_id: 'ans-3',
            is_correct: false,
          }),
          expect.objectContaining({
            question_id: 'q-open',
            question_type: 'open',
            selected_option_id: null,
            text_answer: 'Wisła',
            is_correct: false,
          }),
        ],
      });
    });

    it('grades a spelling answer against accepted spellings and stores it as text', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom', 'house']);
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-spell', textAnswer: '  HOUSE ' }],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(1);
      expect(mock.rpc).toHaveBeenCalledWith('submit_quiz_attempt', {
        p_attempt_id: 'a-1',
        p_user_id: ctx.userId,
        p_score: 1,
        p_answers: [
          {
            question_id: 'q-spell',
            question_type: 'spelling',
            selected_option_id: null,
            text_answer: 'HOUSE',
            is_correct: true,
          },
        ],
      });
    });

    it('marks a misspelling wrong, including a missing diacritic', async () => {
      questionAcceptedAnswers.set('q-spell', ['żółć']);
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-spell', textAnswer: 'zolc' }],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(0);
      expect(mock.rpc).toHaveBeenCalledWith(
        'submit_quiz_attempt',
        expect.objectContaining({
          p_answers: [
            expect.objectContaining({
              question_id: 'q-spell',
              question_type: 'spelling',
              text_answer: 'zolc',
              is_correct: false,
            }),
          ],
        }),
      );
    });

    it('submits an attempt with more than 100 questions (#1065)', async () => {
      const questionIds = Array.from({ length: 101 }, (_, index) => `q-${index}`);

      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb(...questionIds.map((id, index) => ({ id, options: [`ans-${index}`] }))),
      );
      questionIds.forEach((id, index) => {
        questionKeys.set(id, [`ans-${index}`]);
      });
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: questionIds.map((questionId, index) => ({
            questionId,
            selectedAnswerId: `ans-${index}`,
          })),
        },
        ctx,
      );

      expect(result.success).toBe(true);
      // Every question is correct and each is counted once.
      expect(expectSuccess(result).score).toBe(101);
      // One row per question: the whole payload survives the parser bound.
      expect(mock.rpc).toHaveBeenCalledWith('submit_quiz_attempt', {
        p_attempt_id: 'a-1',
        p_user_id: ctx.userId,
        p_score: 101,
        p_answers: questionIds.map((questionId, index) => ({
          question_id: questionId,
          question_type: 'mcq',
          selected_option_id: `ans-${index}`,
          text_answer: null,
          is_correct: true,
        })),
      });
    });

    it('returns INTERNAL_SERVER when the attempt questions cannot be loaded (#1065)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.submit({ attemptId: 'a-1', answers: [] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('clears the draft in the same call that completes the attempt (#349)', async () => {
      questionKeys.set('q-1', ['ans-1']);
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: null };
      const attemptQb = qb(attempt);

      mock.from.mockReturnValueOnce(attemptQb);
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-1', options: ['ans-1', 'ans-2'] }));
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }] },
        ctx,
      );

      expect(result.success).toBe(true);
      // The service never writes the attempt itself: the completion (score, the
      // cleared draft and `completed_at`) is part of the same transaction as the
      // answer rows, so it cannot land without them (#1064).
      expect(attemptQb.update).not.toHaveBeenCalled();
      expect(mock.rpc).toHaveBeenCalledWith(
        'submit_quiz_attempt',
        expect.objectContaining({ p_attempt_id: 'a-1', p_score: 1 }),
      );
    });

    it('returns the DB failure and writes no completion when the sheet cannot be stored (#1064)', async () => {
      const attempt = { id: 'a-1', user_id: ctx.userId, completed_at: null };
      const attemptQb = qb(attempt);

      mock.from.mockReturnValueOnce(attemptQb);
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }));
      mock.rpc.mockResolvedValueOnce({
        data: null,
        error: { code: '23514', message: 'forced failure' },
      });

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
      // The failed transaction took the completion with it, and the service has
      // no second write that could stamp `completed_at` on its own.
      expect(attemptQb.update).not.toHaveBeenCalled();
    });

    it('accepts an immediate-feedback submit that matches every checked answer', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          user_id: ctx.userId,
          completed_at: null,
          config: { feedbackMode: 'immediate' },
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(
        qb([{ question_id: 'q-spell', selected_option_id: null, text_answer: 'dom' }]),
      );
      mock.rpc.mockResolvedValueOnce(rpcCompleted());

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-spell', textAnswer: ' dom ' }],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).score).toBe(1);
      expect(mock.rpc).toHaveBeenCalledOnce();
    });

    it('refuses a submit that changes a checked answer', async () => {
      questionAcceptedAnswers.set('q-spell', ['dom']);
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          user_id: ctx.userId,
          completed_at: null,
          config: { feedbackMode: 'immediate' },
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-spell', type: 'spelling' }));
      mock.from.mockReturnValueOnce(
        qb([{ question_id: 'q-spell', selected_option_id: null, text_answer: 'dom' }]),
      );

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-spell', textAnswer: 'house' }],
        },
        ctx,
      );

      expect(result).toEqual({
        success: false,
        error: 'UNPROCESSABLE_ENTITY',
        details: [{ code: 'custom', path: ['answers', 0], message: 'VALIDATION_INVALID_INPUT' }],
      });
      expect(vi.mocked(readQuestionKeys)).not.toHaveBeenCalled();
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('refuses a submit that changes a checked choice answer', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          user_id: ctx.userId,
          completed_at: null,
          config: { feedbackMode: 'immediate' },
        }),
      );
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb({ id: 'q-mcq', options: ['ans-1', 'ans-2'] }),
      );
      mock.from.mockReturnValueOnce(
        qb([{ question_id: 'q-mcq', selected_option_id: 'ans-1', text_answer: null }]),
      );

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-mcq', selectedAnswerId: 'ans-2' }],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('refuses a submit that omits a checked question', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          user_id: ctx.userId,
          completed_at: null,
          config: { feedbackMode: 'immediate' },
        }),
      );
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }, { id: 'q-2', options: ['ans-2'] }),
      );
      mock.from.mockReturnValueOnce(
        qb([{ question_id: 'q-1', selected_option_id: 'ans-1', text_answer: null }]),
      );

      const result = await service.submit(
        {
          attemptId: 'a-1',
          answers: [{ questionId: 'q-2', selectedAnswerId: 'ans-2' }],
        },
        ctx,
      );

      expect(result).toEqual({
        success: false,
        error: 'UNPROCESSABLE_ENTITY',
        details: [{ code: 'custom', path: ['answers'], message: 'VALIDATION_INVALID_INPUT' }],
      });
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('refuses a skipped submit for a checked question', async () => {
      mock.from.mockReturnValueOnce(
        qb({
          id: 'a-1',
          user_id: ctx.userId,
          completed_at: null,
          config: { feedbackMode: 'immediate' },
        }),
      );
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }));
      mock.from.mockReturnValueOnce(
        qb([{ question_id: 'q-1', selected_option_id: 'ans-1', text_answer: null }]),
      );

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', skipped: true }] },
        ctx,
      );

      expect(result).toEqual({
        success: false,
        error: 'UNPROCESSABLE_ENTITY',
        details: [{ code: 'custom', path: ['answers', 0], message: 'VALIDATION_INVALID_INPUT' }],
      });
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('answers the losing submit of a race like a re-submit (#1066)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', user_id: ctx.userId, completed_at: null }));
      mock.from.mockReturnValueOnce(attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }));
      // Another request completed the attempt between the gate and this call.
      mock.rpc.mockResolvedValueOnce(rpcCompleted([]));

      const result = await service.submit(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
      // Nothing but the one write happened: the loser cannot store a sheet.
      expect(mock.from).not.toHaveBeenCalledWith('student_answers');
    });

    it('lets exactly one of two concurrent submits complete the attempt (#1066)', async () => {
      const { client, calls } = racingClient();
      const racing = new QuizAttemptService(() => Promise.resolve(client));

      const [first, second] = await Promise.all([
        racing.submit(
          { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }] },
          ctx,
        ),
        racing.submit(
          { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }] },
          ctx,
        ),
      ]);

      const outcomes = [first, second].map((result) => (result.success ? 'ok' : result.error));
      expect(outcomes.toSorted()).toEqual(['BAD_REQUEST', 'ok']);
      // Both requests passed the gate, so the one write is the only arbiter: the
      // transaction that lost re-reads `completed_at` set and answers no rows,
      // exactly like a later re-submit. Both calls name the same attempt and its
      // owner, which is what the function's `FOR UPDATE` serialises on.
      expect(calls).toHaveLength(2);
      for (const [attemptId, userId] of calls) {
        expect(attemptId).toBe('a-1');
        expect(userId).toBe(ctx.userId);
      }
    });
  });

  describe('saveDraft (#349)', () => {
    it('stores the normalised draft map and reports the saved count', async () => {
      const updateQb = qb(null);

      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(questionsQb());
      mock.from.mockReturnValueOnce(updateQb);

      const result = await service.saveDraft(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-2', textAnswer: '  Wisła  ' },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).saved).toBe(2);
      expect(updateQb.update).toHaveBeenCalledWith({
        draft_answers: {
          'q-1': { selected_answer_id: 'ans-1', text_answer: null },
          'q-2': { selected_answer_id: null, text_answer: 'Wisła' },
        },
      });
      // A late autosave must never revive a submitted attempt.
      expect(updateQb.is).toHaveBeenCalledWith('completed_at', null);
      expect(updateQb.eq).toHaveBeenCalledWith('user_id', ctx.userId);
    });

    it('replaces the whole draft, so a cleared answer disappears', async () => {
      const updateQb = qb(null);

      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(questionsQb());
      mock.from.mockReturnValueOnce(updateQb);

      await service.saveDraft({ attemptId: 'a-1', answers: [] }, ctx);

      expect(updateQb.update).toHaveBeenCalledWith({ draft_answers: {} });
    });

    it('keeps the last value when a question is sent twice', async () => {
      const updateQb = qb(null);

      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(questionsQb());
      mock.from.mockReturnValueOnce(updateQb);

      await service.saveDraft(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-1', selectedAnswerId: 'ans-2' },
          ],
        },
        ctx,
      );

      expect(updateQb.update).toHaveBeenCalledWith({
        draft_answers: { 'q-1': { selected_answer_id: 'ans-2', text_answer: null } },
      });
    });

    it('saves a draft for an assignment with more than 100 questions (#1065)', async () => {
      const updateQb = qb(null);
      const questionIds = Array.from({ length: 101 }, (_, index) => `q-${index}`);

      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb(...questionIds.map((id, index) => ({ id, options: [`ans-${index}`] }))),
      );
      mock.from.mockReturnValueOnce(updateQb);

      const result = await service.saveDraft(
        {
          attemptId: 'a-1',
          answers: questionIds.map((questionId, index) => ({
            questionId,
            selectedAnswerId: `ans-${index}`,
          })),
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).saved).toBe(101);
    });

    it('rejects a draft longer than the attempt, not a fixed cap (#1065)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(questionsQb());

      const result = await service.saveDraft(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-2', selectedAnswerId: 'ans-2' },
            { questionId: 'q-stranger', selectedAnswerId: 'ans-3' },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details).toEqual([
          { code: 'custom', path: ['answers'], message: 'VALIDATION_INVALID_TOO_MANY' },
        ]);
      }
    });

    it('returns NOT_FOUND for a foreign or missing attempt', async () => {
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.saveDraft({ attemptId: 'a-1', answers: [] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('returns BAD_REQUEST when the attempt is already submitted', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: '2026-10-24T10:00:00.000Z' }));

      const result = await service.saveDraft({ attemptId: 'a-1', answers: [] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
    });

    it('returns UNPROCESSABLE_ENTITY when a question is not part of the attempt', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(questionsQb());

      const result = await service.saveDraft(
        { attemptId: 'a-1', answers: [{ questionId: 'q-stranger', selectedAnswerId: 'ans-1' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('rejects an option that belongs to another question and writes no draft (#1161)', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(
        attemptQuestionsQb({ id: 'q-1', options: ['ans-1'] }, { id: 'q-2', options: ['ans-2'] }),
      );
      // The exploit path, stubbed: without the value gate this draft is stored.
      mock.from.mockReturnValueOnce(qb(null)); // attempt update

      const result = await service.saveDraft(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-2' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details).toEqual([
          {
            code: 'custom',
            path: ['answers', 0, 'selectedAnswerId'],
            message: 'VALIDATION_INVALID_INPUT',
          },
        ]);
      }
      // Only the two reads ran: the refused payload never reached the update.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('keeps the last value when a question is sent twice, and a later skip clears it (#1161)', async () => {
      const updateQb = qb(null);

      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(questionsQb());
      mock.from.mockReturnValueOnce(updateQb);

      const result = await service.saveDraft(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-1', selectedAnswerId: 'ans-2' },
            { questionId: 'q-1', skipped: true },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).saved).toBe(0);
      expect(updateQb.update).toHaveBeenCalledWith({ draft_answers: {} });
    });

    it('leaves an explicitly skipped answer out of the draft (#1161)', async () => {
      const updateQb = qb(null);

      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(questionsQb());
      mock.from.mockReturnValueOnce(updateQb);

      const result = await service.saveDraft(
        {
          attemptId: 'a-1',
          answers: [
            { questionId: 'q-1', selectedAnswerId: 'ans-1' },
            { questionId: 'q-2', skipped: true },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result).saved).toBe(1);
      // A cleared answer disappears instead of leaving a phantom key.
      expect(updateQb.update).toHaveBeenCalledWith({
        draft_answers: { 'q-1': { selected_answer_id: 'ans-1', text_answer: null } },
      });
    });

    it('returns INTERNAL_SERVER when the draft update fails', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(questionsQb());
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.saveDraft(
        { attemptId: 'a-1', answers: [{ questionId: 'q-1', selectedAnswerId: 'ans-1' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('returns INTERNAL_SERVER when the attempt questions cannot be loaded', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'a-1', completed_at: null }));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.saveDraft({ attemptId: 'a-1', answers: [] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });
});
