import {
  AccountType,
  LIMIT_KEYS,
  type LimitKey,
  type RequestContext,
  type ResolvedEntitlements,
} from '@studiq/authz';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { UsageOverviewService } from '@studiq/server/services/usage-overview.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

/**
 * The usage overview (#1331) answers "how much of each limit is used" from the
 * same counters the create gate reads. The rows are the contract of
 * `GET /api/v1/me/usage`: a key appears only when the caller holds a limit for
 * it, and the count comes from the caller's own scope.
 */

const { resolveEntitlements, getUsage } = vi.hoisted(() => ({
  resolveEntitlements: vi.fn(),
  getUsage: vi.fn(),
}));

vi.mock('@studiq/server/services/entitlement.resolver', () => ({
  entitlementResolver: { resolveEntitlements },
}));

vi.mock('@studiq/server/services/limits', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@studiq/server/services/limits')>();
  return { ...actual, limitsResolver: { ...actual.limitsResolver, getUsage } };
});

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

/** Every count the overview reads, keyed by table. */
const COUNTS: Record<string, number> = {
  flashcards: 7,
  flashcard_decks: 3,
  questions: 11,
  question_banks: 2,
  quiz_attempts: 4,
  org_members: 30,
  groups: 5,
};

const RESETS_AT = '2027-01-01T00:00:00.000Z';

const studentCtx: RequestContext = {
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

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

/** A resolver answer with only the keys the test names resolved. */
function resolved(
  limits: Partial<Record<LimitKey, number>>,
  limitSources: Partial<Record<LimitKey, 'seat' | 'org' | 'personal'>>,
): ResolvedEntitlements {
  return {
    entitlements: [],
    limits: Object.fromEntries(LIMIT_KEYS.map((key) => [key, limits[key] ?? 0])),
    limitSources,
    sources: {
      org: null,
      seat: null,
      personal: null,
      overrides: [],
      revokedOverrides: [],
      flagsOff: [],
    },
    plan: { primary: 'free', sources: [] },
  };
}

describe('UsageOverviewService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let builders: Map<string, CountBuilder>;
  let service: UsageOverviewService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T15:04:05.000Z'));
    mock = mockSupabaseClient();
    builders = new Map();
    mock.from.mockImplementation((table: string) => {
      const builder = countBuilder(COUNTS[table] ?? 0);
      builders.set(table, builder);
      return builder;
    });
    service = new UsageOverviewService(() => Promise.resolve(asSupabaseClient(mock)));
    getUsage.mockResolvedValue({
      member: { month: { used: 1234, resetsAt: RESETS_AT } },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the used count, the limit and its source for every limit the caller holds', async () => {
    resolveEntitlements.mockResolvedValue(
      resolved(
        {
          max_flashcards: 100,
          max_decks: 10,
          max_questions: 50,
          max_question_banks: 5,
          max_quiz_attempts_per_day: 10,
          max_ai_tokens_per_month: 100_000,
        },
        {
          max_flashcards: 'personal',
          max_decks: 'personal',
          max_questions: 'personal',
          max_question_banks: 'personal',
          max_quiz_attempts_per_day: 'personal',
          max_ai_tokens_per_month: 'personal',
        },
      ),
    );

    const rows = expectSuccess(await service.overview(studentCtx));

    expect(rows).toEqual([
      {
        key: 'max_flashcards',
        scope: 'user',
        used: 7,
        limit: 100,
        source: 'personal',
        resetsAt: null,
      },
      {
        key: 'max_decks',
        scope: 'user',
        used: 3,
        limit: 10,
        source: 'personal',
        resetsAt: null,
      },
      {
        key: 'max_questions',
        scope: 'user',
        used: 11,
        limit: 50,
        source: 'personal',
        resetsAt: null,
      },
      {
        key: 'max_question_banks',
        scope: 'user',
        used: 2,
        limit: 5,
        source: 'personal',
        resetsAt: null,
      },
      {
        key: 'max_quiz_attempts_per_day',
        scope: 'user',
        used: 4,
        limit: 10,
        source: 'personal',
        // The daily quota resets at the start of the next UTC day.
        resetsAt: '2026-12-11T00:00:00.000Z',
      },
      {
        key: 'max_ai_tokens_per_month',
        scope: 'user',
        used: 1234,
        limit: 100_000,
        source: 'personal',
        resetsAt: RESETS_AT,
      },
    ]);
    expect(getUsage).toHaveBeenCalledWith(studentCtx, 'max_ai_tokens_per_month');
  });

  it('leaves out a key whose limit is 0, even when the resolver names a source', async () => {
    resolveEntitlements.mockResolvedValue(resolved({ max_decks: 0 }, { max_decks: 'personal' }));

    const rows = expectSuccess(await service.overview(studentCtx));

    expect(rows).toEqual([]);
    // A key with no capacity issues no count at all.
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('leaves out a key no source names, such as org capacity outside an org', async () => {
    resolveEntitlements.mockResolvedValue(resolved({ max_students: 50 }, {}));

    const rows = expectSuccess(await service.overview(studentCtx));

    expect(rows).toEqual([]);
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('shows the org capacity to a manager, counted over the active org', async () => {
    const managerCtx: RequestContext = {
      ...studentCtx,
      accountType: AccountType.MANAGER,
      activeOrgId: 'org-1',
      orgRoleId: 'role-manager',
    };
    resolveEntitlements.mockResolvedValue(
      resolved(
        { max_students: 50, max_groups: 20, max_flashcards: 100 },
        { max_students: 'org', max_groups: 'org', max_flashcards: 'personal' },
      ),
    );

    const rows = expectSuccess(await service.overview(managerCtx));

    expect(rows).toEqual([
      {
        key: 'max_flashcards',
        scope: 'user',
        used: 7,
        limit: 100,
        source: 'personal',
        resetsAt: null,
      },
      {
        key: 'max_students',
        scope: 'org',
        used: 30,
        limit: 50,
        source: 'org',
        resetsAt: null,
      },
      {
        key: 'max_groups',
        scope: 'org',
        used: 5,
        limit: 20,
        source: 'org',
        resetsAt: null,
      },
    ]);
    const orgCount = builders.get('org_members');
    expect(orgCount?.select).toHaveBeenCalledWith('organization_id', {
      count: 'exact',
      head: true,
    });
    expect(orgCount?.eq).toHaveBeenCalledWith('organization_id', 'org-1');
  });

  it('hides the org capacity from a student of the same org', async () => {
    const memberCtx: RequestContext = {
      ...studentCtx,
      activeOrgId: 'org-1',
      orgRoleId: 'role-student',
    };
    resolveEntitlements.mockResolvedValue(
      resolved(
        { max_students: 50, max_groups: 20, max_flashcards: 100 },
        { max_students: 'org', max_groups: 'org', max_flashcards: 'personal' },
      ),
    );

    const rows = expectSuccess(await service.overview(memberCtx));

    expect(rows).toEqual([
      {
        key: 'max_flashcards',
        scope: 'user',
        used: 7,
        limit: 100,
        source: 'personal',
        resetsAt: null,
      },
    ]);
    expect(mock.from).not.toHaveBeenCalledWith('org_members');
    expect(mock.from).not.toHaveBeenCalledWith('groups');
  });
});
