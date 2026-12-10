import { AccountType, type RequestContext } from '@studiq/authz';
import {
  countOwned,
  countQuizAttemptsToday,
  nextUtcDayStart,
} from '@studiq/server/lib/usage-counters';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

/**
 * The counts behind the plan limits (#1331): the create gate and the usage
 * overview read the same function, so the row on screen and the refusal agree.
 * The queries are asserted at the builder, which is what a mocked client can
 * observe — the count comes back as the query asks for it (`head: true`).
 */

const CHAIN_METHODS = ['select', 'neq', 'eq', 'is', 'or', 'gte'] as const;

type CountBuilder = {
  [K in (typeof CHAIN_METHODS)[number] | 'then']: ReturnType<typeof vi.fn>;
};

/** A `count: 'exact', head: true` read: chainable, awaited as `{ count, data, error }`. */
function countBuilder(count: number | null): CountBuilder {
  const result = { data: null, count, error: null };
  const promise = Promise.resolve(result);
  const builder = {
    then: vi.fn(promise.then.bind(promise)),
    select: vi.fn(),
    neq: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    or: vi.fn(),
    gte: vi.fn(),
  } as CountBuilder;
  for (const method of CHAIN_METHODS) builder[method].mockReturnValue(builder);
  return builder;
}

const baseCtx: RequestContext = {
  userId: 'user-1',
  accountType: AccountType.STUDENT,
  traceId: 't',
  url: '',
  method: 'GET',
  activeOrgId: null,
  orgRoleId: null,
  groupIds: [],
  permissionScopes: {},
};

describe('countOwned', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
  });

  it('counts the personal rows of a content table in the active scope', async () => {
    const builder = countBuilder(7);
    mock.from.mockReturnValue(builder);

    expect(await countOwned(mock, baseCtx, 'flashcards')).toBe(7);

    expect(mock.from).toHaveBeenCalledWith('flashcards');
    expect(builder.select).toHaveBeenCalledWith('*', { count: 'exact', head: true });
    expect(builder.eq).toHaveBeenCalledWith('created_by', baseCtx.userId);
    // Outside an org only the personal rows count (#1710).
    expect(builder.is).toHaveBeenCalledWith('organization_id', null);
    expect(builder.neq).not.toHaveBeenCalled();
  });

  it('selects the id column of a question, so the revoked answer column is never read (#1173)', async () => {
    const builder = countBuilder(11);
    mock.from.mockReturnValue(builder);

    expect(await countOwned(mock, baseCtx, 'questions')).toBe(11);

    expect(builder.select).toHaveBeenCalledWith('id', { count: 'exact', head: true });
    // A deleted question does not use the capacity of the plan.
    expect(builder.neq).toHaveBeenCalledWith('status', 'deleted');
  });

  it('counts the active org rows inside an org, and never the personal ones (#233)', async () => {
    const builder = countBuilder(3);
    mock.from.mockReturnValue(builder);
    const ctx: RequestContext = { ...baseCtx, activeOrgId: 'org-1', orgRoleId: 'role-1' };

    expect(await countOwned(mock, ctx, 'flashcard_decks')).toBe(3);

    expect(builder.eq).toHaveBeenCalledWith('organization_id', 'org-1');
    expect(builder.is).not.toHaveBeenCalled();
  });

  it('answers 0 when the payload carries no count', async () => {
    mock.from.mockReturnValue(countBuilder(null));

    expect(await countOwned(mock, baseCtx, 'question_banks')).toBe(0);
  });
});

describe('countQuizAttemptsToday', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T15:04:05.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts only the practice attempts of the caller started today', async () => {
    const builder = countBuilder(4);
    mock.from.mockReturnValue(builder);

    expect(await countQuizAttemptsToday(mock, baseCtx)).toBe(4);

    expect(mock.from).toHaveBeenCalledWith('quiz_attempts');
    expect(builder.select).toHaveBeenCalledWith('*', { count: 'exact', head: true });
    expect(builder.eq).toHaveBeenCalledWith('user_id', baseCtx.userId);
    // An assignment attempt has its own cap (#657).
    expect(builder.eq).toHaveBeenCalledWith('is_assignment_attempt', false);
    expect(builder.gte).toHaveBeenCalledWith('started_at', '2026-12-10T00:00:00.000Z');
  });

  it('answers 0 when the attempt count is missing', async () => {
    mock.from.mockReturnValue(countBuilder(null));

    expect(await countQuizAttemptsToday(mock, baseCtx)).toBe(0);
  });
});

describe('nextUtcDayStart', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the start of the next UTC day, which is when the daily quota resets', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T23:59:59.999Z'));

    expect(nextUtcDayStart()).toBe('2026-12-11T00:00:00.000Z');
  });
});
