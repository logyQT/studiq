import { AccountType, type LimitKey, type RequestContext } from '@studiq/authz';
import { AppError } from '@studiq/server/lib/errors';
import {
  AI_TOKENS_LIMIT_KEY,
  checkLimit,
  checkOrgLimit,
  getEffectiveLimit,
  getUsage,
  limitsResolver,
  reserveAiBudget,
  settleAiBudget,
  trackTokenUsage,
} from '@studiq/server/services/limits';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chain,
  mockResolverTables,
  STATEMENT_TIMEOUT,
} from '#test/helpers/entitlement-resolver-mock';
import { asJson } from '#test/helpers/json';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { asSupabaseClient } from '#test/helpers/supabase-double';
import * as supabaseModule from '@studiq/server/lib/supabase/server';

/**
 * The reserve and the settle are `service_role` only (#1712), so their client is
 * the service one, not the request's cookie client. `vi.hoisted` keeps the mock
 * visible to the hoisted factory.
 */
const { createServiceClientMock } = vi.hoisted(() => ({
  createServiceClientMock: vi.fn<() => unknown>(),
}));
vi.mock('@studiq/server/lib/supabase/service', () => ({
  createServiceClient: () => createServiceClientMock(),
}));

/** A key outside the catalogue: the helpers must fail closed instead of trusting it. */
function unlistedLimitKey(key: string): LimitKey {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the runtime contract is wider than LimitKey; feeding it an unlisted key is the point of the test
  return key as LimitKey;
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

/** A fresh ctx object per call: the singleton memoizes per ctx (per request). */
function freshCtx(overrides: Partial<RequestContext> = {}): RequestContext {
  return { ...baseCtx, ...overrides };
}

const ORG_LIMITS: Partial<Record<LimitKey, number>> = {
  max_flashcards: 2000,
  max_ai_tokens_per_month: 6_000_000,
  max_students: 50,
  max_groups: 20,
};

const PERSONAL_LIMITS: Partial<Record<LimitKey, number>> = {
  max_flashcards: 100,
  max_ai_tokens_per_month: 0,
  max_students: -1,
  max_groups: -1,
};

/**
 * The three member windows the read answers, in the RPC's row shape. The shares
 * are the shipped 5 / 30 / 100 percent of the monthly cap.
 */
function memberRows(monthLimit: number, monthUsed = 0) {
  return [
    {
      scope_kind: 'member',
      scope_id: 'user-1',
      kind: 'session',
      used: 0,
      limit_value: Math.floor((monthLimit * 5) / 100),
      resets_at: null,
    },
    {
      scope_kind: 'member',
      scope_id: 'user-1',
      kind: 'week',
      used: 0,
      limit_value: Math.floor((monthLimit * 30) / 100),
      resets_at: null,
    },
    {
      scope_kind: 'member',
      scope_id: 'user-1',
      kind: 'month',
      used: monthUsed,
      limit_value: monthLimit,
      resets_at: '2026-12-31T23:00:00.000Z',
    },
  ];
}

describe('limits wrappers over the single resolver (phase 3b)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    createServiceClientMock.mockReturnValue(mock);
  });

  describe('getEffectiveLimit', () => {
    it('reads the composed limit from the resolver (personal plan outside an org)', async () => {
      mockResolverTables(mock, { personalPlanKey: 'free', planLimits: { free: PERSONAL_LIMITS } });

      await expect(getEffectiveLimit(freshCtx(), 'max_flashcards')).resolves.toBe(100);
      await expect(getEffectiveLimit(freshCtx(), 'max_students')).resolves.toBe(0);
    });

    it('reads the max of org and personal for a verified member', async () => {
      mockResolverTables(mock, {
        orgPlan: 'hub',
        roleProfile: 'learner',
        personalPlanKey: 'free',
        planLimits: { hub: ORG_LIMITS, free: PERSONAL_LIMITS },
      });
      const ctx = freshCtx({ activeOrgId: 'org-1', orgRoleId: 'role-member' });

      await expect(getEffectiveLimit(ctx, 'max_flashcards')).resolves.toBe(2000);
      await expect(getEffectiveLimit(ctx, 'max_ai_tokens_per_month')).resolves.toBe(6_000_000);
      await expect(getEffectiveLimit(ctx, 'max_groups')).resolves.toBe(20);
    });

    it('returns 0 for an unknown limit key, fail closed', async () => {
      await expect(
        getEffectiveLimit(freshCtx(), unlistedLimitKey('nonexistent_limit')),
      ).resolves.toBe(0);
      expect(mock.from).not.toHaveBeenCalled();
    });
  });

  describe('checkLimit', () => {
    it('does not throw when under limit', async () => {
      mockResolverTables(mock, { personalPlanKey: 'free', planLimits: { free: PERSONAL_LIMITS } });

      await expect(checkLimit(freshCtx(), 'max_flashcards', 50)).resolves.toBeUndefined();
    });

    it('throws USAGE_LIMIT_EXCEEDED when over limit', async () => {
      mockResolverTables(mock, { personalPlanKey: 'free', planLimits: { free: PERSONAL_LIMITS } });

      await expect(checkLimit(freshCtx(), 'max_flashcards', 100)).rejects.toThrow(
        'USAGE_LIMIT_EXCEEDED',
      );
      await expect(checkLimit(freshCtx(), 'max_flashcards', 99, 2)).rejects.toThrow(
        'USAGE_LIMIT_EXCEEDED',
      );
    });

    it('does not throw when the composed limit is -1, unlimited', async () => {
      mockResolverTables(mock, {
        personalPlanKey: 'max',
        planLimits: { max: { ...PERSONAL_LIMITS, max_flashcards: -1 } },
      });

      await expect(checkLimit(freshCtx(), 'max_flashcards', 999_999)).resolves.toBeUndefined();
    });
  });

  describe('checkOrgLimit (explicit org, service-role path)', () => {
    it('uses the injected client, so a pre-membership caller still sees the plan (#191)', async () => {
      const adminFrom = vi.fn((table: string) => {
        if (table === 'organizations') return chain({ plan: 'launch' });
        if (table === 'plan_limits') return chain({ limit_value: 40 });
        return chain(null);
      });
      const admin = asSupabaseClient({ from: adminFrom });

      await expect(checkOrgLimit('org-1', 'max_students', 10, 1, admin)).resolves.toBeUndefined();

      expect(adminFrom).toHaveBeenCalledWith('organizations');
      // The user-session client would see nothing (RLS) and silently return
      // "unlimited", which is the #182 regression this guards against.
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('throws when the injected client reports the org is at capacity', async () => {
      const admin = asSupabaseClient({
        from: vi.fn((table: string) => {
          if (table === 'organizations') return chain({ plan: 'launch' });
          if (table === 'plan_limits') return chain({ limit_value: 40 });
          return chain(null);
        }),
      });

      await expect(checkOrgLimit('org-1', 'max_students', 40, 1, admin)).rejects.toThrow(
        'USAGE_LIMIT_EXCEEDED',
      );
    });

    it('keeps the slot when the org is one below capacity', async () => {
      const admin = asSupabaseClient({
        from: vi.fn((table: string) => {
          if (table === 'organizations') return chain({ plan: 'launch' });
          if (table === 'plan_limits') return chain({ limit_value: 40 });
          return chain(null);
        }),
      });

      await expect(checkOrgLimit('org-1', 'max_students', 39, 1, admin)).resolves.toBeUndefined();
    });

    it('blocks at 0 when the org plan defines no such limit, fail closed', async () => {
      const admin = asSupabaseClient({
        from: vi.fn((table: string) => {
          if (table === 'organizations') return chain({ plan: 'launch' });
          if (table === 'plan_limits') return chain(null);
          return chain(null);
        }),
      });

      await expect(checkOrgLimit('org-1', 'max_students', 0, 1, admin)).rejects.toThrow(
        'USAGE_LIMIT_EXCEEDED',
      );
    });

    it('treats an unknown organization as NOT_FOUND', async () => {
      const admin = asSupabaseClient({
        from: vi.fn((table: string) => {
          if (table === 'organizations') return chain(null);
          return chain(null);
        }),
      });

      await expect(checkOrgLimit('org-missing', 'max_students', 0, 1, admin)).rejects.toThrow(
        'NOT_FOUND',
      );
      expect(admin.from).not.toHaveBeenCalledWith('plan_limits');
    });

    it('enforces max_groups from the org plan boundaries', async () => {
      const admin = asSupabaseClient({
        from: vi.fn((table: string) => {
          if (table === 'organizations') return chain({ plan: 'hub' });
          if (table === 'plan_limits') return chain({ limit_value: 20 });
          return chain(null);
        }),
      });

      await expect(checkOrgLimit('org-1', 'max_groups', 19, 1, admin)).resolves.toBeUndefined();
      await expect(checkOrgLimit('org-1', 'max_groups', 20, 1, admin)).rejects.toThrow(
        'USAGE_LIMIT_EXCEEDED',
      );
    });
  });

  describe('getUsage', () => {
    it('maps the read at the composed monthly limit and the effective primary plan', async () => {
      mockResolverTables(mock, {
        orgPlan: 'hub',
        roleProfile: 'learner',
        personalPlanKey: 'free',
        planLimits: { hub: ORG_LIMITS, free: PERSONAL_LIMITS },
      });
      mock.rpc.mockResolvedValue({ data: memberRows(6_000_000, 15), error: null });
      const ctx = freshCtx({ activeOrgId: 'org-1', orgRoleId: 'role-member' });

      const usage = await getUsage(ctx, AI_TOKENS_LIMIT_KEY);

      expect(usage.plan).toBe('hub');
      expect(usage.limitKey).toBe('max_ai_tokens_per_month');
      expect(usage.member.month.used).toBe(15);
      expect(usage.member.month.limit).toBe(6_000_000);
      expect(usage.member.session.limit).toBe(300_000);
      expect(usage.member.week.limit).toBe(1_800_000);
      expect(usage.member.month.resetsAt).toBe('2026-12-31T23:00:00.000Z');
      // The longest window is not binding while it has the most headroom.
      expect(usage.binding).toEqual({ scope: 'member', window: 'session' });
      expect(usage.pool).toBeNull();
      // The read is service-role only and takes the actor explicitly.
      expect(createServiceClientMock).toHaveBeenCalled();
      const [fn, args] = asJson<
        [string, { p_actor: string; p_org_id: string | null; p_livemode: boolean; p_limit: number }]
      >(mock.rpc.mock.calls[0]);
      expect(fn).toBe('read_ai_usage_windows');
      // The test suite runs `PAYMENT_DRIVER=mock`, so the mode is test mode.
      expect(args).toEqual({
        p_actor: 'user-1',
        p_org_id: 'org-1',
        p_livemode: false,
        p_limit: 6_000_000,
      });
    });

    it('reports the personal plan as primary outside an org, with no pool row', async () => {
      mockResolverTables(mock, {
        personalPlanKey: 'free',
        planLimits: { free: { ...PERSONAL_LIMITS, max_ai_tokens_per_month: 5000 } },
      });
      mock.rpc.mockResolvedValue({ data: memberRows(5_000), error: null });

      const usage = await getUsage(freshCtx(), AI_TOKENS_LIMIT_KEY);

      expect(usage.plan).toBe('free');
      expect(usage.member.month.limit).toBe(5_000);
      expect(usage.pool).toBeNull();
      const [, args] = asJson<[string, { p_org_id: string | null }]>(mock.rpc.mock.calls[0]);
      expect(args.p_org_id).toBeNull();
    });

    it('maps the pool windows and prefers the pool when its window binds first', async () => {
      mockResolverTables(mock, {
        orgPlan: 'hub',
        roleProfile: 'learner',
        personalPlanKey: 'free',
        planLimits: { hub: ORG_LIMITS, free: PERSONAL_LIMITS },
      });
      mock.rpc.mockResolvedValue({
        data: [
          ...memberRows(6_000_000),
          {
            scope_kind: 'pool',
            scope_id: 'pool-1',
            kind: 'session',
            used: 150_000,
            limit_value: 150_000,
            resets_at: null,
          },
          {
            scope_kind: 'pool',
            scope_id: 'pool-1',
            kind: 'week',
            used: 0,
            limit_value: 900_000,
            resets_at: null,
          },
          {
            scope_kind: 'pool',
            scope_id: 'pool-1',
            kind: 'month',
            used: 200_000,
            limit_value: 3_000_000,
            resets_at: null,
          },
        ],
        error: null,
      });
      const ctx = freshCtx({ activeOrgId: 'org-1', orgRoleId: 'role-member' });

      const usage = await getUsage(ctx, AI_TOKENS_LIMIT_KEY);

      expect(usage.pool?.poolId).toBe('pool-1');
      expect(usage.pool?.session.used).toBe(150_000);
      expect(usage.pool?.session.limit).toBe(150_000);
      // The spent pool session has the least headroom, so it binds, and a tie
      // between scopes resolves the pool first (#1721 F6).
      expect(usage.binding).toEqual({ scope: 'pool', window: 'session' });
    });

    it('fills a window the read omitted, so a partial answer still has three', async () => {
      mockResolverTables(mock, {
        personalPlanKey: 'free',
        planLimits: { free: { ...PERSONAL_LIMITS, max_ai_tokens_per_month: 5000 } },
      });
      mock.rpc.mockResolvedValue({ data: [], error: null });

      const usage = await getUsage(freshCtx(), AI_TOKENS_LIMIT_KEY);

      expect(Object.keys(usage.member).toSorted()).toEqual(['month', 'session', 'week']);
      expect(usage.member.month.limit).toBe(5_000);
      expect(usage.member.session.limit).toBe(250);
      expect(usage.member.week.resetsAt).toBeNull();
      expect(usage.pool).toBeNull();
    });

    it('fails the read when the usage read fails, instead of reporting no usage', async () => {
      mockResolverTables(mock, {
        orgPlan: 'hub',
        roleProfile: 'learner',
        personalPlanKey: 'free',
        planLimits: { hub: ORG_LIMITS, free: PERSONAL_LIMITS },
      });
      mock.rpc.mockResolvedValue({ data: null, error: STATEMENT_TIMEOUT });
      const ctx = freshCtx({ activeOrgId: 'org-1', orgRoleId: 'role-member' });

      await expect(getUsage(ctx, AI_TOKENS_LIMIT_KEY)).rejects.toThrow('statement timeout');
    });
  });

  describe('trackTokenUsage (atomic reserve_ai_tokens)', () => {
    const TOKEN_LIMIT = 100;

    function mockTokenLimit(): void {
      mockResolverTables(mock, {
        personalPlanKey: 'free',
        planLimits: { free: { ...PERSONAL_LIMITS, max_ai_tokens_per_month: TOKEN_LIMIT } },
      });
    }

    it('maps an accepted reservation and passes the resolved ceiling to the RPC', async () => {
      mockTokenLimit();
      mock.rpc.mockResolvedValue({
        data: [{ accepted: true, input_total: 14, output_total: 5 }],
        error: null,
      });

      const reservation = await trackTokenUsage(freshCtx(), 4, 5);

      expect(reservation).toEqual({ accepted: true, inputTotal: 14, outputTotal: 5 });
      const [fn, args] = asJson<
        [
          string,
          {
            p_actor: string;
            p_org_id: string | null;
            p_input_tokens: number;
            p_output_tokens: number;
            p_limit: number;
          },
        ]
      >(mock.rpc.mock.calls[0]);
      expect(fn).toBe('reserve_ai_tokens');
      expect(args).toEqual({
        p_actor: 'user-1',
        p_org_id: null,
        p_input_tokens: 4,
        p_output_tokens: 5,
        p_limit: TOKEN_LIMIT,
      });
      // The ledger writer is service-role only and takes the actor explicitly;
      // there is no client-supplied day (#1712 F2).
      expect(createServiceClientMock).toHaveBeenCalled();
      // No read-modify-write: the service never reads the activity table.
      expect(mock.from).not.toHaveBeenCalledWith('user_daily_activity');
    });

    it('passes the active org to the RPC so the reservation charges the licence', async () => {
      mockTokenLimit();
      mock.rpc.mockResolvedValue({
        data: [{ accepted: true, input_total: 4, output_total: 5 }],
        error: null,
      });

      await trackTokenUsage(freshCtx({ activeOrgId: 'org-1' }), 4, 5);

      const [, args] = asJson<[string, { p_org_id: string | null }]>(mock.rpc.mock.calls[0]);
      expect(args.p_org_id).toBe('org-1');
    });

    it('reports a write past the ceiling as a typed result and logs it, never throwing', async () => {
      mockTokenLimit();
      mock.rpc.mockResolvedValue({
        data: [{ accepted: false, input_total: 100, output_total: 4 }],
        error: null,
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const reservation = await trackTokenUsage(freshCtx(), 4, 4);

      expect(reservation).toEqual({ accepted: false, inputTotal: 100, outputTotal: 4 });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('AI token usage recorded past the monthly ceiling'),
      );
      warnSpy.mockRestore();
    });

    it('maps a database error through the Supabase error mapper', async () => {
      mockTokenLimit();
      mock.rpc.mockResolvedValue({
        data: null,
        error: { code: '57014', message: 'canceling statement due to statement timeout' },
      });

      await expect(trackTokenUsage(freshCtx(), 1, 1)).rejects.toThrow('statement timeout');
    });
  });

  describe('reserveAiBudget / settleAiBudget (#1712)', () => {
    it('passes the actor, the org, the billing mode, the member limit and the prompt estimate on the service client', async () => {
      mock.rpc.mockResolvedValue({
        data: [{ reservation_id: 'res-1', reserved: 32_768 }],
        error: null,
      });

      const reservation = await reserveAiBudget(
        freshCtx({ activeOrgId: 'org-1', orgRoleId: 'role-member' }),
        200_000,
        8_193,
      );

      expect(reservation).toEqual({ reservationId: 'res-1', reserved: 32_768 });
      // The RPC is service-role only (#1712): the request's cookie client
      // cannot reach it, and the actor is the authenticated user.
      expect(createServiceClientMock).toHaveBeenCalled();
      expect(supabaseModule.createClient).not.toHaveBeenCalled();
      const [fn, args] = asJson<
        [
          string,
          {
            p_actor: string;
            p_org_id: string | null;
            p_livemode: boolean;
            p_limit: number;
            p_prompt_tokens: number;
          },
        ]
      >(mock.rpc.mock.calls[0]);
      expect(fn).toBe('reserve_ai_budget');
      // The test suite runs `PAYMENT_DRIVER=mock`, so the mode is test mode.
      expect(args).toEqual({
        p_actor: 'user-1',
        p_org_id: 'org-1',
        p_livemode: false,
        p_limit: 200_000,
        p_prompt_tokens: 8_193,
      });
    });

    it('passes a null org outside an org context', async () => {
      mock.rpc.mockResolvedValue({
        data: [{ reservation_id: 'res-1', reserved: 1_000 }],
        error: null,
      });

      await reserveAiBudget(freshCtx(), 5_000, 8_192);

      const [, args] = asJson<[string, { p_org_id: string | null }]>(mock.rpc.mock.calls[0]);
      expect(args.p_org_id).toBeNull();
    });

    it('maps zero rows to null: nothing can be reserved', async () => {
      mock.rpc.mockResolvedValue({ data: [], error: null });

      await expect(reserveAiBudget(freshCtx(), 0, 8_192)).resolves.toBeNull();
    });

    it('maps the prompt refusal to 422, never the spent-budget 429 (#1712 F3)', async () => {
      // The reserve raises `P0002` when the prompt does not fit the remaining
      // budget; zero rows stay the spent-budget answer. A caller can shorten the
      // message, so this refusal must not read as "the limit is reached".
      mock.rpc.mockResolvedValue({
        data: null,
        error: {
          code: 'P0002',
          message: 'reserve_ai_budget: the prompt does not fit the remaining budget',
        },
      });

      const attempt = reserveAiBudget(freshCtx(), 5_000, 8_192).catch((thrown: unknown) => thrown);

      const error = await attempt;
      expect(error).toBeInstanceOf(AppError);
      if (!(error instanceof AppError)) return;
      expect(error.code).toBe('AI_REQUEST_TOO_LARGE');
      expect(error.statusCode).toBe(422);
    });

    it('maps a database error through the Supabase error mapper', async () => {
      mock.rpc.mockResolvedValue({ data: null, error: STATEMENT_TIMEOUT });

      await expect(reserveAiBudget(freshCtx(), 1_000, 8_192)).rejects.toThrow('statement timeout');
    });

    it('settles a hold and maps every returned count', async () => {
      mock.rpc.mockResolvedValue({
        data: [{ input_total: 20_000, output_total: 10_000, reserved: 32_768, overrun: 0 }],
        error: null,
      });

      const settlement = await settleAiBudget('user-1', 'res-1', 20_000, 10_000);

      expect(settlement).toEqual({
        inputTotal: 20_000,
        outputTotal: 10_000,
        reserved: 32_768,
        overrun: 0,
      });
      expect(createServiceClientMock).toHaveBeenCalled();
      expect(supabaseModule.createClient).not.toHaveBeenCalled();
      const [fn, args] = asJson<
        [
          string,
          {
            p_actor: string;
            p_reservation_id: string;
            p_input_tokens: number;
            p_output_tokens: number;
          },
        ]
      >(mock.rpc.mock.calls[0]);
      expect(fn).toBe('settle_ai_budget');
      // The actor is the caller's argument, never `auth.uid()` of a client.
      expect(args).toEqual({
        p_actor: 'user-1',
        p_reservation_id: 'res-1',
        p_input_tokens: 20_000,
        p_output_tokens: 10_000,
      });
    });

    it('returns null when the settle matches no hold (already settled or foreign)', async () => {
      mock.rpc.mockResolvedValue({ data: [], error: null });

      await expect(settleAiBudget('user-1', 'res-1', 1, 1)).resolves.toBeNull();
    });

    it('reports an overrun above the hold', async () => {
      mock.rpc.mockResolvedValue({
        data: [{ input_total: 20_000, output_total: 12_768, reserved: 32_768, overrun: 17_232 }],
        error: null,
      });

      await expect(settleAiBudget('user-1', 'res-1', 30_000, 20_000)).resolves.toMatchObject({
        reserved: 32_768,
        overrun: 17_232,
      });
    });
  });

  it('limitsResolver keeps the call-site shape of the deleted LimitsResolver', () => {
    expect(Object.keys(limitsResolver).toSorted()).toEqual(
      [
        'checkLimit',
        'checkOrgLimit',
        'getEffectiveLimit',
        'getUsage',
        'reserveAiBudget',
        'settleAiBudget',
        'trackTokenUsage',
      ].toSorted(),
    );
  });
});
