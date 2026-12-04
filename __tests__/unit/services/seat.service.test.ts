import type { RequestContext } from '@studiq/authz';
import type { PaymentGateway } from '@studiq/server/lib/payment/payment-gateway';
import type {
  PoolSubscription,
  SeatPoolQuantityRepository,
} from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import type { StripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { failure, success } from '@studiq/server/lib/service-result';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { MAX_SEAT_POOL_TOTAL } from '@studiq/server/models/seat.model';
import { SeatService } from '@studiq/server/services/seat.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { asJson } from '#test/helpers/json';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

type QueryResult = { data: unknown; error: unknown; count?: number };
type QueryChain = {
  select: Mock<(...args: unknown[]) => QueryChain>;
  eq: Mock<(...args: unknown[]) => QueryChain>;
  in: Mock<(...args: unknown[]) => QueryChain>;
  gte: Mock<(...args: unknown[]) => QueryChain>;
  gt: Mock<(...args: unknown[]) => QueryChain>;
  lte: Mock<(...args: unknown[]) => QueryChain>;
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

function chain(result: unknown, count?: number, error: unknown = null) {
  const resolved: QueryResult =
    count !== undefined ? { data: result, count, error } : { data: result, error };
  const promise = Promise.resolve(resolved);
  const terminal = vi.fn().mockResolvedValue(resolved);
  const c: QueryChain = {
    select: vi.fn(() => c),
    eq: vi.fn(() => c),
    in: vi.fn(() => c),
    gte: vi.fn(() => c),
    gt: vi.fn(() => c),
    lte: vi.fn(() => c),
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

/** A provider row as the pool read sees it; `null` when Stripe bills nothing. */
function mirror(overrides: Partial<PoolSubscription> = {}): PoolSubscription {
  return {
    subscriptionId: 'sub_1',
    quantity: 5,
    currentPeriodEnd: '2027-02-01T00:00:00Z',
    cancelAtPeriodEnd: false,
    snapshotGeneration: 3,
    priceId: 'price_ai_lite',
    planKey: 'ai_lite',
    pendingQuantity: null,
    pendingQuantityAt: null,
    pendingPlanKey: null,
    ...overrides,
  };
}

/** The field error a total below `assigned` answers. */
function tooSmall() {
  return failure('UNPROCESSABLE_ENTITY', [
    { code: 'custom', message: ValidationErrorCode.TOO_SMALL, path: ['total'] },
  ]);
}

/** A licence tier as the catalog read returns it. */
function licenceTier(
  key: string,
  priceMonthly: number,
  sortOrder: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    key,
    name: `StudiQ ${key}`,
    price_monthly: priceMonthly,
    sort_order: sortOrder,
    currency: 'PLN',
    is_active: true,
    scope: 'personal',
    sales_channels: ['seat_pool'],
    plan_entitlements: [
      { entitlement_key: 'ai.chat', entitlement_catalog: { seat_eligible: true } },
    ],
    ...overrides,
  };
}
describe('SeatService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  const orgId = '00000000-0000-4000-8000-000000000001';
  const ctx: RequestContext = {
    userId: 'test-user-id',
    accountType: 'manager',
    traceId: 't',
    url: '',
    method: 'GET',
    activeOrgId: orgId,
    orgRoleId: 'role-id',
    groupIds: [],
    permissionScopes: {},
  };
  let gateway: PaymentGateway;
  let quantities: SeatPoolQuantityRepository;
  let billing: Pick<StripeBillingRepository, 'findCustomer'>;
  let service: SeatService;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    gateway = asJson<PaymentGateway>({
      driver: 'mock',
      livemode: false,
      previewQuantity: vi.fn().mockResolvedValue(
        success({
          direction: 'upgrade',
          currentPlanKey: 'ai_lite',
          targetPlanKey: 'ai_lite',
          amountDue: 1999,
          currency: 'PLN',
          effectiveAt: '2026-11-29T00:00:00.000Z',
          targetQuantity: 3,
          resumesAtPeriodEnd: false,
          replacesPendingPlanKey: null,
          blockedBySchedule: false,
        }),
      ),
      changeQuantity: vi.fn().mockResolvedValue(success({ status: 'applied' })),
      previewPoolTier: vi.fn().mockResolvedValue(
        success({
          direction: 'upgrade',
          currentPlanKey: 'ai_lite',
          targetPlanKey: 'ai_pro',
          amountDue: 6000,
          currency: 'PLN',
          effectiveAt: '2026-11-29T00:00:00.000Z',
          targetQuantity: 3,
          resumesAtPeriodEnd: false,
          replacesPendingPlanKey: null,
          blockedBySchedule: false,
        }),
      ),
      changePoolTier: vi.fn().mockResolvedValue(success({ status: 'applied' })),
      releaseQuantitySchedule: vi.fn().mockResolvedValue(success({ released: true })),
    });
    quantities = asJson<SeatPoolQuantityRepository>({
      findPoolSubscription: vi.fn().mockResolvedValue(success(null)),
      findPoolSubscriptions: vi.fn().mockResolvedValue(success(new Map())),
      applyQuantity: vi.fn().mockResolvedValue(success('applied')),
      setPendingQuantity: vi.fn().mockResolvedValue(success(undefined)),
      setScheduledPendingQuantity: vi.fn().mockResolvedValue(success('applied')),
      clearPendingQuantityIfApplied: vi.fn().mockResolvedValue(success(undefined)),
      setTotal: vi.fn().mockResolvedValue(success('applied')),
      applySeatPoolTier: vi.fn().mockResolvedValue(success('applied')),
      setPoolPlanKey: vi.fn().mockResolvedValue(success('applied')),
      setPendingPlanKey: vi.fn().mockResolvedValue(success(undefined)),
      clearPendingPlanKeyIfApplied: vi.fn().mockResolvedValue(success(undefined)),
    });
    billing = asJson<Pick<StripeBillingRepository, 'findCustomer' | 'findListedPrice'>>({
      findCustomer: vi.fn().mockResolvedValue(success({ stripeCustomerId: 'cus_1' })),
      findListedPrice: vi.fn().mockResolvedValue(
        success({
          planKey: 'ai_pro',
          stripePriceId: 'price_ai_pro',
          currency: 'PLN',
          unitAmount: 3999,
          interval: 'month',
          active: true,
        }),
      ),
    });
    service = new SeatService(
      () => Promise.resolve(mock),
      () => gateway,
      quantities,
      billing,
      () => mock,
    );
  });

  describe('listPools', () => {
    it('returns pools for active org and hides a cancelled (zero) pool', async () => {
      const liveRows = [{ id: 'pool-1', plan_key: 'launch', total: 1, assigned: 0 }];

      const query = chain(liveRows);
      // The list reads the pools, the tier quota, the active windows and their
      // holds. Only the pool read is a live row here.
      mock.from.mockImplementation((table: string) => {
        if (table === 'plan_limits') return chain([{ plan_key: 'launch', limit_value: 0 }]);
        if (table === 'ai_usage_windows') return chain([]);
        return query;
      });

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.pools).toHaveLength(1);
      expect(result.data.pools[0]).toEqual({
        id: 'pool-1',
        planKey: 'launch',
        total: 1,
        assigned: 0,
        quantity: 1,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        rightSizeTarget: null,
        overAssigned: false,
        pendingQuantity: null,
        pendingQuantityAt: null,
        pendingPlanKey: null,
        windows: {
          session: { kind: 'session', used: 0, limit: 0 },
          week: { kind: 'week', used: 0, limit: 0 },
          month: { kind: 'month', used: 0, limit: 0 },
        },
        binding: 'session',
      });
      expect(mock.from).toHaveBeenCalledWith('org_seat_pools');
      // A cancelled pool keeps `total = 0` and no assignments as history; it
      // must not reach the page's live list, which locks a tier that has a pool
      // (#1511).
      expect(query.or).toHaveBeenCalledWith('total.neq.0,assigned.neq.0');
    });

    it('reports a zero-total history row as held, never as a live pool', async () => {
      const live = chain([{ id: 'pool-1', plan_key: 'ai_lite', total: 3, assigned: 1 }]);
      const held = chain([{ plan_key: 'ai_lite' }, { plan_key: 'ai_pro' }]);
      let poolReads = 0;
      mock.from.mockImplementation((table: string) => {
        if (table === 'org_seat_pools') {
          poolReads += 1;
          return poolReads === 1 ? live : held;
        }
        if (table === 'plan_limits') return chain([{ plan_key: 'ai_lite', limit_value: 100_000 }]);
        if (table === 'ai_usage_windows') {
          return chain([{ id: 'w-month', pool_id: 'pool-1', kind: 'month', used: 5000 }]);
        }
        return chain(null);
      });

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.pools.map((pool) => pool.planKey)).toEqual(['ai_lite']);
      // The page renders the licence's month from the window and the tier quota.
      expect(result.data.pools[0]?.windows.month).toMatchObject({ used: 5000, limit: 300_000 });
      expect(result.data.pools[0]?.windows.session).toMatchObject({ used: 0, limit: 15_000 });
      // `ai_pro` holds only the cancelled row: the page must offer a re-buy
      // there, because the server refuses a move onto a held tier.
      expect(result.data.heldPlanKeys).toEqual(['ai_lite', 'ai_pro']);
    });

    it('adds the open holds to the pool windows', async () => {
      mock.from.mockImplementation((table: string) => {
        if (table === 'org_seat_pools') {
          return chain([{ id: 'pool-1', plan_key: 'ai_lite', total: 1, assigned: 1 }]);
        }
        if (table === 'plan_limits') return chain([{ plan_key: 'ai_lite', limit_value: 100_000 }]);
        if (table === 'ai_usage_windows') {
          return chain([{ id: 'w-month', pool_id: 'pool-1', kind: 'month', used: 5000 }]);
        }
        if (table === 'ai_token_reservation_windows') {
          return chain([{ window_id: 'w-month', reserved: 32_768 }]);
        }
        return chain(null);
      });

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      // The card and the chat gate must agree while a stream is in flight.
      expect(result.data.pools[0]?.windows.month.used).toBe(37_768);
    });

    it('derives the allowance from the paid count and keeps an unlimited quota unlimited', async () => {
      mock.from.mockImplementation((table: string) => {
        if (table === 'org_seat_pools') {
          return chain([
            { id: 'pool-1', plan_key: 'ai_lite', total: 5, assigned: 1 },
            { id: 'pool-2', plan_key: 'ai_pro', total: 2, assigned: 1 },
          ]);
        }
        if (table === 'plan_limits') {
          return chain([
            { plan_key: 'ai_lite', limit_value: 100_000 },
            { plan_key: 'ai_pro', limit_value: -1 },
          ]);
        }
        if (table === 'ai_usage_windows') return chain([]);
        return chain(null);
      });
      // The provider bills fewer seats than the pool's total, so the allowance
      // follows what the org pays.
      vi.mocked(quantities.findPoolSubscriptions).mockResolvedValue(
        success(new Map([['pool-1', mirror({ quantity: 2 })]])),
      );

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.pools[0]?.windows.month).toMatchObject({ limit: 200_000 });
      // `-1 × seats` would be a negative cap; unlimited stays `-1`.
      expect(result.data.pools[1]?.windows.month).toMatchObject({ limit: -1 });
      expect(result.data.pools[1]?.binding).toBeNull();
    });

    it('proposes the assigned count when the pool has spare paid seats', async () => {
      mock.from.mockReturnValue(
        chain([{ id: 'pool-1', plan_key: 'ai_lite', total: 5, assigned: 3 }]),
      );

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.pools[0]?.rightSizeTarget).toBe(3);
    });

    it('proposes nothing when the paid count equals the assignments', async () => {
      mock.from.mockReturnValue(
        chain([{ id: 'pool-1', plan_key: 'ai_lite', total: 3, assigned: 3 }]),
      );

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.pools[0]?.rightSizeTarget).toBeNull();
    });

    it('never proposes a zero target: an empty pool is a cancellation, not a right-size', async () => {
      mock.from.mockReturnValue(
        chain([{ id: 'pool-1', plan_key: 'ai_lite', total: 5, assigned: 0 }]),
      );

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.pools[0]?.rightSizeTarget).toBeNull();
    });

    it('exposes a scheduled reduction and suppresses the same right-size proposal', async () => {
      mock.from.mockReturnValue(
        chain([{ id: 'pool-1', plan_key: 'ai_lite', total: 5, assigned: 3 }]),
      );
      vi.mocked(quantities.findPoolSubscriptions).mockResolvedValueOnce(
        success(
          new Map([
            ['pool-1', mirror({ pendingQuantity: 3, pendingQuantityAt: '2027-02-01T00:00:00Z' })],
          ]),
        ),
      );

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.pools[0]).toMatchObject({
        pendingQuantity: 3,
        pendingQuantityAt: '2027-02-01T00:00:00Z',
        // The nudge must not offer the reduction that is already scheduled.
        rightSizeTarget: null,
      });
    });

    it('reads the provider quantity on the service client and reports a mismatch', async () => {
      mock.from.mockReturnValue(
        chain([{ id: 'pool-1', plan_key: 'ai_lite', total: 5, assigned: 3 }]),
      );
      vi.mocked(quantities.findPoolSubscriptions).mockResolvedValueOnce(
        success(new Map([['pool-1', mirror({ quantity: 2 })]])),
      );

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      // `billing_subscriptions` is visible only to the billing manager, so the
      // read is scoped by the service client, not the caller's session.
      expect(quantities.findPoolSubscriptions).toHaveBeenCalledWith(orgId, ['pool-1'], false);
      expect(result.data.pools[0]).toMatchObject({
        quantity: 2,
        currentPeriodEnd: '2027-02-01T00:00:00Z',
        overAssigned: true,
        // The target still comes from the product total, not the mismatch.
        rightSizeTarget: 3,
      });
    });

    it('propagates a provider mirror read failure', async () => {
      mock.from.mockReturnValue(
        chain([{ id: 'pool-1', plan_key: 'ai_lite', total: 5, assigned: 3 }]),
      );
      vi.mocked(quantities.findPoolSubscriptions).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const result = await service.listPools(ctx);

      expect(result).toEqual(failure('INTERNAL_SERVER'));
    });

    it('returns empty pools and no held tier when nothing exists', async () => {
      mock.from.mockReturnValue(chain([]));

      const result = await service.listPools(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data).toEqual({ pools: [], heldPlanKeys: [] });
    });

    it('returns FORBIDDEN when no activeOrgId', async () => {
      const noOrgCtx = { ...ctx, activeOrgId: null };

      const result = await service.listPools(noOrgCtx);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('FORBIDDEN');
    });

    it('returns INTERNAL_SERVER on DB error', async () => {
      mock.from.mockReturnValue(chain(null, undefined, { message: 'DB error', code: 'XXX' }));

      const result = await service.listPools(ctx);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('addPool', () => {
    const input = { planKey: 'pro', quantity: 5 };

    /** A personal, active plan whose keys are all seat-eligible (catalog embed). */
    const licencePlan = {
      key: 'pro',
      is_active: true,
      scope: 'personal',
      sales_channels: ['seat_pool'],
      plan_entitlements: [
        { entitlement_key: 'flashcards', entitlement_catalog: { seat_eligible: true } },
        { entitlement_key: 'ai.chat', entitlement_catalog: { seat_eligible: true } },
      ],
    };

    it('refuses a direct pool write when Stripe bills (#1511)', async () => {
      // A production manager must buy seats through checkout; a direct write
      // would create a free pool.
      const stripeService = new SeatService(
        () => Promise.resolve(mock),
        () => asJson<PaymentGateway>({ driver: 'stripe', livemode: false }),
      );
      mock.from.mockReturnValue(chain(null));

      const result = await stripeService.addPool(ctx, input);

      expect(result).toEqual(failure('SERVICE_UNAVAILABLE'));
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('creates a pool when the plan is a valid licence and none exists for it', async () => {
      const plan = chain(licencePlan);
      const read = chain(null);
      const write = chain({ id: 'pool-1', plan_key: 'pro', total: 5, assigned: 0 });
      mock.from.mockReturnValueOnce(plan).mockReturnValueOnce(read).mockReturnValueOnce(write);

      const result = await service.addPool(ctx, input);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data).toEqual({
        id: 'pool-1',
        planKey: 'pro',
        total: 5,
        assigned: 0,
        quantity: 5,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        rightSizeTarget: null,
        overAssigned: false,
        pendingQuantity: null,
        pendingQuantityAt: null,
        pendingPlanKey: null,
      });
      expect(write.insert).toHaveBeenCalledWith({
        organization_id: orgId,
        plan_key: 'pro',
        total: 5,
      });
      expect(write.update).not.toHaveBeenCalled();
    });

    it('increments an existing pool', async () => {
      const plan = chain(licencePlan);
      const read = chain({ id: 'pool-1', total: 5 });
      const write = chain({ id: 'pool-1', plan_key: 'pro', total: 8, assigned: 0 });
      mock.from.mockReturnValueOnce(plan).mockReturnValueOnce(read).mockReturnValueOnce(write);

      const result = await service.addPool(ctx, { planKey: 'pro', quantity: 3 });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.total).toBe(8);
      expect(write.update).toHaveBeenCalledWith({ total: 8 });
    });

    it('accepts an increment that lands exactly on the int4 bound', async () => {
      const plan = chain(licencePlan);
      const read = chain({ id: 'pool-1', total: 5 });
      const write = chain({
        id: 'pool-1',
        plan_key: 'pro',
        total: MAX_SEAT_POOL_TOTAL,
        assigned: 0,
      });
      mock.from.mockReturnValueOnce(plan).mockReturnValueOnce(read).mockReturnValueOnce(write);

      const result = await service.addPool(ctx, {
        planKey: 'pro',
        quantity: MAX_SEAT_POOL_TOTAL - 5,
      });

      expect(result.success).toBe(true);
      expect(write.update).toHaveBeenCalledWith({ total: MAX_SEAT_POOL_TOTAL });
    });

    it('rejects an increment that would overflow int4 without writing (#266)', async () => {
      const plan = chain(licencePlan);
      const read = chain({ id: 'pool-1', total: 5 });
      mock.from.mockReturnValueOnce(plan).mockReturnValueOnce(read);

      const result = await service.addPool(ctx, {
        planKey: 'pro',
        quantity: MAX_SEAT_POOL_TOTAL,
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result.details?.[0]?.message).toBe(ValidationErrorCode.TOO_BIG);
      expect(result.details?.[0]?.path).toEqual(['quantity']);
      // No write attempt: a third table call would have no mock and throw.
      expect(read.update).not.toHaveBeenCalled();
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('returns FORBIDDEN when no activeOrgId', async () => {
      const noOrgCtx = { ...ctx, activeOrgId: null };

      const result = await service.addPool(noOrgCtx, input);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('FORBIDDEN');
    });

    it('refuses an organization-scope plan (campus) before writing — a pool is a licence of a personal plan (D15/D32)', async () => {
      const orgPlan = {
        key: 'campus',
        is_active: true,
        scope: 'organization',
        sales_channels: ['individual'],
        plan_entitlements: [
          { entitlement_key: 'flashcards', entitlement_catalog: { seat_eligible: true } },
        ],
      };
      // A benign default for any query that runs *after* a removed guard: the
      // refusal must fail on its assertion below, not on a mock that returns
      // nothing for a read the guard should have prevented.
      mock.from.mockReturnValue(chain(null));
      mock.from.mockReturnValueOnce(chain(orgPlan));

      const result = await service.addPool(ctx, { planKey: 'campus', quantity: 2 });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result.details?.[0]?.message).toBe(ValidationErrorCode.INVALID_INPUT);
      expect(result.details?.[0]?.path).toEqual(['planKey']);
      expect(mock.from).toHaveBeenCalledTimes(1);
    });

    it('refuses a personal plan that is not sold as a seat pool (#1511)', async () => {
      const individualPlan = {
        key: 'plus',
        is_active: true,
        scope: 'personal',
        sales_channels: ['individual'],
        plan_entitlements: [
          { entitlement_key: 'ai.chat', entitlement_catalog: { seat_eligible: true } },
        ],
      };
      mock.from.mockReturnValue(chain(null));
      mock.from.mockReturnValueOnce(chain(individualPlan));

      const result = await service.addPool(ctx, { planKey: 'plus', quantity: 2 });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result.details?.[0]?.path).toEqual(['planKey']);
      expect(mock.from).toHaveBeenCalledTimes(1);
    });

    it('accepts a plan sold on the seat_pool channel (ai_lite) (#1511)', async () => {
      const licence = {
        key: 'ai_lite',
        is_active: true,
        scope: 'personal',
        sales_channels: ['seat_pool'],
        plan_entitlements: [
          { entitlement_key: 'ai.chat', entitlement_catalog: { seat_eligible: true } },
        ],
      };
      mock.from
        .mockReturnValueOnce(chain(licence))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain({ id: 'pool-1', plan_key: 'ai_lite', total: 3, assigned: 0 }));

      const result = await service.addPool(ctx, { planKey: 'ai_lite', quantity: 3 });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data).toMatchObject({
        id: 'pool-1',
        planKey: 'ai_lite',
        total: 3,
        assigned: 0,
      });
    });

    it('refuses a plan with a non-seat-eligible entitlement key, reading seatEligible from the live catalog (D33)', async () => {
      const brandedPlan = {
        key: 'hub',
        is_active: true,
        scope: 'personal',
        sales_channels: ['seat_pool'],
        plan_entitlements: [
          { entitlement_key: 'flashcards', entitlement_catalog: { seat_eligible: true } },
          { entitlement_key: 'branding', entitlement_catalog: { seat_eligible: false } },
        ],
      };
      mock.from.mockReturnValue(chain(null));
      mock.from.mockReturnValueOnce(chain(brandedPlan));

      const result = await service.addPool(ctx, { planKey: 'hub', quantity: 2 });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result.details?.[0]?.path).toEqual(['planKey']);
      expect(mock.from).toHaveBeenCalledTimes(1);
    });

    it('refuses a plan with no entitlements — not a licence (D33)', async () => {
      const emptyPlan = {
        key: 'empty',
        is_active: true,
        scope: 'personal',
        sales_channels: ['seat_pool'],
        plan_entitlements: [],
      };
      mock.from.mockReturnValue(chain(null));
      mock.from.mockReturnValueOnce(chain(emptyPlan));

      const result = await service.addPool(ctx, { planKey: 'empty', quantity: 2 });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result.details?.[0]?.path).toEqual(['planKey']);
    });

    it('refuses an inactive or unknown plan before writing (#1145)', async () => {
      const inactive = chain({
        key: 'pro',
        is_active: false,
        scope: 'personal',
        sales_channels: ['seat_pool'],
        plan_entitlements: licencePlan.plan_entitlements,
      });
      mock.from.mockReturnValueOnce(inactive);

      const inactiveResult = await service.addPool(ctx, input);
      expect(inactiveResult.success).toBe(false);
      if (!inactiveResult.success) expect(inactiveResult.error).toBe('UNPROCESSABLE_ENTITY');

      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.addPool(ctx, { planKey: 'not-a-plan', quantity: 2 });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result.details?.[0]?.message).toBe(ValidationErrorCode.INVALID_INPUT);
      expect(result.details?.[0]?.path).toEqual(['planKey']);
      expect(mock.from).toHaveBeenCalledTimes(2);
    });
  });

  /**
   * The pool and plan reads `previewPoolQuantity` and `changePoolQuantity`
   * share before they price the change.
   */
  function seedPool(total: number, assigned: number) {
    mock.from
      .mockReturnValueOnce(chain({ id: 'pool-1', plan_key: 'ai_lite', total, assigned }))
      .mockReturnValueOnce(
        chain({ key: 'ai_lite', name: 'StudiQ AI Lite', price_monthly: 1999, currency: 'PLN' }),
      );
  }

  describe('previewPoolQuantity', () => {
    it('returns the provider preview for the resolved target', async () => {
      seedPool(5, 3);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));

      const result = await service.previewPoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toMatchObject({ success: true, data: { amountDue: 1999 } });
      expect(gateway.previewQuantity).toHaveBeenCalledWith(
        expect.objectContaining({
          subscriptionId: 'sub_1',
          customerId: 'cus_1',
          poolId: 'pool-1',
          planKey: 'ai_lite',
          planName: 'StudiQ AI Lite',
          currentPriceId: 'price_ai_lite',
          currentQuantity: 5,
          targetQuantity: 3,
          unitAmount: 1999,
          snapshotGeneration: 3,
          locale: 'pl',
        }),
      );
      // Read-only: nothing is written.
      expect(quantities.applyQuantity).not.toHaveBeenCalled();
    });

    it('carries the requested locale into hosted Checkout', async () => {
      seedPool(5, 3);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));

      await service.previewPoolQuantity(ctx, 'pool-1', { total: 3, locale: 'en' });

      expect(gateway.previewQuantity).toHaveBeenCalledWith(
        expect.objectContaining({ locale: 'en' }),
      );
    });

    it('refuses a total below the assigned count as 422 without asking the provider', async () => {
      seedPool(5, 3);

      const result = await service.previewPoolQuantity(ctx, 'pool-1', { total: 2 });

      expect(result).toEqual(tooSmall());
      expect(gateway.previewQuantity).not.toHaveBeenCalled();
    });

    it('refuses an over-assigned pool as 409 without asking the provider', async () => {
      seedPool(5, 3);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ quantity: 2 })),
      );

      const result = await service.previewPoolQuantity(ctx, 'pool-1', { total: 5 });

      expect(result).toEqual(failure('CONFLICT'));
      expect(gateway.previewQuantity).not.toHaveBeenCalled();
    });

    it('refuses a Stripe pool with no mirror: nobody would charge the change', async () => {
      gateway = asJson<PaymentGateway>({ ...gateway, driver: 'stripe' });
      seedPool(5, 3);

      const result = await service.previewPoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(failure('CONFLICT'));
      expect(gateway.previewQuantity).not.toHaveBeenCalled();
    });

    it('returns NOT_FOUND for a pool of another organization', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.previewPoolQuantity(ctx, 'pool-x', { total: 3 });

      expect(result).toEqual(failure('NOT_FOUND'));
    });
  });

  describe('changePoolQuantity', () => {
    it('writes the total directly when no provider bills the pool (mock)', async () => {
      seedPool(5, 1);

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 2 });

      expect(result).toEqual(success({ status: 'applied' }));
      expect(quantities.setTotal).toHaveBeenCalledWith('pool-1', 2);
      expect(quantities.applyQuantity).not.toHaveBeenCalled();
    });

    it('answers NOT_FOUND when the mock write touches no row', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.setTotal).mockResolvedValueOnce(success('missing'));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 2 });

      expect(result).toEqual(failure('NOT_FOUND'));
    });

    it('moves the mirror and the pool in one statement fenced on the generation', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(success({ status: 'applied' }));
      expect(quantities.applyQuantity).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        expectedGeneration: 3,
        quantity: 3,
      });
    });

    it('keeps the marker of a schedule a no-op change did not release', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ pendingQuantity: 3, pendingQuantityAt: '2027-02-01T00:00:00Z' })),
      );
      vi.mocked(gateway.changeQuantity).mockResolvedValueOnce(success({ status: 'applied' }));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 5 });

      expect(result).toEqual(success({ status: 'applied' }));
      expect(quantities.clearPendingQuantityIfApplied).not.toHaveBeenCalled();
    });

    it('clears the marker when an explicit no-op released the schedule', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ pendingQuantity: 3, pendingQuantityAt: '2027-02-01T00:00:00Z' })),
      );
      vi.mocked(gateway.changeQuantity).mockResolvedValueOnce(
        success({ status: 'applied', releasedSchedule: true }),
      );

      await service.changePoolQuantity(ctx, 'pool-1', { total: 5 });

      expect(quantities.clearPendingQuantityIfApplied).toHaveBeenCalledWith('sub_1', 3);
    });

    it('reports a lost fence as 409 instead of overwriting a newer snapshot', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(quantities.applyQuantity).mockResolvedValueOnce(success('stale'));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(failure('CONFLICT'));
    });

    it('reports the table floor as 422 when an assignment won the race', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(quantities.applyQuantity).mockResolvedValueOnce(success('below_assigned'));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(tooSmall());
    });

    it('propagates an apply failure', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(quantities.applyQuantity).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(failure('INTERNAL_SERVER'));
    });

    it('refuses an over-assigned pool as 409 and writes nothing', async () => {
      seedPool(5, 3);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ quantity: 2 })),
      );

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 5 });

      expect(result).toEqual(failure('CONFLICT'));
      expect(gateway.changeQuantity).not.toHaveBeenCalled();
      expect(quantities.applyQuantity).not.toHaveBeenCalled();
      expect(quantities.setTotal).not.toHaveBeenCalled();
    });

    it('refuses a Stripe pool with no mirror as 409 and writes nothing', async () => {
      gateway = asJson<PaymentGateway>({ ...gateway, driver: 'stripe' });
      seedPool(5, 1);
      // A benign write chain: the refusal must fail on its assertion, not on a
      // mock that a removed guard never asked for.
      mock.from.mockReturnValue(chain(null));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(failure('CONFLICT'));
      expect(gateway.changeQuantity).not.toHaveBeenCalled();
    });

    it('refuses a Stripe pool whose customer mapping is gone', async () => {
      gateway = asJson<PaymentGateway>({ ...gateway, driver: 'stripe' });
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(billing.findCustomer).mockResolvedValueOnce(success(null));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(failure('CONFLICT'));
      expect(gateway.changeQuantity).not.toHaveBeenCalled();
    });

    it('never writes the pool before an increase is paid', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(gateway.changeQuantity).mockResolvedValueOnce(
        success({
          status: 'payment_required',
          checkoutUrl: 'https://checkout.test/cs_q',
          sessionId: 'cs_q',
        }),
      );

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(
        success({
          status: 'payment_required',
          checkoutUrl: 'https://checkout.test/cs_q',
          sessionId: 'cs_q',
        }),
      );
      expect(quantities.applyQuantity).not.toHaveBeenCalled();
      expect(quantities.setTotal).not.toHaveBeenCalled();
    });

    it('keeps a pending reduction while an increase awaits payment', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ pendingQuantity: 3, pendingQuantityAt: '2027-02-01T00:00:00Z' })),
      );
      vi.mocked(gateway.changeQuantity).mockResolvedValueOnce(
        success({ status: 'payment_required', checkoutUrl: 'https://checkout.test/cs_q' }),
      );

      await service.changePoolQuantity(ctx, 'pool-1', { total: 4 });

      // Abandoning the checkout must not cancel the scheduled decrease: the
      // provider releases it only when the payment completes.
      expect(quantities.clearPendingQuantityIfApplied).not.toHaveBeenCalled();
      expect(quantities.applyQuantity).not.toHaveBeenCalled();
    });

    it('releases the schedule and fails when the scheduled marker cannot be written', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(gateway.changeQuantity).mockResolvedValueOnce(
        success({ status: 'scheduled', effectiveAt: '2027-02-01T00:00:00.000Z' }),
      );
      vi.mocked(quantities.setScheduledPendingQuantity).mockResolvedValueOnce(
        failure('INTERNAL_SERVER'),
      );
      const releaseQuantitySchedule = vi.fn().mockResolvedValue(success({ released: true }));
      gateway = asJson<PaymentGateway>({ ...gateway, releaseQuantitySchedule });

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(failure('SERVICE_UNAVAILABLE'));
      expect(releaseQuantitySchedule).toHaveBeenCalledWith({
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
      });
    });

    it('refuses a reduction a concurrent assignment outgrew and releases its schedule', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(gateway.changeQuantity).mockResolvedValueOnce(
        success({ status: 'scheduled', effectiveAt: '2027-02-01T00:00:00.000Z' }),
      );
      // The marker function re-checks `assigned` under the pool row lock and
      // answers `below_assigned`: an assignment committed between the schedule
      // and the marker write.
      vi.mocked(quantities.setScheduledPendingQuantity).mockResolvedValueOnce(
        success('below_assigned'),
      );
      const releaseQuantitySchedule = vi.fn().mockResolvedValue(success({ released: true }));
      gateway = asJson<PaymentGateway>({ ...gateway, releaseQuantitySchedule });

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(tooSmall());
      // The schedule it just created must not outlive the refusal, and no marker
      // is written: the pool then keeps no pending reduction.
      expect(releaseQuantitySchedule).toHaveBeenCalledWith({
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
      });
      expect(quantities.setPendingQuantity).not.toHaveBeenCalled();
    });

    it('schedules a reduction and records the marker under the pool lock', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(gateway.changeQuantity).mockResolvedValueOnce(
        success({ status: 'scheduled', effectiveAt: '2027-02-01T00:00:00.000Z' }),
      );

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(
        success({ status: 'scheduled', effectiveAt: '2027-02-01T00:00:00.000Z' }),
      );
      expect(quantities.setScheduledPendingQuantity).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        quantity: 3,
        at: '2027-02-01T00:00:00.000Z',
      });
      // The higher paid count stays until the renewal; nothing is written now.
      expect(quantities.applyQuantity).not.toHaveBeenCalled();
      expect(quantities.setTotal).not.toHaveBeenCalled();
    });

    it('maps the table check on the mock write to 422, not a database error (#1068)', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.setTotal).mockResolvedValueOnce(success('below_assigned'));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 2 });

      expect(result).toEqual(tooSmall());
    });

    it('keeps an unrelated write failure a generic 400, not "total too small" (#1145)', async () => {
      seedPool(5, 1);
      vi.mocked(quantities.setTotal).mockResolvedValueOnce(failure('BAD_REQUEST'));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 2 });

      expect(result).toEqual(failure('BAD_REQUEST'));
    });

    it('returns SERVICE_UNAVAILABLE when the licence plan is unpriced', async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: 'pool-1', plan_key: 'ai_lite', total: 5, assigned: 1 }))
        .mockReturnValueOnce(chain({ key: 'ai_lite', price_monthly: null, currency: 'PLN' }));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(failure('SERVICE_UNAVAILABLE'));
    });

    it('returns FORBIDDEN when no activeOrgId', async () => {
      const result = await service.changePoolQuantity({ ...ctx, activeOrgId: null }, 'pool-1', {
        total: 3,
      });

      expect(result).toEqual(failure('FORBIDDEN'));
    });

    it('returns INTERNAL_SERVER on a pool read error', async () => {
      mock.from.mockReturnValueOnce(chain(null, undefined, { message: 'DB error', code: 'XXX' }));

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 3 });

      expect(result).toEqual(failure('INTERNAL_SERVER'));
    });
  });

  /**
   * The four reads `resolveTierChange` performs, in order: the pool, its source
   * tier, the target tier and any existing row on the target tier.
   */
  function seedTierChange(input: {
    pool?: { id: string; plan_key: string; total: number; assigned: number };
    source?: Record<string, unknown>;
    target?: Record<string, unknown> | null;
    existingTarget?: { id: string } | null;
  }) {
    mock.from
      .mockReturnValueOnce(
        chain(input.pool ?? { id: 'pool-1', plan_key: 'ai_lite', total: 3, assigned: 1 }),
      )
      .mockReturnValueOnce(chain(input.source ?? licenceTier('ai_lite', 1999, 9)))
      .mockReturnValueOnce(
        chain(input.target === undefined ? licenceTier('ai_pro', 3999, 10) : input.target),
      )
      .mockReturnValueOnce(chain(input.existingTarget ?? null));
  }

  describe('previewPoolTier and changePoolTier (#1511 PR5)', () => {
    it('previews the target tier for the pool seats, keeping the count', async () => {
      seedTierChange({});
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ quantity: 3, snapshotGeneration: 4 })),
      );

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toMatchObject({ success: true, data: { amountDue: 6000 } });
      expect(gateway.previewPoolTier).toHaveBeenCalledWith(
        expect.objectContaining({
          poolId: 'pool-1',
          fromPlanKey: 'ai_lite',
          targetPlanKey: 'ai_pro',
          targetPriceId: 'mock_price_ai_pro',
          currentPriceId: 'price_ai_lite',
          quantity: 3,
          unitAmount: 3999,
          currentUnitAmount: 1999,
          direction: 'upgrade',
          snapshotGeneration: 4,
          locale: 'pl',
        }),
      );
      // Read-only: nothing is rekeyed.
      expect(quantities.applySeatPoolTier).not.toHaveBeenCalled();
      expect(quantities.setPoolPlanKey).not.toHaveBeenCalled();
    });

    it('refuses a target that is not a licence with a planKey field error', async () => {
      seedTierChange({ target: licenceTier('hub', 29900, 7, { scope: 'organization' }) });

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'hub' });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result.details?.[0]?.path).toEqual(['planKey']);
      expect(gateway.previewPoolTier).not.toHaveBeenCalled();
    });

    it('refuses the tier the pool already bills', async () => {
      seedTierChange({ target: licenceTier('ai_lite', 1999, 9) });

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'ai_lite' });

      expect(result).toEqual(failure('BAD_REQUEST'));
    });

    it('refuses a move when the organization already has a row for the target tier', async () => {
      seedTierChange({ existingTarget: { id: 'pool-old' } });

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(failure('CONFLICT'));
      expect(gateway.previewPoolTier).not.toHaveBeenCalled();
    });

    it('refuses a cancelling pool', async () => {
      seedTierChange({});
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ cancelAtPeriodEnd: true })),
      );

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(failure('CONFLICT'));
    });

    it('refuses an over-assigned pool', async () => {
      seedTierChange({ pool: { id: 'pool-1', plan_key: 'ai_lite', total: 3, assigned: 3 } });
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ quantity: 1 })),
      );

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(failure('CONFLICT'));
    });

    it('refuses a move while a seat reduction is scheduled', async () => {
      seedTierChange({});
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ pendingQuantity: 2, pendingQuantityAt: '2027-02-01T00:00:00Z' })),
      );

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(failure('CONFLICT'));
      expect(gateway.previewPoolTier).not.toHaveBeenCalled();
    });

    it('refuses a second tier move while one is already scheduled', async () => {
      seedTierChange({});
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ pendingPlanKey: 'ai_max' })),
      );

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(failure('CONFLICT'));
    });

    it('refuses a quantity change while a tier move is scheduled', async () => {
      seedPool(3, 1);
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ pendingPlanKey: 'ai_pro' })),
      );

      const result = await service.changePoolQuantity(ctx, 'pool-1', { total: 5 });

      expect(result).toEqual(failure('CONFLICT'));
      expect(gateway.changeQuantity).not.toHaveBeenCalled();
    });

    it('fails closed when the catalog price and sort order disagree on direction', async () => {
      seedTierChange({
        source: licenceTier('ai_lite', 1999, 10),
        target: licenceTier('ai_pro', 3999, 5),
      });

      const result = await service.previewPoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(failure('SERVICE_UNAVAILABLE'));
      expect(gateway.previewPoolTier).not.toHaveBeenCalled();
    });

    it('rekeys a pool no provider bills through the direct write (mock)', async () => {
      seedTierChange({});

      const result = await service.changePoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(success({ status: 'applied' }));
      expect(quantities.setPoolPlanKey).toHaveBeenCalledWith('pool-1', 'ai_pro');
      expect(quantities.applySeatPoolTier).not.toHaveBeenCalled();
    });

    it('rekeys the pool and its mirror in one fenced write when a provider bills it', async () => {
      seedTierChange({});
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ quantity: 3, snapshotGeneration: 4 })),
      );

      const result = await service.changePoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(success({ status: 'applied' }));
      expect(quantities.applySeatPoolTier).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        expectedGeneration: 4,
        targetPlanKey: 'ai_pro',
        targetPriceId: 'mock_price_ai_pro',
        total: 3,
      });
    });

    it('reports a taken target as 409 and writes nothing else', async () => {
      seedTierChange({});
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(success(mirror()));
      vi.mocked(quantities.applySeatPoolTier).mockResolvedValueOnce(success('taken'));

      const result = await service.changePoolTier(ctx, 'pool-1', { planKey: 'ai_pro' });

      expect(result).toEqual(failure('CONFLICT'));
      // The rekey was the only local write it attempted; a refuse writes no
      // marker, no total and no plan key of its own.
      expect(quantities.applySeatPoolTier).toHaveBeenCalledTimes(1);
      expect(quantities.setPoolPlanKey).not.toHaveBeenCalled();
      expect(quantities.setTotal).not.toHaveBeenCalled();
      expect(quantities.setPendingPlanKey).not.toHaveBeenCalled();
      expect(quantities.clearPendingPlanKeyIfApplied).not.toHaveBeenCalled();
    });

    it('schedules a decrease and records the target tier marker', async () => {
      seedTierChange({
        pool: { id: 'pool-1', plan_key: 'ai_pro', total: 3, assigned: 1 },
        source: licenceTier('ai_pro', 3999, 10),
        target: licenceTier('ai_lite', 1999, 9),
      });
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ planKey: 'ai_pro', quantity: 3 })),
      );
      vi.mocked(gateway.changePoolTier).mockResolvedValueOnce(
        success({ status: 'scheduled', effectiveAt: '2027-02-01T00:00:00.000Z' }),
      );

      const result = await service.changePoolTier(ctx, 'pool-1', { planKey: 'ai_lite' });

      expect(result).toEqual(
        success({ status: 'scheduled', effectiveAt: '2027-02-01T00:00:00.000Z' }),
      );
      expect(quantities.setPendingPlanKey).toHaveBeenCalledWith('sub_1', 'ai_lite');
      // The pool key moves only when the provider bills the target.
      expect(quantities.applySeatPoolTier).not.toHaveBeenCalled();
    });

    it('releases the schedule when the tier marker cannot be written', async () => {
      seedTierChange({
        pool: { id: 'pool-1', plan_key: 'ai_pro', total: 3, assigned: 1 },
        source: licenceTier('ai_pro', 3999, 10),
        target: licenceTier('ai_lite', 1999, 9),
      });
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(mirror({ planKey: 'ai_pro' })),
      );
      vi.mocked(gateway.changePoolTier).mockResolvedValueOnce(
        success({ status: 'scheduled', effectiveAt: '2027-02-01T00:00:00.000Z' }),
      );
      vi.mocked(quantities.setPendingPlanKey).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const result = await service.changePoolTier(ctx, 'pool-1', { planKey: 'ai_lite' });

      expect(result).toEqual(failure('SERVICE_UNAVAILABLE'));
      expect(gateway.releaseQuantitySchedule).toHaveBeenCalledWith({
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
      });
    });

    it('releases a pending schedule and clears both markers', async () => {
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(
          mirror({
            pendingQuantity: 2,
            pendingQuantityAt: '2027-02-01T00:00:00Z',
            pendingPlanKey: 'ai_pro',
          }),
        ),
      );

      const result = await service.releasePoolSchedule(ctx, 'pool-1');

      expect(result).toEqual(success({ released: true }));
      expect(gateway.releaseQuantitySchedule).toHaveBeenCalledWith({
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
      });
      expect(quantities.setPendingQuantity).toHaveBeenCalledWith('sub_1', null, null);
      expect(quantities.setPendingPlanKey).toHaveBeenCalledWith('sub_1', null);
    });
  });

  /**
   * The roster and the usage read are three tables. Without a per-table answer
   * a roster fixture would also be read as windows or holds.
   */
  function seedRoster(rows: unknown[], windows: unknown[] = [], holds: unknown[] = []) {
    const roster = chain(rows);
    const windowRows = chain(windows);
    const holdRows = chain(holds);
    mock.from.mockImplementation((table: string) => {
      if (table === 'ai_usage_windows') return windowRows;
      if (table === 'ai_token_reservation_windows') return holdRows;
      return roster;
    });
  }

  describe('listAssignments', () => {
    it('returns assignments with plan and profile data', async () => {
      const dbRows = [
        {
          id: 'assign-1',
          user_id: 'user-1',
          pool_id: 'pool-1',
          assigned_at: '2024-01-01T00:00:00Z',
          pool: { plan_key: 'launch' },
          profile: { email: 'user@test.com', full_name: 'User One' },
        },
      ];

      seedRoster(dbRows);

      const result = await service.listAssignments(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toEqual({
        id: 'assign-1',
        userId: 'user-1',
        poolId: 'pool-1',
        planKey: 'launch',
        userEmail: 'user@test.com',
        userFullName: 'User One',
        assignedAt: '2024-01-01T00:00:00Z',
        tokensThisPeriod: 0,
        quota: null,
      });
    });

    it('returns empty array when no assignments', async () => {
      seedRoster([]);

      const result = await service.listAssignments(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data).toEqual([]);
    });

    it('handles nullable full_name', async () => {
      const dbRows = [
        {
          id: 'assign-2',
          user_id: 'user-2',
          pool_id: 'pool-1',
          assigned_at: '2024-01-01T00:00:00Z',
          pool: { plan_key: 'launch' },
          profile: { email: 'anon@test.com', full_name: null },
        },
      ];

      seedRoster(dbRows);

      const result = await service.listAssignments(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data[0]?.userFullName).toBeNull();
    });

    it('keeps an assignment whose profile is hidden by RLS (orphaned seat)', async () => {
      // `profiles` is RLS-narrowed to the caller's own row and to users who
      // share an organization. An assignment left behind by a removed member
      // must still be listed (#191 review-2-r3 B2) with an empty email/name so
      // the manager can unassign it; the embed is a left join.
      const dbRows = [
        {
          id: 'assign-orphan',
          user_id: 'user-orphan',
          pool_id: 'pool-1',
          assigned_at: '2024-01-01T00:00:00Z',
          pool: { plan_key: 'max' },
          profile: null,
        },
      ];

      seedRoster(dbRows);

      const result = await service.listAssignments(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data).toEqual([
        {
          id: 'assign-orphan',
          userId: 'user-orphan',
          poolId: 'pool-1',
          planKey: 'max',
          userEmail: '',
          userFullName: null,
          assignedAt: '2024-01-01T00:00:00Z',
          tokensThisPeriod: 0,
          quota: null,
        },
      ]);
    });

    it('reads the member billing-period window and the tier quota', async () => {
      seedRoster(
        [
          {
            id: 'assign-1',
            user_id: 'user-1',
            pool_id: 'pool-1',
            assigned_at: '2024-01-01T00:00:00Z',
            pool: {
              plan_key: 'ai_lite',
              subscription_plans: {
                plan_limits: [
                  { limit_key: 'max_ai_tokens_per_month', limit_value: 100000 },
                  { limit_key: 'max_flashcards', limit_value: 50 },
                ],
              },
            },
            profile: { email: 'user@test.com', full_name: 'User One' },
          },
        ],
        [{ id: 'w-month', user_id: 'user-1', kind: 'month', used: 460 }],
        [{ window_id: 'w-month', reserved: 40 }],
      );

      const result = await service.listAssignments(ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data[0]).toMatchObject({
        tokensThisPeriod: 500,
        quota: 100_000,
      });
    });

    it('returns FORBIDDEN when no activeOrgId', async () => {
      const noOrgCtx = { ...ctx, activeOrgId: null };

      const result = await service.listAssignments(noOrgCtx);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('FORBIDDEN');
    });
  });

  describe('assignSeat', () => {
    const input = {
      userId: 'user-to-assign',
      poolId: 'pool-1',
    };

    /** A personal-plan pool; the plan has no audience since #1193. */
    const personalPool = {
      id: 'pool-1',
      plan_key: 'pro',
      total: 5,
      assigned: 1,
    };

    it('assigns a seat on a personal-plan pool', async () => {
      const insertedRow = {
        id: 'assign-new',
        user_id: input.userId,
        pool_id: input.poolId,
        assigned_at: '2024-01-01T00:00:00Z',
      };

      mock.from.mockReturnValue(chain(null));
      mock.from
        .mockReturnValueOnce(chain(personalPool))
        .mockReturnValueOnce(chain({ user_id: input.userId, profiles: { email: 'user@test.com' } }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain(insertedRow));

      const result = await service.assignSeat(ctx, input);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data).toEqual({
        id: 'assign-new',
        userId: input.userId,
        poolId: input.poolId,
        planKey: 'pro',
        userEmail: 'user@test.com',
        assignedAt: '2024-01-01T00:00:00Z',
      });
    });

    it('returns NOT_FOUND when pool does not match org', async () => {
      mock.from.mockReturnValue(chain(null));
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.assignSeat(ctx, input);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('NOT_FOUND');
    });

    it('returns NOT_FOUND for a target who is not a member of the active org (#1146)', async () => {
      mock.from.mockReturnValue(chain(null));
      mock.from.mockReturnValueOnce(chain(personalPool)).mockReturnValueOnce(chain(null));

      const result = await service.assignSeat(ctx, input);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('NOT_FOUND');
      // Membership is the licence precondition; a profile row alone is not.
      expect(mock.from).toHaveBeenCalledWith('org_members');
      expect(mock.from).not.toHaveBeenCalledWith('profiles');
    });

    it('refuses a member whose profile embed is hidden by RLS as NOT_FOUND (#1146)', async () => {
      // `profiles` is RLS-narrowed; a membership row with no readable profile
      // must not produce an assignment the response cannot name.
      mock.from.mockReturnValue(chain(null));
      mock.from
        .mockReturnValueOnce(chain(personalPool))
        .mockReturnValueOnce(chain({ user_id: input.userId, profiles: null }));

      const result = await service.assignSeat(ctx, input);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('NOT_FOUND');
    });

    it('returns USAGE_LIMIT_EXCEEDED when user already has a seat', async () => {
      mock.from.mockReturnValue(chain(null));
      mock.from
        .mockReturnValueOnce(chain(personalPool))
        .mockReturnValueOnce(chain({ user_id: input.userId, profiles: { email: 'user@test.com' } }))
        .mockReturnValueOnce(chain({ id: 'existing-assign' }));

      const result = await service.assignSeat(ctx, input);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('USAGE_LIMIT_EXCEEDED');
    });

    it('refuses an assignment beyond a scheduled reduction with the full-pool code', async () => {
      mock.from.mockReturnValue(chain(null));
      mock.from
        .mockReturnValueOnce(chain({ id: 'pool-1', plan_key: 'pro', total: 5, assigned: 3 }))
        .mockReturnValueOnce(chain({ user_id: input.userId, profiles: { email: 'user@test.com' } }))
        .mockReturnValueOnce(chain(null));
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success(
          mirror({
            quantity: 5,
            pendingQuantity: 3,
            pendingQuantityAt: '2027-02-01T00:00:00Z',
          }),
        ),
      );

      const result = await service.assignSeat(ctx, input);

      // The code the page already handles; it explains the scheduled date from
      // the pool read it holds, so the answer carries no detail to parse.
      expect(result).toEqual(failure('USAGE_LIMIT_EXCEEDED'));
      // Refused before the insert, so the trigger is never the decision.
      expect(mock.from).toHaveBeenCalledTimes(3);
    });

    it('refuses an assignment past the paid count before the trigger runs', async () => {
      mock.from.mockReturnValue(chain(null));
      mock.from
        .mockReturnValueOnce(chain({ id: 'pool-1', plan_key: 'pro', total: 2, assigned: 2 }))
        .mockReturnValueOnce(chain({ user_id: input.userId, profiles: { email: 'user@test.com' } }))
        .mockReturnValueOnce(chain(null));

      const result = await service.assignSeat(ctx, input);

      expect(result).toEqual(failure('USAGE_LIMIT_EXCEEDED'));
      expect(mock.from).toHaveBeenCalledTimes(3);
    });

    it('returns USAGE_LIMIT_EXCEEDED when pool is full (SEAT_POOL_FULL)', async () => {
      mock.from.mockReturnValue(chain(null));
      mock.from
        .mockReturnValueOnce(chain(personalPool))
        .mockReturnValueOnce(chain({ user_id: input.userId, profiles: { email: 'user@test.com' } }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce({
          insert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: null,
                error: { message: 'SEAT_POOL_FULL', code: '23514' },
              }),
            }),
          }),
        });

      const result = await service.assignSeat(ctx, input);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('USAGE_LIMIT_EXCEEDED');
    });

    it('returns USAGE_LIMIT_EXCEEDED when pool full (code 23514 with an unrelated message)', async () => {
      mock.from.mockReturnValue(chain(null));
      mock.from
        .mockReturnValueOnce(chain(personalPool))
        .mockReturnValueOnce(chain({ user_id: input.userId, profiles: { email: 'user@test.com' } }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce({
          insert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: null,
                error: { code: '23514', message: 'new row violates check constraint' },
              }),
            }),
          }),
        });

      const result = await service.assignSeat(ctx, input);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('USAGE_LIMIT_EXCEEDED');
    });

    it('returns FORBIDDEN when no activeOrgId', async () => {
      const noOrgCtx = { ...ctx, activeOrgId: null };

      const result = await service.assignSeat(noOrgCtx, input);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('FORBIDDEN');
    });
  });

  describe('unassignSeat', () => {
    it('deletes assignment successfully', async () => {
      const firstEq = vi.fn();
      const secondEq = vi.fn().mockResolvedValue({ data: null, error: null });
      firstEq.mockReturnValue({ eq: secondEq });
      const deleteMock = vi.fn().mockReturnValue({ eq: firstEq });
      mock.from.mockReturnValue({ delete: deleteMock });

      const result = await service.unassignSeat(ctx, 'assign-1');

      expect(result.success).toBe(true);
      expect(mock.from).toHaveBeenCalledWith('org_seat_assignments');
      expect(deleteMock).toHaveBeenCalled();
      expect(firstEq).toHaveBeenCalledWith('id', 'assign-1');
      expect(secondEq).toHaveBeenCalledWith('organization_id', ctx.activeOrgId);
    });

    it('returns FORBIDDEN when no activeOrgId', async () => {
      const noOrgCtx = { ...ctx, activeOrgId: null };

      const result = await service.unassignSeat(noOrgCtx, 'assign-1');

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toBe('FORBIDDEN');
    });
  });
});
