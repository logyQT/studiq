import { AccountType, type RequestContext } from '@studiq/authz';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { FlashcardPracticeService } from '@studiq/server/services/flashcard-practice.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { firstCall } from '#test/mocks/recorded';

vi.mock('@studiq/server/lib/authz', () => ({
  buildQueryFilter: vi.fn().mockReturnValue({}),
  accessibleFilter: vi.fn().mockResolvedValue({}),
  Permission: { FLASHCARD_READ: 'flashcard.read' as const },
}));

const ctx: RequestContext = {
  userId: 'test-user-id',
  accountType: AccountType.STUDENT,
  traceId: 't',
  url: 'http://localhost',
  method: 'POST',
  activeOrgId: null,
  orgRoleId: null,
  groupIds: [],
  permissionScopes: {},
};

const defaultSettings = {
  learning_steps: [1, 10],
  leech_threshold: 8,
  new_cards_per_day: 20,
  new_cards_introduced: 0,
  daily_reset_date: new Date().toISOString().split('T')[0],
};

const defaultSettingsRow = { data: defaultSettings, error: null };

type QueryResult = { data?: unknown; error: unknown; count?: number };

type QueryChain = {
  select: Mock<(...args: unknown[]) => QueryChain>;
  eq: Mock<(...args: unknown[]) => QueryChain>;
  in: Mock<(...args: unknown[]) => QueryChain>;
  is: Mock<(...args: unknown[]) => QueryChain>;
  or: Mock<(...args: unknown[]) => QueryChain>;
  order: Mock<(...args: unknown[]) => QueryChain>;
  limit: Mock<(...args: unknown[]) => QueryChain>;
  gt: Mock<(...args: unknown[]) => QueryChain>;
  range: Mock<(...args: unknown[]) => QueryChain>;
  filter: Mock<(...args: unknown[]) => QueryChain>;
  not: Mock<(...args: unknown[]) => QueryChain>;
  single: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  maybeSingle: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  insert: Mock<(...args: unknown[]) => QueryChain>;
  upsert: Mock<(...args: unknown[]) => QueryChain>;
  update: Mock<(...args: unknown[]) => QueryChain>;
  delete: Mock<(...args: unknown[]) => QueryChain>;
  then: Promise<QueryResult>['then'];
};

/** The narrow chain the load-balancing lookup uses: `eq`/`gte` chain, `lt` resolves. */
type LookupChain = {
  eq: Mock<(...args: unknown[]) => LookupChain>;
  gte: Mock<(...args: unknown[]) => LookupChain>;
  lt: Mock<(...args: unknown[]) => Promise<QueryResult>>;
};

/** Creates a mock Supabase chain where all intermediate methods return the chain,
 *  terminal methods (single, maybeSingle) resolve with `terminal`,
 *  and the chain itself is thenable for `await query` patterns. */
function chain(terminal: QueryResult = { data: null, error: null }) {
  const promise = Promise.resolve(terminal);
  const c: QueryChain = {
    select: vi.fn(() => c),
    eq: vi.fn(() => c),
    in: vi.fn(() => c),
    is: vi.fn(() => c),
    or: vi.fn(() => c),
    order: vi.fn(() => c),
    limit: vi.fn(() => c),
    gt: vi.fn(() => c),
    range: vi.fn(() => c),
    filter: vi.fn(() => c),
    not: vi.fn(() => c),
    single: vi.fn().mockResolvedValue(terminal),
    maybeSingle: vi.fn().mockResolvedValue(terminal),
    insert: vi.fn(() => c),
    upsert: vi.fn(() => c),
    update: vi.fn(() => c),
    delete: vi.fn(() => c),
    then: promise.then.bind(promise),
  };
  return c;
}

function settingsChain(settings: unknown = defaultSettings) {
  const c = chain({ data: settings, error: null });
  c.update = vi.fn(() => c);
  return c;
}

/**
 * The service answers `ServiceResult<unknown>`; these helpers narrow the payload
 * the test reads, failing loudly when the real shape drifts.
 */
type CardPage = { items: Array<{ id: string } & Record<string, unknown>> };

type PracticeLogPayload = {
  practice: Record<string, unknown> | null;
  reviewState: (Record<string, unknown> & { repetitions: number; interval_days: number }) | null;
};

type BatchPayload = {
  success: boolean;
  results: Array<{ flashcardId: string; isLeech: boolean }>;
};

/** What `log`/`batch` write into `flashcard_review_state`. */
type PracticeUpsertPayload = {
  flashcard_id?: string;
  learning_state?: string;
  learning_step?: number;
  interval_days?: number;
  interval_unit?: string;
  easiness_factor?: number;
};

type DueBreakdown = {
  total: number;
  byTopic: Record<string, number>;
  byDeck: Record<string, number>;
};

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPracticeLogPayload(value: unknown): value is PracticeLogPayload {
  return isRecord(value) && 'practice' in value && 'reviewState' in value;
}

function logPayload(result: ServiceResult<unknown>): PracticeLogPayload {
  const data = expectSuccess(result);
  if (!isPracticeLogPayload(data)) throw new Error('expected the practice log payload');
  return data;
}

function isBatchPayload(value: unknown): value is BatchPayload {
  return isRecord(value) && 'results' in value && Array.isArray(value.results);
}

function batchPayload(result: ServiceResult<unknown>): BatchPayload {
  const data = expectSuccess(result);
  if (!isBatchPayload(data)) throw new Error('expected the batch payload');
  return data;
}

function isDueBreakdown(value: unknown): value is DueBreakdown {
  return (
    isRecord(value) &&
    'total' in value &&
    typeof value.total === 'number' &&
    'byTopic' in value &&
    isRecord(value.byTopic) &&
    'byDeck' in value &&
    isRecord(value.byDeck)
  );
}

function breakdownOf(result: ServiceResult<unknown>): DueBreakdown {
  const data = expectSuccess(result);
  if (!isDueBreakdown(data)) throw new Error('expected the due breakdown payload');
  return data;
}

function dueCount(result: ServiceResult<unknown>): number {
  const data = expectSuccess(result);
  if (!isRecord(data) || !('count' in data) || typeof data.count !== 'number') {
    throw new Error('expected a due count payload');
  }
  return data.count;
}

function isCardPage(value: unknown): value is CardPage {
  return isRecord(value) && 'items' in value && Array.isArray(value.items);
}

function cardPage(result: ServiceResult<unknown>): CardPage {
  const data = expectSuccess(result);
  if (!isCardPage(data)) throw new Error('expected a card page payload');
  return data;
}

async function mockAccessibleFilter(filter: Record<string, unknown>) {
  const { accessibleFilter } = await import('@studiq/server/lib/authz');
  vi.mocked(accessibleFilter).mockResolvedValueOnce(filter);
}

/** `pickLoadBalancedDate` is private; the load-balancing tests exercise it directly. */
interface PickLoadBalancedDate {
  pickLoadBalancedDate(ctx: RequestContext, baseDate: Date, fuzzRangeDays: number): Promise<Date>;
}

function hasPickLoadBalancedDate(target: object): target is PickLoadBalancedDate {
  return 'pickLoadBalancedDate' in target && typeof target.pickLoadBalancedDate === 'function';
}

function lbChain(rows: Array<{ next_review_at: string }>): LookupChain {
  const c: LookupChain = {
    eq: vi.fn(() => c),
    gte: vi.fn(() => c),
    lt: vi.fn().mockResolvedValue({ data: rows, error: null }),
  };
  return c;
}

/**
 * A `flashcards` chain whose `maybeSingle()` answers only a card in
 * `readableIds` — the readability predicate `loadVisible` applies (#1785).
 */
function readableCardsChain(readableIds: readonly string[]) {
  const terminal: QueryResult = { data: null, error: null };
  const c = chain(terminal);
  let requested: string | null = null;
  c.eq = vi.fn((column: unknown, value: unknown) => {
    if (column === 'id' && typeof value === 'string') requested = value;
    return c;
  });
  c.maybeSingle = vi.fn(() =>
    Promise.resolve({
      data: requested !== null && readableIds.includes(requested) ? { id: requested } : null,
      error: null,
    }),
  );
  return c;
}

/** A `flashcards` read the database refuses: a fault, not an unreadable card (#1805). */
function failingCardsChain() {
  return chain({ data: null, error: { code: '08006', message: 'connection failure' } });
}

function cardStatsItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'fc-1',
    front: 'F',
    back: 'B',
    createdAt: '2026-01-01T00:00:00Z',
    state: 'new',
    totalAttempts: 0,
    correctRate: 0,
    lastPracticedAt: null,
    easinessFactor: null,
    intervalValue: null,
    intervalUnit: null,
    nextReviewAt: null,
    repetitions: null,
    isLeech: false,
    suspended: false,
    leechStage: 0,
    leechRestUntil: null,
    learningStep: null,
    mistakeCount: 0,
    ...overrides,
  };
}

describe('FlashcardPracticeService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  const service = new FlashcardPracticeService(() => Promise.resolve(mock));

  /** `pickLoadBalancedDate` is private; the load-balancing tests exercise it directly. */
  function pickLoadBalancedDate(baseDate: Date, fuzzRangeDays: number): Promise<Date> {
    const target: object = service;
    if (!hasPickLoadBalancedDate(target)) throw new Error('pickLoadBalancedDate is missing');
    return target.pickLoadBalancedDate(ctx, baseDate, fuzzRangeDays);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
  });

  function setupMocks(practiceResult: unknown, existingState: unknown, upsertResult: unknown) {
    const maybeSingleMock = vi.fn().mockResolvedValue({ data: existingState, error: null });
    const getStateEq2Mock = vi.fn().mockReturnValue({ maybeSingle: maybeSingleMock });
    const getStateEq1Mock = vi.fn().mockReturnValue({ eq: getStateEq2Mock });
    const loadBalanceChain: LookupChain = {
      eq: vi.fn(() => loadBalanceChain),
      gte: vi.fn(() => loadBalanceChain),
      lt: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    const getStateSelectMock = vi.fn((columns: string) =>
      columns === 'next_review_at' ? loadBalanceChain : { eq: getStateEq1Mock },
    );

    const upsertSingleMock = vi.fn().mockResolvedValue(upsertResult);
    const upsertSelectMock = vi.fn().mockReturnValue({ single: upsertSingleMock });
    const upsertMock = vi
      .fn<(payload: PracticeUpsertPayload) => unknown>()
      .mockReturnValue({ select: upsertSelectMock });

    const practiceSingleMock = vi.fn().mockResolvedValue(practiceResult);
    const practiceSelectMock = vi.fn().mockReturnValue({ single: practiceSingleMock });
    const insertMock = vi.fn().mockReturnValue({ select: practiceSelectMock });

    mock.from.mockImplementation((table: string) => {
      if (table === 'flashcards') return chain({ data: { id: 'fc-1' }, error: null });
      if (table === 'flashcard_practice') return { insert: insertMock };
      if (table === 'flashcard_review_state')
        return { select: getStateSelectMock, upsert: upsertMock };
      if (table === 'user_study_settings')
        return {
          select: vi.fn().mockReturnValue({
            eq: vi
              .fn()
              .mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue(defaultSettingsRow) }),
          }),
          update: vi
            .fn()
            .mockReturnValue({ eq: vi.fn().mockResolvedValue({ data: null, error: null }) }),
        };
      return chain();
    });
    return { insertMock, upsertMock };
  }

  /**
   * `batch()` writes, plus the readable card set its per-item guard reads.
   */
  function setupBatchMocks(
    insertResults: Array<{ error: unknown }>,
    upsertResults: Array<{ data: unknown; error: unknown }>,
    readableIds: readonly string[],
  ) {
    let insertCall = 0;
    const practiceInsert = vi.fn().mockImplementation(() => {
      const res = insertResults[insertCall];
      insertCall++;
      return res;
    });

    let upsertCall = 0;
    const upsertSingleMock = vi.fn().mockImplementation(() => {
      const res = upsertResults[upsertCall];
      upsertCall++;
      return Promise.resolve(res);
    });
    const upsertSelectMock = vi.fn().mockReturnValue({ single: upsertSingleMock });
    const upsertMock = vi
      .fn<(payload: PracticeUpsertPayload) => unknown>()
      .mockReturnValue({ select: upsertSelectMock });

    const maybeSingleMock = vi.fn().mockResolvedValue({ data: null, error: null });
    const eq2Mock = vi.fn().mockReturnValue({ maybeSingle: maybeSingleMock });
    const eq1Mock = vi.fn().mockReturnValue({ eq: eq2Mock });
    const reviewSelectMock = vi.fn().mockReturnValue({ eq: eq1Mock });

    // The new-card bump writes `new_cards_introduced`; a dropped item must not
    // reach it, so the update payloads are recorded (#1785).
    const settings = settingsChain();
    const settingsUpdates: Array<Record<string, unknown>> = [];
    settings.update = vi.fn((payload: Record<string, unknown>) => {
      settingsUpdates.push(payload);
      return settings;
    });

    mock.from.mockImplementation((table: string) => {
      if (table === 'flashcards') return readableCardsChain(readableIds);
      if (table === 'flashcard_practice') return { insert: practiceInsert };
      if (table === 'flashcard_review_state')
        return { select: reviewSelectMock, upsert: upsertMock };
      if (table === 'user_study_settings') {
        return { select: vi.fn(() => settings), update: settings.update };
      }
      return chain();
    });
    return { practiceInsert, upsertMock, settingsUpdates };
  }

  describe('log', () => {
    it('inserts practice record and returns it with review state', async () => {
      const mockPractice = {
        id: 'p-1',
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        was_correct: true,
      };
      const mockReviewState = {
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        easiness_factor: 2.6,
        interval_days: 1,
        repetitions: 1,
        next_review_at: new Date().toISOString(),
        last_reviewed_at: new Date().toISOString(),
        last_quality: 4,
      };

      setupMocks({ data: mockPractice, error: null }, null, { data: mockReviewState, error: null });

      const result = await service.log('fc-1', true, ctx);

      expect(result.success).toBe(true);
      expect(logPayload(result).practice).toEqual(mockPractice);
      expect(logPayload(result).reviewState).toEqual(mockReviewState);
    });

    it('inserts practice record with optional fields', async () => {
      const mockPractice = {
        id: 'p-1',
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        was_correct: true,
        response_time_ms: 1500,
        confidence_level: 4,
        session_id: 'session-1',
      };
      const mockReviewState = {
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        easiness_factor: 2.5,
        interval_days: 1,
        repetitions: 1,
      };

      const { insertMock } = setupMocks({ data: mockPractice, error: null }, null, {
        data: mockReviewState,
        error: null,
      });

      const result = await service.log('fc-1', true, ctx, 1500, 4, 'session-1');

      expect(result.success).toBe(true);
      expect(logPayload(result).practice).toEqual(mockPractice);
      expect(logPayload(result).reviewState).toEqual(mockReviewState);
      expect(insertMock).toHaveBeenCalledWith({
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        was_correct: true,
        response_time_ms: 1500,
        confidence_level: 4,
        session_id: 'session-1',
      });
    });

    it('returns error on insert failure', async () => {
      const practiceSingleMock = vi
        .fn()
        .mockResolvedValue({ data: null, error: { message: 'DB error', code: 'PGRST116' } });
      const practiceSelectMock = vi.fn().mockReturnValue({ single: practiceSingleMock });
      const insertMock = vi.fn().mockReturnValue({ select: practiceSelectMock });

      mock.from.mockImplementation((table: string) => {
        if (table === 'flashcards') return chain({ data: { id: 'fc-1' }, error: null });
        return { insert: insertMock };
      });

      const result = await service.log('fc-1', true, ctx);

      expect(result.success).toBe(false);
    });

    it('uses existing review state when available', async () => {
      const mockPractice = {
        id: 'p-1',
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        was_correct: true,
      };
      const existingState = {
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        easiness_factor: 2.5,
        interval_days: 6,
        repetitions: 1,
        learning_state: 'review',
        next_review_at: new Date().toISOString(),
      };
      const updatedState = {
        ...existingState,
        easiness_factor: 2.6,
        interval_days: 20,
        repetitions: 2,
      };

      setupMocks({ data: mockPractice, error: null }, existingState, {
        data: updatedState,
        error: null,
      });

      const result = await service.log('fc-1', true, ctx, undefined, 4);

      expect(result.success).toBe(true);
      expect(logPayload(result).practice).toEqual(mockPractice);
      expect(logPayload(result).reviewState?.repetitions).toBe(2);
      expect(logPayload(result).reviewState?.interval_days).toBe(20);
    });

    it('maps confidenceLevel 3 (Good) on a new card to step 1, 10 min and EF 2.36', async () => {
      const mockPractice = {
        id: 'p-1',
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        was_correct: true,
      };

      const { upsertMock } = setupMocks({ data: mockPractice, error: null }, null, {
        data: { ...mockPractice, learning_state: 'learning', learning_step: 1 },
        error: null,
      });

      const result = await service.log('fc-1', true, ctx, undefined, 3);

      expect(result.success).toBe(true);
      const payload = firstCall(upsertMock)[0];
      expect(payload.learning_state).toBe('learning');
      expect(payload.learning_step).toBe(1);
      expect(payload.interval_days).toBe(10);
      expect(payload.interval_unit).toBe('minutes');
      expect(payload.easiness_factor).toBe(2.36);
    });

    it('maps confidenceLevel 1 (Again) on a new card to step 0, 1 min and EF 1.7', async () => {
      const mockPractice = {
        id: 'p-1',
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        was_correct: false,
      };

      const { upsertMock } = setupMocks({ data: mockPractice, error: null }, null, {
        data: { ...mockPractice, learning_state: 'learning', learning_step: 0 },
        error: null,
      });

      const result = await service.log('fc-1', false, ctx, undefined, 1);

      expect(result.success).toBe(true);
      const payload = firstCall(upsertMock)[0];
      expect(payload.learning_state).toBe('learning');
      expect(payload.learning_step).toBe(0);
      expect(payload.interval_days).toBe(1);
      expect(payload.interval_unit).toBe('minutes');
      expect(payload.easiness_factor).toBe(1.7);
    });

    it('maps a review card rated Easy to a day-based interval unit', async () => {
      const mockPractice = {
        id: 'p-1',
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        was_correct: true,
      };
      const existingState = {
        user_id: ctx.userId,
        flashcard_id: 'fc-1',
        easiness_factor: 2.5,
        interval_days: 6,
        interval_unit: 'days',
        repetitions: 1,
        learning_state: 'review',
        learning_step: 0,
        sm2_lapse_count: 0,
        is_leech: false,
      };

      const upsertSingleMock = vi.fn().mockResolvedValue({
        data: { ...existingState, learning_state: 'review' },
        error: null,
      });
      const upsertMock = vi
        .fn<(payload: PracticeUpsertPayload) => unknown>()
        .mockReturnValue({ select: vi.fn().mockReturnValue({ single: upsertSingleMock }) });

      // Load-balancing reads `next_review_at`; the review-state lookup uses `select('*')`.
      const loadBalanceChain: LookupChain = {
        eq: vi.fn(() => loadBalanceChain),
        gte: vi.fn(() => loadBalanceChain),
        lt: vi.fn().mockResolvedValue({ data: [], error: null }),
      };
      const lookupChain = chain({ data: existingState, error: null });

      mock.from.mockImplementation((table: string) => {
        if (table === 'flashcards') return chain({ data: { id: 'fc-1' }, error: null });
        if (table === 'flashcard_practice')
          return {
            insert: vi.fn().mockReturnValue({
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({ data: mockPractice, error: null }),
              }),
            }),
          };
        if (table === 'user_study_settings')
          return {
            select: vi.fn().mockReturnValue({
              eq: vi
                .fn()
                .mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue(defaultSettingsRow) }),
            }),
          };
        if (table === 'flashcard_review_state')
          return {
            select: vi.fn((columns: string) =>
              columns === 'next_review_at' ? loadBalanceChain : lookupChain,
            ),
            upsert: upsertMock,
          };
        return chain();
      });

      const result = await service.log('fc-1', true, ctx, undefined, 4);

      expect(result.success).toBe(true);
      const payload = firstCall(upsertMock)[0];
      expect(payload.learning_state).toBe('review');
      expect(payload.interval_unit).toBe('days');
      expect(payload.interval_days).toBe(20);
    });

    it('refuses a card outside the active scope without writing (#1785)', async () => {
      // Every table answers the unguarded path, so only the assertion — not a
      // missing mock — can fail when the guard goes away.
      mock.from.mockImplementation((table: string) => {
        if (table === 'flashcards') return chain({ data: null, error: null });
        if (table === 'flashcard_practice')
          return chain({ data: { id: 'p-1', flashcard_id: 'fc-org' }, error: null });
        if (table === 'flashcard_review_state')
          return chain({ data: { flashcard_id: 'fc-org', repetitions: 1 }, error: null });
        if (table === 'user_study_settings') return chain({ data: defaultSettings, error: null });
        return chain({ data: null, error: null });
      });

      const result = await service.log('fc-org', true, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(mock.from).toHaveBeenCalledWith('flashcards');
    });

    it('answers a card read fault with a server error and writes nothing (#1805)', async () => {
      // The practice insert and the schedule write would both succeed, so only
      // the fault check can keep them out.
      mock.from.mockImplementation((table: string) =>
        table === 'flashcards' ? failingCardsChain() : chain({ data: { id: 'p-1' }, error: null }),
      );

      const result = await service.log('fc-1', true, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(mock.from).not.toHaveBeenCalledWith('flashcard_practice');
    });

    it('writes nothing in cram mode (#617)', async () => {
      const result = await service.log(
        'fc-1',
        true,
        ctx,
        undefined,
        3,
        '00000000-0000-4000-8000-000000000001',
        'cram',
      );

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ practice: null, reviewState: null });
      expect(mock.from).not.toHaveBeenCalled();
    });
  });

  describe('getStatsForFlashcard (#1785, #1865)', () => {
    it('refuses a card outside the active scope', async () => {
      mock.from.mockImplementation((table: string) =>
        table === 'flashcards' ? chain({ data: null, error: null }) : chain(),
      );

      const result = await service.getStatsForFlashcard('fc-org', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(mock.rpc).not.toHaveBeenCalled();
      expect(mock.from).not.toHaveBeenCalledWith('flashcard_practice');
    });

    it('computes the per-card stats from the aggregate RPC above 1,000 attempts', async () => {
      const state = { user_id: ctx.userId, flashcard_id: 'fc-1', repetitions: 1 };
      mock.from.mockImplementation((table: string) =>
        table === 'flashcards'
          ? chain({ data: { id: 'fc-1' }, error: null })
          : chain({ data: state, error: null }),
      );
      mock.rpc.mockResolvedValueOnce({
        data: { totalAttempts: 1050, correctAttempts: 700, responseTimeMsSum: 2_100_000 },
        error: null,
      });

      const result = await service.getStatsForFlashcard('fc-1', ctx);

      expect(mock.rpc).toHaveBeenCalledWith('get_flashcard_practice_aggregate', {
        p_flashcard_id: 'fc-1',
      });
      expect(mock.from).not.toHaveBeenCalledWith('flashcard_practice');
      expect(expectSuccess(result)).toEqual({
        totalAttempts: 1050,
        correctRate: 67,
        averageResponseTimeMs: 2000,
        mistakeCount: 350,
        reviewState: state,
      });
    });

    it('answers zero stats for a card with no attempts', async () => {
      mock.from.mockImplementation((table: string) =>
        table === 'flashcards'
          ? chain({ data: { id: 'fc-1' }, error: null })
          : chain({ data: null, error: null }),
      );
      mock.rpc.mockResolvedValueOnce({
        data: { totalAttempts: 0, correctAttempts: 0, responseTimeMsSum: 0 },
        error: null,
      });

      const result = await service.getStatsForFlashcard('fc-1', ctx);

      expect(expectSuccess(result)).toEqual({
        totalAttempts: 0,
        correctRate: 0,
        averageResponseTimeMs: 0,
        mistakeCount: 0,
        reviewState: null,
      });
    });

    it('falls back to zero stats when the aggregate payload does not parse', async () => {
      mock.from.mockImplementation((table: string) =>
        table === 'flashcards'
          ? chain({ data: { id: 'fc-1' }, error: null })
          : chain({ data: null, error: null }),
      );
      mock.rpc.mockResolvedValueOnce({ data: null, error: null });

      const result = await service.getStatsForFlashcard('fc-1', ctx);

      expect(expectSuccess(result)).toEqual({
        totalAttempts: 0,
        correctRate: 0,
        averageResponseTimeMs: 0,
        mistakeCount: 0,
        reviewState: null,
      });
    });

    it('answers an aggregate RPC failure with a server error', async () => {
      mock.from.mockImplementation(() => chain({ data: { id: 'fc-1' }, error: null }));
      mock.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'boom' } });

      const result = await service.getStatsForFlashcard('fc-1', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('answers a card read fault with a server error (#1805)', async () => {
      mock.from.mockImplementation((table: string) =>
        table === 'flashcards' ? failingCardsChain() : chain(),
      );

      const result = await service.getStatsForFlashcard('fc-1', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      expect(mock.rpc).not.toHaveBeenCalled();
      expect(mock.from).not.toHaveBeenCalledWith('flashcard_practice');
    });
  });

  describe('batch', () => {
    it('returns results array with the leech state per card', async () => {
      setupBatchMocks(
        [{ error: null }, { error: null }],
        [
          {
            data: {
              is_leech: false,
              user_id: ctx.userId,
              flashcard_id: 'fc-1',
              leech_stage: 0,
              leech_rest_until: null,
            },
            error: null,
          },
          {
            data: {
              is_leech: true,
              user_id: ctx.userId,
              flashcard_id: 'fc-2',
              leech_stage: 1,
              leech_rest_until: '2026-12-05T00:00:00.000Z',
            },
            error: null,
          },
        ],
        ['fc-1', 'fc-2'],
      );

      const result = await service.batch(
        {
          mode: 'review',
          items: [
            { flashcardId: 'fc-1', wasCorrect: true, confidenceLevel: 3 },
            { flashcardId: 'fc-2', wasCorrect: true, confidenceLevel: 3 },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      const data = batchPayload(result);
      expect(data.success).toBe(true);
      expect(data.results).toHaveLength(2);
      expect(data.results[0]).toEqual({
        flashcardId: 'fc-1',
        isLeech: false,
        leechStage: 0,
        leechRestUntil: null,
        suspended: false,
      });
      expect(data.results[1]).toEqual({
        flashcardId: 'fc-2',
        isLeech: true,
        leechStage: 1,
        leechRestUntil: '2026-12-05T00:00:00.000Z',
        suspended: false,
      });
    });

    it('drops an unreadable card from the batch and writes nothing for it (#1785)', async () => {
      const personalId = 'fc-personal';
      const orgId = 'fc-org';
      // Both writes would succeed, so only the guard can keep the org row out.
      const setup = setupBatchMocks(
        [{ error: null }, { error: null }],
        [
          {
            data: {
              is_leech: false,
              user_id: ctx.userId,
              flashcard_id: personalId,
              leech_stage: 0,
              leech_rest_until: null,
            },
            error: null,
          },
          {
            data: {
              is_leech: false,
              user_id: ctx.userId,
              flashcard_id: orgId,
              leech_stage: 0,
              leech_rest_until: null,
            },
            error: null,
          },
        ],
        [personalId],
      );

      const result = await service.batch(
        {
          mode: 'review',
          items: [
            { flashcardId: personalId, wasCorrect: true, confidenceLevel: 3 },
            { flashcardId: orgId, wasCorrect: true, confidenceLevel: 3 },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(batchPayload(result).results.map((item) => item.flashcardId)).toEqual([personalId]);
      expect(setup.practiceInsert).toHaveBeenCalledTimes(1);
      expect(setup.practiceInsert).toHaveBeenCalledWith(
        expect.objectContaining({ flashcard_id: personalId }),
      );
      // The dropped item writes no review state and bumps no new-card counter;
      // an upsert hoisted above the guard would do both (#1785).
      expect(setup.upsertMock.mock.calls.map(([payload]) => payload.flashcard_id)).toEqual([
        personalId,
      ]);
      expect(
        setup.settingsUpdates.filter((payload) => 'new_cards_introduced' in payload),
      ).toHaveLength(1);
    });

    it('writes the readable card that follows an unreadable one (#1785)', async () => {
      // The unreadable item comes first, so a `break` in place of `continue`
      // would drop every later item of the batch.
      const orgId = 'fc-org';
      const personalId = 'fc-personal';
      const setup = setupBatchMocks(
        [{ error: null }],
        [
          {
            data: {
              is_leech: false,
              user_id: ctx.userId,
              flashcard_id: personalId,
              leech_stage: 0,
              leech_rest_until: null,
            },
            error: null,
          },
        ],
        [personalId],
      );

      const result = await service.batch(
        {
          mode: 'review',
          items: [
            { flashcardId: orgId, wasCorrect: true, confidenceLevel: 3 },
            { flashcardId: personalId, wasCorrect: true, confidenceLevel: 3 },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(batchPayload(result).results.map((item) => item.flashcardId)).toEqual([personalId]);
      expect(setup.practiceInsert).toHaveBeenCalledTimes(1);
      expect(setup.practiceInsert).toHaveBeenCalledWith(
        expect.objectContaining({ flashcard_id: personalId }),
      );
      expect(setup.upsertMock.mock.calls.map(([payload]) => payload.flashcard_id)).toEqual([
        personalId,
      ]);
    });

    it('answers an unreadable card exactly like a missing one (#1785)', async () => {
      // Neither id is readable, so neither appears in the result and the batch
      // still succeeds: the answer cannot separate "not yours" from "not there".
      // Both writes would succeed, so only the guard keeps them out.
      setupBatchMocks(
        [{ error: null }, { error: null }],
        [
          {
            data: {
              is_leech: false,
              user_id: ctx.userId,
              flashcard_id: 'fc-org',
              leech_stage: 0,
              leech_rest_until: null,
            },
            error: null,
          },
          {
            data: {
              is_leech: false,
              user_id: ctx.userId,
              flashcard_id: 'fc-missing',
              leech_stage: 0,
              leech_rest_until: null,
            },
            error: null,
          },
        ],
        [],
      );

      const result = await service.batch(
        {
          mode: 'review',
          items: [
            { flashcardId: 'fc-org', wasCorrect: true },
            { flashcardId: 'fc-missing', wasCorrect: true },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(batchPayload(result).results).toEqual([]);
      expect(mock.from).not.toHaveBeenCalledWith('flashcard_practice');
    });

    it('answers a card read fault with a server error so the client retries (#1805)', async () => {
      // A drop would answer 200 with the item missing, and the session client
      // would never re-queue the rating. The practice write would succeed, so
      // only the fault check can keep it out.
      const practiceInsert = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({ data: { id: 'p-1' }, error: null }),
        }),
      });
      mock.from.mockImplementation((table: string) => {
        if (table === 'flashcards') return failingCardsChain();
        if (table === 'flashcard_practice') return { insert: practiceInsert };
        return chain();
      });

      const result = await service.batch(
        {
          mode: 'review',
          items: [{ flashcardId: 'fc-1', wasCorrect: true, confidenceLevel: 3 }],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      expect(practiceInsert).not.toHaveBeenCalled();
    });

    it('returns error on failed insert', async () => {
      setupBatchMocks(
        [{ error: { message: 'DB error' } }, { error: null }],
        [{ data: { is_leech: false, user_id: ctx.userId, flashcard_id: 'fc-2' }, error: null }],
        ['fc-1', 'fc-2'],
      );

      const result = await service.batch(
        {
          mode: 'review',
          items: [
            { flashcardId: 'fc-1', wasCorrect: true },
            { flashcardId: 'fc-2', wasCorrect: true },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(false);
    });

    it('returns error on upsert failure', async () => {
      setupBatchMocks(
        [{ error: null }, { error: null }],
        [
          { data: null, error: { message: 'DB error' } },
          { data: { is_leech: false, user_id: ctx.userId, flashcard_id: 'fc-2' }, error: null },
        ],
        ['fc-1', 'fc-2'],
      );

      const result = await service.batch(
        {
          mode: 'review',
          items: [
            { flashcardId: 'fc-1', wasCorrect: true },
            { flashcardId: 'fc-2', wasCorrect: true },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(false);
    });

    it('writes nothing in cram mode (#617)', async () => {
      const result = await service.batch(
        {
          mode: 'cram',
          items: [
            { flashcardId: 'fc-1', wasCorrect: true, confidenceLevel: 3 },
            { flashcardId: 'fc-2', wasCorrect: false, confidenceLevel: 1 },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ success: true, results: [] });
      // Zero DB statements: no practice row, no review-state write, no settings bump.
      expect(mock.from).not.toHaveBeenCalled();
    });
  });

  describe('getDueCards', () => {
    it('limits new cards by daily cap', async () => {
      const settings = { ...defaultSettings, new_cards_per_day: 5, new_cards_introduced: 3 };
      const c = settingsChain(settings);
      const rpcMock = vi.fn().mockResolvedValue({
        data: [
          { id: 'fc-1', front: 'q1', back: 'a1', createdAt: null, reviewState: null },
          { id: 'fc-2', front: 'q2', back: 'a2', createdAt: null, reviewState: null },
          {
            id: 'fc-3',
            front: 'q3',
            back: 'a3',
            createdAt: null,
            reviewState: { easiness_factor: 2.5 },
          },
        ],
        error: null,
      });

      mock.from.mockReturnValue({ select: vi.fn(() => c), update: vi.fn(() => c) });
      mock.rpc.mockImplementation(rpcMock);

      const result = await service.getDueCards(ctx, {});

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_due_flashcards',
        expect.objectContaining({ p_new_card_limit: 2 }),
      );
      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(3);
    });

    it('serves zero new cards when cap is exhausted', async () => {
      const settings = { ...defaultSettings, new_cards_per_day: 10, new_cards_introduced: 10 };
      const c = settingsChain(settings);
      const rpcMock = vi.fn().mockResolvedValue({
        data: [
          {
            id: 'fc-3',
            front: 'q3',
            back: 'a3',
            createdAt: null,
            reviewState: { easiness_factor: 2.5 },
          },
        ],
        error: null,
      });

      mock.from.mockReturnValue({ select: vi.fn(() => c), update: vi.fn(() => c) });
      mock.rpc.mockImplementation(rpcMock);

      const result = await service.getDueCards(ctx, {});

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_due_flashcards',
        expect.objectContaining({ p_new_card_limit: 0 }),
      );
      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
    });

    it('does not increment new_cards_introduced when fetching cards', async () => {
      const settings = { ...defaultSettings, new_cards_per_day: 20, new_cards_introduced: 5 };
      const c = settingsChain(settings);
      const tableUpdate = vi.fn(() => c);
      const rpcMock = vi.fn().mockResolvedValue({
        data: [
          { id: 'fc-1', front: 'q1', back: 'a1', createdAt: null, reviewState: null },
          { id: 'fc-2', front: 'q2', back: 'a2', createdAt: null, reviewState: null },
          {
            id: 'fc-3',
            front: 'q3',
            back: 'a3',
            createdAt: null,
            reviewState: { easiness_factor: 2.5 },
          },
        ],
        error: null,
      });

      mock.from.mockReturnValue({ select: vi.fn(() => c), update: tableUpdate });
      mock.rpc.mockImplementation(rpcMock);

      const result = await service.getDueCards(ctx, {});

      expect(result.success).toBe(true);
      expect(tableUpdate).not.toHaveBeenCalled();
    });

    it('resets daily counter when reset date is stale', async () => {
      const settings = {
        ...defaultSettings,
        new_cards_introduced: 15,
        daily_reset_date: '2026-06-15',
      };
      const c = settingsChain(settings);
      const tableUpdate = vi.fn(() => c);
      const rpcMock = vi.fn().mockResolvedValue({ data: [], error: null });

      mock.from.mockReturnValue({ select: vi.fn(() => c), update: tableUpdate });
      mock.rpc.mockImplementation(rpcMock);

      const result = await service.getDueCards(ctx, {});

      expect(result.success).toBe(true);
      expect(tableUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ new_cards_introduced: 0 }),
      );
    });

    it('passes the personal flag so a NULL org does not mean any org (#1785)', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: ctx.userId,
        organization_id_null: true,
      });
      const c = settingsChain();
      mock.from.mockReturnValue({ select: vi.fn(() => c), update: vi.fn(() => c) });
      mock.rpc.mockResolvedValue({ data: [], error: null });

      await service.getDueCards(ctx, {});

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_due_flashcards',
        expect.objectContaining({ p_organization_id: undefined, p_personal_only: true }),
      );
    });
  });

  describe('getDueCount', () => {
    it('returns count from RPC', async () => {
      const settings = { ...defaultSettings };
      const settingsC = settingsChain(settings);
      const rpcMock = vi.fn().mockResolvedValue({
        data: { total: 5 },
        error: null,
      });

      mock.from.mockReturnValue({ select: vi.fn(() => settingsC), update: vi.fn(() => settingsC) });
      mock.rpc.mockImplementation(rpcMock);

      const result = await service.getDueCount(ctx, {});

      expect(result.success).toBe(true);
      expect(dueCount(result)).toBe(5);
    });

    it('returns 0 when RPC returns no data', async () => {
      const c = chain({ data: [], error: null });
      mock.from.mockReturnValue({ select: vi.fn(() => c) });
      // No payload at all: the EMPTY_DUE_BREAKDOWN fallback, not an echoed total.
      mock.rpc.mockResolvedValue({ data: null, error: null });

      const result = await service.getDueCount(ctx, {});

      expect(result.success).toBe(true);
      expect(dueCount(result)).toBe(0);
    });

    it('passes the personal flag to the due count (#1785)', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: ctx.userId,
        organization_id_null: true,
      });
      mock.rpc.mockResolvedValue({ data: { total: 1 }, error: null });

      const result = await service.getDueCount(ctx, {});

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_due_breakdown',
        expect.objectContaining({ p_organization_id: undefined, p_personal_only: true }),
      );
      expect(dueCount(result)).toBe(1);
    });
  });

  describe('getSettings', () => {
    it('counts new cards through the group-scope RPC filter (own + group-shared)', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        _useRpc: true,
        organization_id: 'org-1',
      });

      const c = settingsChain();
      mock.from.mockReturnValue({ select: vi.fn(() => c), update: vi.fn(() => c) });
      mock.rpc.mockResolvedValue({ data: 3, error: null });

      const groupCtx: RequestContext = { ...ctx, activeOrgId: 'org-1' };
      const result = await service.getSettings(groupCtx);

      expect(mock.rpc).toHaveBeenCalledWith('count_new_cards', {
        p_user_id: ctx.userId,
        p_filter_type: 'university',
        p_organization_id: 'org-1',
        p_personal_only: false,
      });
      expect(result.success).toBe(true);
      expect(result).toHaveProperty('data.totalNewCards', 3);
    });

    it('passes the personal flag to the new-card count (#1785)', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: ctx.userId,
        organization_id_null: true,
      });

      const c = settingsChain();
      mock.from.mockReturnValue({ select: vi.fn(() => c), update: vi.fn(() => c) });
      mock.rpc.mockResolvedValue({ data: 1, error: null });

      await service.getSettings(ctx);

      expect(mock.rpc).toHaveBeenCalledWith(
        'count_new_cards',
        expect.objectContaining({ p_organization_id: undefined, p_personal_only: true }),
      );
    });
  });

  describe('getDueBreakdown', () => {
    it('returns breakdown from RPC', async () => {
      const rpcMock = vi.fn().mockResolvedValue({
        data: {
          total: 2,
          nextReviewAt: null,
          byTopic: [
            { topic_id: 'topic-1', count: 1 },
            { topic_id: 'topic-2', count: 1 },
          ],
          byDeck: [
            { deck_id: 'deck-1', count: 1 },
            { deck_id: 'deck-2', count: 1 },
          ],
        },
        error: null,
      });

      mock.rpc.mockImplementation(rpcMock);

      const result = await service.getDueBreakdown(ctx);

      expect(result.success).toBe(true);
      const data = breakdownOf(result);
      expect(data.total).toBe(2);
      expect(data.byTopic).toEqual({ 'topic-1': 1, 'topic-2': 1 });
      expect(data.byDeck).toEqual({ 'deck-1': 1, 'deck-2': 1 });
    });

    it('passes the personal flag to the due breakdown (#1785)', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: ctx.userId,
        organization_id_null: true,
      });
      mock.rpc.mockResolvedValue({
        data: { total: 1, nextReviewAt: null, byTopic: [], byDeck: [] },
        error: null,
      });

      await service.getDueBreakdown(ctx);

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_due_breakdown',
        expect.objectContaining({ p_organization_id: undefined, p_personal_only: true }),
      );
    });
  });

  describe('getStateBreakdown (#395)', () => {
    it('forwards the resolved filter and passes the RPC payload through', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: 'test-user-id',
        organization_id: 'org-1',
      });

      const breakdown = {
        totalCards: 8,
        neverPracticed: 0,
        learning: 7,
        review: 1,
        relearning: 0,
        leeched: 0,
        suspended: 0,
        practicedCards: 8,
        averageAccuracy: 75,
        averageEasinessFactor: 2.5,
      };
      mock.rpc.mockResolvedValue({ data: breakdown, error: null });

      const orgCtx: RequestContext = { ...ctx, activeOrgId: 'org-1' };
      const result = await service.getStateBreakdown(orgCtx);

      expect(mock.rpc).toHaveBeenCalledWith('get_practice_state_breakdown', {
        p_user_id: ctx.userId,
        p_created_by: 'test-user-id',
        p_organization_id: 'org-1',
        p_personal_only: false,
      });
      expect(result.success).toBe(true);
      expect(result).toHaveProperty('data', breakdown);
    });

    it('passes the personal flag when the filter is NULL-org (#1785)', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: ctx.userId,
        organization_id_null: true,
      });
      mock.rpc.mockResolvedValue({ data: null, error: null });

      await service.getStateBreakdown(ctx);

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_practice_state_breakdown',
        expect.objectContaining({ p_organization_id: undefined, p_personal_only: true }),
      );
    });

    it('returns the full zero envelope when the RPC fails', async () => {
      mock.rpc.mockResolvedValue({ data: null, error: { message: 'boom', code: 'XX000' } });

      const result = await service.getStateBreakdown(ctx);

      expect(result.success).toBe(true);
      expect(result).toHaveProperty('data', {
        totalCards: 0,
        neverPracticed: 0,
        learning: 0,
        review: 0,
        relearning: 0,
        leeched: 0,
        suspended: 0,
        practicedCards: 0,
        averageAccuracy: 0,
        averageEasinessFactor: 0,
      });
    });

    it('returns the zero envelope without querying when the filter is impossible', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ _impossible: true });

      const result = await service.getStateBreakdown(ctx);

      expect(mock.rpc).not.toHaveBeenCalled();
      expect(result.success).toBe(true);
      expect(result).toMatchObject({
        data: {
          totalCards: 0,
          practicedCards: 0,
          averageAccuracy: 0,
          averageEasinessFactor: 0,
        },
      });
    });
  });

  describe('getStatsAll (#1785, #1865)', () => {
    it('sends the personal-only partition flag and returns the SQL aggregate', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: ctx.userId,
        organization_id_null: true,
      });
      const summary = {
        totalPracticed: 1050,
        totalDue: 12,
        totalCardsReviewed: 1001,
        averageEasinessFactor: 2.34,
      };
      mock.rpc.mockResolvedValueOnce({ data: summary, error: null });

      const result = await service.getStatsAll(ctx);

      expect(mock.rpc).toHaveBeenCalledWith('get_practice_stats_summary', {
        p_personal_only: true,
      });
      expect(mock.rpc).toHaveBeenCalledTimes(1);
      expect(mock.from).not.toHaveBeenCalled();
      expect(result.success && result.data).toEqual(summary);
    });

    it('keeps the legacy user-wide scope unpartitioned for org cards', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: ctx.userId,
        organization_id: 'org-1',
      });
      const summary = {
        totalPracticed: 5,
        totalDue: 1,
        totalCardsReviewed: 3,
        averageEasinessFactor: 2.5,
      };
      mock.rpc.mockResolvedValueOnce({ data: summary, error: null });

      const result = await service.getStatsAll({ ...ctx, activeOrgId: 'org-1' });

      expect(mock.rpc).toHaveBeenCalledWith('get_practice_stats_summary', {
        p_personal_only: false,
      });
      expect(mock.from).not.toHaveBeenCalled();
      expect(result.success && result.data).toEqual(summary);
    });

    it('returns the zero envelope without an RPC when the filter is impossible', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ _impossible: true });

      const result = await service.getStatsAll(ctx);

      expect(mock.rpc).not.toHaveBeenCalled();
      expect(result.success && result.data).toEqual({
        totalPracticed: 0,
        totalDue: 0,
        totalCardsReviewed: 0,
        averageEasinessFactor: 0,
      });
    });

    it('returns a database failure when the RPC fails', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ created_by: ctx.userId });
      mock.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'boom' } });

      const result = await service.getStatsAll(ctx);

      expect(result.success).toBe(false);
      expect(result.success ? undefined : result.error).toBe('INTERNAL_SERVER');
    });

    it('falls back to the zero envelope when the RPC payload does not parse', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ created_by: ctx.userId });
      mock.rpc.mockResolvedValueOnce({ data: null, error: null });

      const result = await service.getStatsAll(ctx);

      expect(result.success && result.data).toEqual({
        totalPracticed: 0,
        totalDue: 0,
        totalCardsReviewed: 0,
        averageEasinessFactor: 0,
      });
    });
  });

  describe('getAllCardStats (#343, #1063, #1865)', () => {
    it('applies the resolved group filter through the page RPC and never reads id lists', async () => {
      await mockAccessibleFilter({
        organization_id: 'org-1',
        or: 'created_by.eq.test-user-id,id.in.(fc-1)',
      });
      mock.rpc.mockResolvedValueOnce({
        data: { items: [cardStatsItem({ id: 'fc-1' })], hasMore: false },
        error: null,
      });

      const result = await service.getAllCardStats(
        { ...ctx, activeOrgId: 'org-1' },
        { limit: 100 },
      );

      expect(mock.rpc).toHaveBeenCalledWith('get_card_stats_page', {
        p_filter_type: 'group',
        p_organization_id: 'org-1',
        p_personal_only: false,
        p_state: undefined,
        p_after_id: undefined,
        p_limit: 100,
      });
      expect(mock.from).not.toHaveBeenCalled();
      expect(cardPage(result).items.map((i) => i.id)).toEqual(['fc-1']);
    });

    it('maps the personal scope to own + personal and keeps the default page limit', async () => {
      await mockAccessibleFilter({ created_by: 'test-user-id', organization_id_null: true });
      mock.rpc.mockResolvedValueOnce({ data: { items: [], hasMore: false }, error: null });

      const result = await service.getAllCardStats(ctx);

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_card_stats_page',
        expect.objectContaining({
          p_filter_type: 'own',
          p_organization_id: undefined,
          p_personal_only: true,
          p_limit: 50,
        }),
      );
      expect(result.success && result.data).toEqual({
        items: [],
        nextCursor: null,
        hasMore: false,
      });
    });

    it('maps an organization scope to the organization branch', async () => {
      await mockAccessibleFilter({ organization_id: 'org-1' });
      mock.rpc.mockResolvedValueOnce({ data: { items: [], hasMore: false }, error: null });

      await service.getAllCardStats(ctx, { limit: 100 });

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_card_stats_page',
        expect.objectContaining({
          p_filter_type: 'organization',
          p_organization_id: 'org-1',
          p_personal_only: false,
        }),
      );
    });

    it('maps an own org scope to own with the filter organization id', async () => {
      await mockAccessibleFilter({ created_by: 'test-user-id', organization_id: 'org-1' });
      mock.rpc.mockResolvedValueOnce({ data: { items: [], hasMore: false }, error: null });

      await service.getAllCardStats(ctx, { limit: 100 });

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_card_stats_page',
        expect.objectContaining({
          p_filter_type: 'own',
          p_organization_id: 'org-1',
          p_personal_only: false,
        }),
      );
    });

    it('forwards an explicit zero limit instead of replacing it with the default', async () => {
      await mockAccessibleFilter({ created_by: 'test-user-id' });
      mock.rpc.mockResolvedValueOnce({ data: { items: [], hasMore: false }, error: null });

      await service.getAllCardStats(ctx, { limit: 0 });

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_card_stats_page',
        expect.objectContaining({ p_limit: 0 }),
      );
    });

    it('sends the suspended state and cursor to SQL so the filter reaches the page', async () => {
      await mockAccessibleFilter({ created_by: 'test-user-id' });
      mock.rpc.mockResolvedValueOnce({
        data: {
          items: [
            cardStatsItem({
              id: 'fc-suspended',
              state: 'leech',
              isLeech: true,
              suspended: true,
              leechStage: 3,
            }),
          ],
          hasMore: false,
        },
        error: null,
      });

      const result = await service.getAllCardStats(ctx, {
        state: 'suspended',
        limit: 100,
        cursor: 'fc-0',
      });

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_card_stats_page',
        expect.objectContaining({
          p_state: 'suspended',
          p_after_id: 'fc-0',
        }),
      );
      expect(mock.from).not.toHaveBeenCalled();
      expect(cardPage(result).items[0]).toMatchObject({
        id: 'fc-suspended',
        state: 'leech',
        suspended: true,
      });
    });

    it('filters non-suspended states after the page, sorts in JS and keeps the raw cursor', async () => {
      await mockAccessibleFilter({ created_by: 'test-user-id' });
      mock.rpc.mockResolvedValueOnce({
        data: {
          items: [
            cardStatsItem({ id: 'fc-1', state: 'new', createdAt: '2026-01-03T00:00:00Z' }),
            cardStatsItem({ id: 'fc-2', state: 'learning', createdAt: '2026-01-01T00:00:00Z' }),
            cardStatsItem({ id: 'fc-3', state: 'new', createdAt: '2026-01-02T00:00:00Z' }),
          ],
          hasMore: true,
        },
        error: null,
      });

      const result = await service.getAllCardStats(ctx, {
        state: 'new',
        sortBy: 'createdAt',
        order: 'asc',
        limit: 3,
      });

      expect(cardPage(result).items.map((i) => i.id)).toEqual(['fc-3', 'fc-1']);
      expect(result.success && result.data).toMatchObject({
        nextCursor: 'fc-3',
        hasMore: true,
      });
    });

    it('sorts numeric columns in JS when requested', async () => {
      await mockAccessibleFilter({ created_by: 'test-user-id' });
      mock.rpc.mockResolvedValueOnce({
        data: {
          items: [
            cardStatsItem({ id: 'fc-1', totalAttempts: 1 }),
            cardStatsItem({ id: 'fc-2', totalAttempts: 5 }),
            cardStatsItem({ id: 'fc-3', totalAttempts: 3 }),
          ],
          hasMore: false,
        },
        error: null,
      });

      const result = await service.getAllCardStats(ctx, {
        sortBy: 'totalAttempts',
        order: 'desc',
      });

      expect(cardPage(result).items.map((i) => i.id)).toEqual(['fc-2', 'fc-3', 'fc-1']);
      expect(expectSuccess(result)).toMatchObject({ nextCursor: null, hasMore: false });
    });

    it('returns an empty page without an RPC when the filter is impossible', async () => {
      await mockAccessibleFilter({ _impossible: true });

      const result = await service.getAllCardStats(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ items: [], nextCursor: null, hasMore: false });
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('returns a database failure when the RPC fails', async () => {
      await mockAccessibleFilter({ created_by: 'test-user-id' });
      mock.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'boom' } });

      const result = await service.getAllCardStats(ctx);

      expect(result.success).toBe(false);
      expect(result.success ? undefined : result.error).toBe('INTERNAL_SERVER');
    });

    it('falls back to an empty page when the RPC payload does not parse', async () => {
      await mockAccessibleFilter({ created_by: 'test-user-id' });
      mock.rpc.mockResolvedValueOnce({ data: null, error: null });

      const result = await service.getAllCardStats(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ items: [], nextCursor: null, hasMore: false });
    });
  });

  describe('getCardsForPractice (#343, #1865)', () => {
    it('sends the resolved group scope and paging arguments to the RPC', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ _useRpc: true, organization_id: 'org-1' });
      const page = {
        items: [
          {
            id: 'fc-1',
            front: 'F',
            back: 'B',
            createdAt: '2026-01-01T00:00:00Z',
            deckName: null,
            topicNames: ['T'],
            reviewState: { easinessFactor: 2.5 },
          },
        ],
        nextCursor: 'fc-1',
        hasMore: true,
      };
      mock.rpc.mockResolvedValueOnce({ data: page, error: null });

      const result = await service.getCardsForPractice(
        { ...ctx, activeOrgId: 'org-1' },
        { deckIds: ['deck-1'], topicIds: ['topic-1'] },
        { cursor: 'fc-0', limit: 50 },
      );

      expect(result.success).toBe(true);
      expect(mock.rpc).toHaveBeenCalledWith('get_practice_cards_page', {
        p_filter_type: 'group',
        p_organization_id: 'org-1',
        p_personal_only: false,
        p_deck_ids: ['deck-1'],
        p_topic_ids: ['topic-1'],
        p_after_id: 'fc-0',
        p_limit: 50,
      });
      expect(mock.from).not.toHaveBeenCalled();
      expect(result.success && result.data).toEqual(page);
    });

    it('maps the personal scope to own + personal and defaults the limit to 100', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: 'test-user-id',
        organization_id_null: true,
      });
      mock.rpc.mockResolvedValueOnce({
        data: { items: [], nextCursor: null, hasMore: false },
        error: null,
      });

      const result = await service.getCardsForPractice(ctx, { deckIds: [], topicIds: [] });

      expect(result.success).toBe(true);
      expect(mock.rpc).toHaveBeenCalledWith('get_practice_cards_page', {
        p_filter_type: 'own',
        p_organization_id: undefined,
        p_personal_only: true,
        p_deck_ids: undefined,
        p_topic_ids: undefined,
        p_after_id: undefined,
        p_limit: 100,
      });
    });

    it('returns an empty page without calling the RPC when the filter is impossible', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ _impossible: true });

      const result = await service.getCardsForPractice(ctx, {});

      expect(result.success).toBe(true);
      expect(result.success && result.data).toEqual({
        items: [],
        nextCursor: null,
        hasMore: false,
      });
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('maps an organization scope to the organization branch', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ organization_id: 'org-1' });
      mock.rpc.mockResolvedValueOnce({
        data: { items: [], nextCursor: null, hasMore: false },
        error: null,
      });

      await service.getCardsForPractice({ ...ctx, activeOrgId: 'org-1' }, {});

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_practice_cards_page',
        expect.objectContaining({
          p_filter_type: 'organization',
          p_organization_id: 'org-1',
          p_personal_only: false,
        }),
      );
    });

    it('maps an own org scope to own with the filter organization id', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({
        created_by: 'test-user-id',
        organization_id: 'org-1',
      });
      mock.rpc.mockResolvedValueOnce({
        data: { items: [], nextCursor: null, hasMore: false },
        error: null,
      });

      await service.getCardsForPractice({ ...ctx, activeOrgId: 'org-1' }, {});

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_practice_cards_page',
        expect.objectContaining({
          p_filter_type: 'own',
          p_organization_id: 'org-1',
          p_personal_only: false,
        }),
      );
    });

    it('maps an empty legacy filter to any', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({});
      mock.rpc.mockResolvedValueOnce({
        data: { items: [], nextCursor: null, hasMore: false },
        error: null,
      });

      await service.getCardsForPractice(ctx, {});

      expect(mock.rpc).toHaveBeenCalledWith(
        'get_practice_cards_page',
        expect.objectContaining({
          p_filter_type: 'any',
          p_organization_id: undefined,
          p_personal_only: false,
        }),
      );
    });

    it('returns a database failure when the RPC fails', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ created_by: 'test-user-id' });
      mock.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'boom' } });

      const result = await service.getCardsForPractice(ctx, {});

      expect(result.success).toBe(false);
      expect(result.success ? undefined : result.error).toBe('INTERNAL_SERVER');
    });

    it('falls back to an empty page when the RPC payload does not parse', async () => {
      const { buildQueryFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(buildQueryFilter).mockReturnValueOnce({ created_by: 'test-user-id' });
      mock.rpc.mockResolvedValueOnce({ data: null, error: null });

      const result = await service.getCardsForPractice(ctx, {});

      expect(result.success).toBe(true);
      expect(result.success && result.data).toEqual({
        items: [],
        nextCursor: null,
        hasMore: false,
      });
    });
  });

  describe('pickLoadBalancedDate (SRS load balancing)', () => {
    it('keeps the base date when nothing else is scheduled nearby', async () => {
      mock.from.mockReturnValue({ select: vi.fn(() => lbChain([])) });

      const base = new Date('2026-01-10T00:00:00.000Z');
      const result = await pickLoadBalancedDate(base, 2);

      expect(result.toISOString()).toBe(base.toISOString());
    });

    it('shifts to the least-loaded day within the fuzz window, tie-broken toward the base date', async () => {
      const base = new Date('2026-01-10T00:00:00.000Z');
      const rows = [
        { next_review_at: new Date('2026-01-10T00:00:00.000Z').toISOString() },
        { next_review_at: new Date('2026-01-10T00:00:00.000Z').toISOString() },
        { next_review_at: new Date('2026-01-11T00:00:00.000Z').toISOString() },
      ];
      mock.from.mockReturnValue({ select: vi.fn(() => lbChain(rows)) });

      const result = await pickLoadBalancedDate(base, 2);

      expect(result.toISOString()).toBe(new Date('2026-01-09T00:00:00.000Z').toISOString());
    });
  });
});

describe('FlashcardPracticeService.resetProgress (#1345)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('removes the caller schedule and leech suspensions, never the answer log', async () => {
    const { accessibleFilter } = await import('@studiq/server/lib/authz');
    vi.mocked(accessibleFilter).mockResolvedValueOnce({
      created_by: ctx.userId,
      organization_id_null: true,
    });
    const mock = mockSupabaseClient();
    const schedule = chain({ count: 1, error: null });
    const suspensions = chain({ count: 1, error: null });
    const tables: Record<string, ReturnType<typeof chain>> = {
      flashcard_review_state: schedule,
      suspended_cards: suspensions,
    };
    mock.rpc.mockResolvedValueOnce({ data: ['c1'], error: null });
    mock.from.mockImplementation((table: string) => tables[table]);
    const service = new FlashcardPracticeService(() => Promise.resolve(mock));

    const result = await service.resetProgress('deck-1', ctx);

    expect(result).toEqual({ success: true, data: { reset: 1, resumed: 1 } });
    expect(mock.rpc).toHaveBeenCalledWith(
      'get_practice_matching_flashcard_ids',
      expect.objectContaining({
        p_filter_type: 'own',
        p_personal_only: true,
        p_deck_ids: ['deck-1'],
        p_limit: 1000,
      }),
    );
    expect(mock.from.mock.calls.map(([table]) => String(table))).toEqual([
      'flashcard_review_state',
      'suspended_cards',
    ]);
    expect(schedule.eq).toHaveBeenCalledWith('user_id', ctx.userId);
    expect(suspensions.eq.mock.calls).toEqual([
      ['user_id', ctx.userId],
      ['reason', 'leech'],
    ]);
    expect(suspensions.in).toHaveBeenCalledWith('flashcard_id', ['c1']);
  });

  it('walks keyset pages above 1,000 rows and chunks every delete at 100 ids', async () => {
    const { accessibleFilter } = await import('@studiq/server/lib/authz');
    vi.mocked(accessibleFilter).mockResolvedValueOnce({
      created_by: ctx.userId,
      organization_id_null: true,
    });
    const mock = mockSupabaseClient();
    const schedule = chain({ count: 1, error: null });
    const suspensions = chain({ count: 1, error: null });
    const tables: Record<string, ReturnType<typeof chain>> = {
      flashcard_review_state: schedule,
      suspended_cards: suspensions,
    };
    const firstPage = Array.from({ length: 1000 }, (_, index) => `fc-${index}`);
    mock.rpc
      .mockResolvedValueOnce({ data: firstPage, error: null })
      .mockResolvedValueOnce({ data: ['fc-1000'], error: null });
    mock.from.mockImplementation((table: string) => tables[table]);
    const service = new FlashcardPracticeService(() => Promise.resolve(mock));

    const result = await service.resetProgress('deck-1', ctx);

    const calls = mock.rpc.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[1]).toMatchObject({ p_after_id: undefined, p_limit: 1000 });
    expect(calls[1]?.[1]).toMatchObject({ p_after_id: 'fc-999', p_limit: 1000 });
    expect(schedule.in).toHaveBeenCalledTimes(11);
    expect(suspensions.in).toHaveBeenCalledTimes(11);
    const chunkSizes = schedule.in.mock.calls.map(([, ids]) =>
      Array.isArray(ids) ? ids.length : 0,
    );
    expect(Math.max(...chunkSizes)).toBe(100);
    expect(chunkSizes.reduce((sum, size) => sum + size, 0)).toBe(1001);
    expect(result).toEqual({ success: true, data: { reset: 11, resumed: 11 } });
  });

  it('returns an empty id set when the matching RPC fails', async () => {
    const { accessibleFilter } = await import('@studiq/server/lib/authz');
    vi.mocked(accessibleFilter).mockResolvedValueOnce({
      created_by: ctx.userId,
      organization_id_null: true,
    });
    const mock = mockSupabaseClient();
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'boom' } });
    const service = new FlashcardPracticeService(() => Promise.resolve(mock));

    const result = await service.resetProgress('deck-1', ctx);

    expect(result).toEqual({ success: true, data: { reset: 0, resumed: 0 } });
    expect(mock.from).not.toHaveBeenCalled();
  });
});
