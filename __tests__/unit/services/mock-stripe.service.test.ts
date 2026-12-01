import { AccountType } from '@studiq/authz';
import type {
  PaymentHistoryInput,
  PaymentHistoryWriter,
} from '@studiq/server/lib/payment/payment-history.repository';
import type { SeatPoolPurchaseWriter } from '@studiq/server/lib/payment/seat-pool-purchase.repository';
import type { SeatPoolQuantityRepository } from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import type {
  CatalogPlan,
  StripeBillingRepository,
} from '@studiq/server/lib/payment/stripe-repository';
import { failure, success } from '@studiq/server/lib/service-result';
import type { EntitlementService } from '@studiq/server/services/entitlement.service';
import { MockStripeService } from '@studiq/server/services/mock-stripe.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const studentPlan: CatalogPlan = {
  key: 'plus',
  name: 'StudiQ Plus',
  priceMonthly: 999,
  currency: 'PLN',
  isActive: true,
  scope: 'personal',
  sortOrder: 1,
  visibility: 'public',
  billingMode: 'stripe',
  salesChannels: ['individual'],
};
const orgPlan: CatalogPlan = {
  key: 'campus',
  name: 'StudiQ Campus',
  priceMonthly: 69900,
  currency: 'PLN',
  isActive: true,
  scope: 'organization',
  sortOrder: 8,
  visibility: 'public',
  billingMode: 'stripe',
  salesChannels: ['individual'],
};
const freeStudentPlan: CatalogPlan = {
  key: 'free',
  name: 'StudiQ Base',
  priceMonthly: 0,
  currency: 'PLN',
  isActive: true,
  scope: 'personal',
  sortOrder: 0,
  visibility: 'public',
  billingMode: 'stripe',
  salesChannels: ['individual'],
};
const freeOrgPlan: CatalogPlan = {
  key: 'launch',
  name: 'StudiQ Launch',
  priceMonthly: 0,
  currency: 'PLN',
  isActive: true,
  scope: 'organization',
  sortOrder: 3,
  visibility: 'public',
  billingMode: 'stripe',
  salesChannels: ['individual'],
};
const inactivePlan: CatalogPlan = { ...studentPlan, key: 'old', isActive: false };
/** A licence plan: personal scope, sold only as a seat pool (#1511). */
const poolPlan: CatalogPlan = {
  ...studentPlan,
  key: 'ai_lite',
  name: 'StudiQ AI Lite',
  priceMonthly: 1999,
  sortOrder: 9,
  salesChannels: ['seat_pool'],
};

const event = {
  type: 'checkout.session.completed',
  session_id: 's-1',
  plan_id: 'plus',
};

type Rules = Pick<
  StripeBillingRepository,
  'getPlan' | 'canManageBilling' | 'planIsAssignedToOrg' | 'getSeatPool'
>;
type Entitlements = Pick<EntitlementService, 'applyPlan'>;
type Quantities = Pick<
  SeatPoolQuantityRepository,
  | 'findPoolSubscription'
  | 'applyQuantity'
  | 'setTotal'
  | 'clearPendingQuantityIfApplied'
  | 'applySeatPoolTier'
  | 'setPoolPlanKey'
>;

describe('MockStripeService', () => {
  let rules: Rules;
  let entitlements: Entitlements;
  let payments: PaymentHistoryWriter;
  let pools: SeatPoolPurchaseWriter;
  let quantities: Quantities;
  let service: MockStripeService;

  function mockPlan(plan: CatalogPlan | null) {
    vi.mocked(rules.getPlan).mockResolvedValue(success(plan));
  }

  /** The catalogue a completion command re-derives its plan and price from. */
  function mockCatalog(...plans: CatalogPlan[]) {
    const byKey = new Map(plans.map((plan) => [plan.key, plan]));
    vi.mocked(rules.getPlan).mockImplementation((key) =>
      Promise.resolve(success(byKey.get(key) ?? null)),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    rules = {
      getPlan: vi.fn().mockResolvedValue(success(studentPlan)),
      canManageBilling: vi.fn().mockResolvedValue(success(true)),
      planIsAssignedToOrg: vi.fn().mockResolvedValue(success(true)),
      getSeatPool: vi.fn().mockResolvedValue(success({ id: 'pool-1', assigned: 1 })),
    };
    entitlements = { applyPlan: vi.fn().mockResolvedValue(success(undefined)) };
    payments = {
      record: vi.fn().mockResolvedValue(success({ outcome: 'inserted', existing: null })),
    };
    pools = {
      recordPoolPurchase: vi.fn().mockResolvedValue(success({ poolId: 'pool-1' })),
    };
    quantities = {
      findPoolSubscription: vi.fn().mockResolvedValue(success(null)),
      applyQuantity: vi.fn().mockResolvedValue(success('applied')),
      setTotal: vi.fn().mockResolvedValue(success('applied')),
      clearPendingQuantityIfApplied: vi.fn().mockResolvedValue(success(undefined)),
      applySeatPoolTier: vi.fn().mockResolvedValue(success('applied')),
      setPoolPlanKey: vi.fn().mockResolvedValue(success('applied')),
    };
    service = new MockStripeService(rules, entitlements, payments, pools, quantities);
  });

  it('ignores events other than checkout.session.completed', async () => {
    const result = await service.handleWebhook(
      { ...event, type: 'other' },
      AccountType.STUDENT,
      'u-1',
    );
    expect(result.success).toBe(true);
    expect(rules.getPlan).not.toHaveBeenCalled();
    expect(entitlements.applyPlan).not.toHaveBeenCalled();
  });

  it('records a paid personal purchase through the shared writer, then applies it via EntitlementService', async () => {
    const result = await service.handleWebhook(event, AccountType.STUDENT, 'u-1');

    expect(result).toEqual(success(undefined));
    expect(payments.record).toHaveBeenCalledWith({
      provider: 'mock',
      userId: 'u-1',
      organizationId: null,
      planKey: 'plus',
      planName: 'StudiQ Plus',
      amount: 999,
      currency: 'PLN',
      sessionId: 's-1',
    } satisfies PaymentHistoryInput);
    expect(entitlements.applyPlan).toHaveBeenCalledWith({ type: 'user', userId: 'u-1' }, 'plus');
  });

  it('applies a free plan as a lifecycle change without a payment row', async () => {
    mockPlan(freeStudentPlan);

    const result = await service.handleWebhook(
      { ...event, plan_id: 'free' },
      AccountType.STUDENT,
      'u-1',
    );

    expect(result).toEqual(success(undefined));
    expect(payments.record).not.toHaveBeenCalled();
    expect(entitlements.applyPlan).toHaveBeenCalledWith({ type: 'user', userId: 'u-1' }, 'free');
  });

  describe('organization plans', () => {
    const orgEvent = { ...event, plan_id: 'campus', org_id: 'org-1' };

    it('moves the org through EntitlementService and never touches the buyer personal plan', async () => {
      mockPlan(orgPlan);

      const result = await service.handleWebhook(orgEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(success(undefined));
      expect(rules.canManageBilling).toHaveBeenCalledWith('org-1', 'u-1');
      expect(entitlements.applyPlan).toHaveBeenCalledWith(
        { type: 'org', orgId: 'org-1' },
        'campus',
      );
      // Only the organization owner is passed to the entitlement writer: the
      // manager's personal plan stays untouched (#228/D2).
      expect(entitlements.applyPlan).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'user' }),
        expect.anything(),
      );
      expect(payments.record).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'mock',
          userId: 'u-1',
          organizationId: 'org-1',
          planKey: 'campus',
        }),
      );
    });

    it('applies the free organization plan to the org (QA downgrade fixture)', async () => {
      mockPlan(freeOrgPlan);

      const result = await service.handleWebhook(
        { ...orgEvent, plan_id: 'launch' },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(success(undefined));
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).toHaveBeenCalledWith(
        { type: 'org', orgId: 'org-1' },
        'launch',
      );
    });

    it('answers FORBIDDEN when an org plan purchase arrives without an org id (D34)', async () => {
      mockPlan(orgPlan);

      const result = await service.handleWebhook(
        { ...orgEvent, org_id: undefined },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('FORBIDDEN'));
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it('refuses an unlisted plan for an organization it is not assigned to (B3)', async () => {
      // The mock completion path shares the checkout rule, so a forged event
      // cannot pin a contract plan to another organization.
      mockPlan({ ...orgPlan, visibility: 'unlisted' });
      vi.mocked(rules.planIsAssignedToOrg).mockResolvedValueOnce(success(false));

      const result = await service.handleWebhook(orgEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(failure('FORBIDDEN'));
      expect(rules.planIsAssignedToOrg).toHaveBeenCalledWith('campus', 'org-1');
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it('refuses an org the caller cannot bill (no org.billing.manage there)', async () => {
      mockPlan(orgPlan);
      vi.mocked(rules.canManageBilling).mockResolvedValue(success(false));

      const result = await service.handleWebhook(orgEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(failure('FORBIDDEN'));
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['unknown', null],
    ['inactive', inactivePlan],
  ])('rejects a %s plan as not applicable', async (_label, plan) => {
    mockPlan(plan);

    const result = await service.handleWebhook(event, AccountType.STUDENT, 'u-1');

    expect(result).toEqual(failure('BAD_REQUEST'));
    expect(payments.record).not.toHaveBeenCalled();
    expect(entitlements.applyPlan).not.toHaveBeenCalled();
  });

  it('does not apply the entitlement when the payment write fails', async () => {
    vi.mocked(payments.record).mockResolvedValue(failure('INTERNAL_SERVER'));

    const result = await service.handleWebhook(event, AccountType.STUDENT, 'u-1');

    expect(result).toEqual(failure('INTERNAL_SERVER'));
    expect(entitlements.applyPlan).not.toHaveBeenCalled();
  });

  it('reports an entitlement failure after the row was recorded (retry self-heals)', async () => {
    vi.mocked(entitlements.applyPlan).mockResolvedValue(failure('INTERNAL_SERVER'));

    const result = await service.handleWebhook(event, AccountType.STUDENT, 'u-1');

    expect(result).toEqual(failure('INTERNAL_SERVER'));
    expect(payments.record).toHaveBeenCalledTimes(1);
  });

  it('re-applies the same purchase when the session is replayed', async () => {
    vi.mocked(payments.record).mockResolvedValue(
      success({
        outcome: 'duplicate',
        existing: { userId: 'u-1', organizationId: null, planKey: 'plus' },
      }),
    );

    const result = await service.handleWebhook(event, AccountType.STUDENT, 'u-1');

    expect(result).toEqual(success(undefined));
    expect(entitlements.applyPlan).toHaveBeenCalledWith({ type: 'user', userId: 'u-1' }, 'plus');
  });

  it.each([
    [
      'another owner',
      {
        outcome: 'duplicate' as const,
        existing: { userId: 'victim', organizationId: null, planKey: 'plus' },
      },
    ],
    [
      'another plan',
      {
        outcome: 'duplicate' as const,
        existing: { userId: 'u-1', organizationId: null, planKey: 'pro' },
      },
    ],
    [
      'another organization',
      {
        outcome: 'duplicate' as const,
        existing: { userId: 'u-1', organizationId: 'org-2', planKey: 'campus' },
      },
    ],
  ])('refuses a session id that already belongs to %s', async (_label, record) => {
    vi.mocked(payments.record).mockResolvedValue(success(record));

    const result = await service.handleWebhook(event, AccountType.STUDENT, 'u-1');

    expect(result).toEqual(failure('CONFLICT'));
    expect(entitlements.applyPlan).not.toHaveBeenCalled();
  });

  it('propagates a catalog read failure without writing', async () => {
    vi.mocked(rules.getPlan).mockResolvedValue(failure('INTERNAL_SERVER'));

    const result = await service.handleWebhook(event, AccountType.STUDENT, 'u-1');

    expect(result).toEqual(failure('INTERNAL_SERVER'));
    expect(payments.record).not.toHaveBeenCalled();
    expect(entitlements.applyPlan).not.toHaveBeenCalled();
  });

  describe('plan change completion (#1610)', () => {
    const teamPlan: CatalogPlan = {
      ...orgPlan,
      key: 'team',
      name: 'StudiQ Team',
      priceMonthly: 9900,
      sortOrder: 6,
    };
    const hubPlan: CatalogPlan = {
      ...orgPlan,
      key: 'hub',
      name: 'StudiQ Hub',
      priceMonthly: 29900,
      sortOrder: 7,
    };
    const changeEvent = {
      type: 'checkout.session.completed',
      session_id: 's-change',
      plan_id: 'hub',
      org_id: 'org-1',
      kind: 'plan_change' as const,
      from_plan_id: 'team',
      amount: 20000,
    };

    it('applies the target and records the paid difference once', async () => {
      mockCatalog(teamPlan, hubPlan);

      const result = await service.handleWebhook(changeEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(success(undefined));
      expect(payments.record).toHaveBeenCalledWith({
        provider: 'mock',
        userId: 'u-1',
        organizationId: 'org-1',
        planKey: 'hub',
        planName: 'StudiQ Hub',
        amount: 20000,
        currency: 'PLN',
        sessionId: 's-change',
      } satisfies PaymentHistoryInput);
      expect(entitlements.applyPlan).toHaveBeenCalledWith({ type: 'org', orgId: 'org-1' }, 'hub');
    });

    it('keeps a replay idempotent and re-applies the same absolute plan', async () => {
      mockCatalog(teamPlan, hubPlan);
      vi.mocked(payments.record).mockResolvedValueOnce(
        success({
          outcome: 'duplicate',
          existing: { userId: 'u-1', organizationId: 'org-1', planKey: 'hub' },
        }),
      );

      const result = await service.handleWebhook(changeEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(success(undefined));
      expect(entitlements.applyPlan).toHaveBeenCalledWith({ type: 'org', orgId: 'org-1' }, 'hub');
    });

    it('refuses a session id that already names another purchase, before any write', async () => {
      mockCatalog(teamPlan, hubPlan);
      vi.mocked(payments.record).mockResolvedValueOnce(
        success({
          outcome: 'duplicate',
          existing: { userId: 'u-1', organizationId: 'org-1', planKey: 'team' },
        }),
      );

      const result = await service.handleWebhook(changeEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(failure('CONFLICT'));
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it('applies a zero-delta decrease without a payment row', async () => {
      mockCatalog(teamPlan, hubPlan);

      const result = await service.handleWebhook(
        { ...changeEvent, plan_id: 'team', from_plan_id: 'hub', amount: 0 },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(success(undefined));
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).toHaveBeenCalledWith({ type: 'org', orgId: 'org-1' }, 'team');
    });

    it('applies a personal plan change through the user owner', async () => {
      mockCatalog(freeStudentPlan, studentPlan);

      const result = await service.handleWebhook(
        {
          ...event,
          session_id: 's-change-user',
          plan_id: 'plus',
          kind: 'plan_change',
          from_plan_id: 'free',
          amount: 999,
        },
        AccountType.STUDENT,
        'u-1',
      );

      expect(result).toEqual(success(undefined));
      expect(entitlements.applyPlan).toHaveBeenCalledWith({ type: 'user', userId: 'u-1' }, 'plus');
      expect(payments.record).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: null, amount: 999, sessionId: 's-change-user' }),
      );
    });

    it('rejects a difference below the catalogue delta', async () => {
      mockCatalog(teamPlan, hubPlan);

      const result = await service.handleWebhook(
        { ...changeEvent, amount: 19999 },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('BAD_REQUEST'));
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it('rejects a change to the plan it is already on', async () => {
      mockCatalog(teamPlan, hubPlan);

      const result = await service.handleWebhook(
        { ...changeEvent, plan_id: 'hub', from_plan_id: 'hub', amount: 0 },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('BAD_REQUEST'));
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it('rejects a change without the plan it moved from', async () => {
      mockCatalog(teamPlan, hubPlan);

      const result = await service.handleWebhook(
        {
          type: 'checkout.session.completed',
          session_id: 's-no-from',
          plan_id: 'hub',
          org_id: 'org-1',
          kind: 'plan_change',
          amount: 20000,
        },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('BAD_REQUEST'));
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it.each([
      ['negative', -1],
      ['fractional', 19.99],
      ['over the int4 limit', 2_147_483_648],
    ])('rejects a %s difference', async (_label, amount) => {
      mockCatalog(teamPlan, hubPlan);

      const result = await service.handleWebhook(
        { ...changeEvent, amount },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('BAD_REQUEST'));
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });
  });

  describe('seat pool completion (#1511)', () => {
    const poolEvent = {
      ...event,
      plan_id: 'ai_lite',
      org_id: 'org-1',
      kind: 'pool' as const,
      quantity: 3,
    };

    it('records price × seats, writes the pool and the mirror, and never applies a plan', async () => {
      mockPlan(poolPlan);

      const result = await service.handleWebhook(poolEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(success(undefined));
      expect(payments.record).toHaveBeenCalledWith({
        provider: 'mock',
        userId: 'u-1',
        organizationId: 'org-1',
        planKey: 'ai_lite',
        planName: 'StudiQ AI Lite',
        amount: 1999 * 3,
        currency: 'PLN',
        sessionId: 's-1',
      } satisfies PaymentHistoryInput);
      expect(pools.recordPoolPurchase).toHaveBeenCalledWith({
        organizationId: 'org-1',
        purchaserUserId: 'u-1',
        planKey: 'ai_lite',
        quantity: 3,
        sessionId: 's-1',
        livemode: false,
      });
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it('keeps a replay idempotent without applying a plan', async () => {
      mockPlan(poolPlan);
      vi.mocked(payments.record).mockResolvedValueOnce(
        success({
          outcome: 'duplicate',
          existing: { userId: 'u-1', organizationId: 'org-1', planKey: 'ai_lite' },
        }),
      );

      const result = await service.handleWebhook(poolEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(success(undefined));
      expect(pools.recordPoolPurchase).toHaveBeenCalledTimes(1);
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it('refuses a session id owned by another purchase before the pool write', async () => {
      mockPlan(poolPlan);
      vi.mocked(payments.record).mockResolvedValueOnce(
        success({
          outcome: 'duplicate',
          existing: { userId: 'victim', organizationId: 'org-1', planKey: 'ai_lite' },
        }),
      );

      const result = await service.handleWebhook(poolEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(failure('CONFLICT'));
      expect(pools.recordPoolPurchase).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', undefined],
      ['zero', 0],
      ['negative', -2],
      ['fractional', 1.5],
    ])('rejects a %s seat count', async (_label, quantity) => {
      mockPlan(poolPlan);

      const result = await service.handleWebhook(
        { ...poolEvent, quantity },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('BAD_REQUEST'));
      expect(payments.record).not.toHaveBeenCalled();
      expect(pools.recordPoolPurchase).not.toHaveBeenCalled();
    });

    it('refuses a plan that is not sold as a seat pool', async () => {
      mockPlan(studentPlan);

      const result = await service.handleWebhook(
        { ...poolEvent, plan_id: 'plus' },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('BAD_REQUEST'));
      expect(pools.recordPoolPurchase).not.toHaveBeenCalled();
    });

    it('requires the org the seats are bought for', async () => {
      mockPlan(poolPlan);

      const result = await service.handleWebhook(
        { ...poolEvent, org_id: undefined },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('FORBIDDEN'));
      expect(pools.recordPoolPurchase).not.toHaveBeenCalled();
    });

    it('applies a paid increase through the fenced pool write and records no new purchase', async () => {
      vi.mocked(quantities.findPoolSubscription).mockResolvedValueOnce(
        success({
          subscriptionId: 'sub_mock_pool',
          quantity: 2,
          currentPeriodEnd: '2027-02-01T00:00:00Z',
          cancelAtPeriodEnd: false,
          snapshotGeneration: 3,
          priceId: 'mock_price_ai_lite',
          planKey: 'ai_lite',
          pendingQuantity: null,
          pendingQuantityAt: null,
        }),
      );

      const result = await service.handleWebhook(
        {
          ...event,
          session_id: 's-quantity',
          plan_id: 'ai_lite',
          org_id: 'org-1',
          kind: 'pool_quantity',
          pool_id: 'pool-1',
          target_quantity: 5,
        },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(success(undefined));
      expect(quantities.applyQuantity).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_mock_pool',
        expectedGeneration: 3,
        quantity: 5,
      });
      // An increase is not a new subscription: no second mirror row and no
      // purchase-history row for the prorated delta.
      expect(pools.recordPoolPurchase).not.toHaveBeenCalled();
      expect(payments.record).not.toHaveBeenCalled();
      expect(entitlements.applyPlan).not.toHaveBeenCalled();
    });

    it('writes the total directly for a pool with no provider mirror', async () => {
      const result = await service.handleWebhook(
        {
          ...event,
          session_id: 's-quantity',
          plan_id: 'ai_lite',
          org_id: 'org-1',
          kind: 'pool_quantity',
          pool_id: 'pool-1',
          target_quantity: 4,
        },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(success(undefined));
      expect(quantities.setTotal).toHaveBeenCalledWith('pool-1', 4);
      expect(quantities.applyQuantity).not.toHaveBeenCalled();
    });

    it('refuses a quantity event that names another pool', async () => {
      const result = await service.handleWebhook(
        {
          ...event,
          plan_id: 'ai_lite',
          org_id: 'org-1',
          kind: 'pool_quantity',
          pool_id: 'pool-other',
          target_quantity: 5,
        },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('NOT_FOUND'));
      expect(quantities.applyQuantity).not.toHaveBeenCalled();
      expect(quantities.setTotal).not.toHaveBeenCalled();
    });

    it('requires org.billing.manage in that org', async () => {
      mockPlan(poolPlan);
      vi.mocked(rules.canManageBilling).mockResolvedValueOnce(success(false));

      const result = await service.handleWebhook(poolEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(failure('FORBIDDEN'));
      expect(pools.recordPoolPurchase).not.toHaveBeenCalled();
    });
  });

  describe('simulated tier move (#1511 PR5)', () => {
    const proPlan: CatalogPlan = {
      ...poolPlan,
      key: 'ai_pro',
      name: 'StudiQ AI Pro',
      priceMonthly: 3999,
      sortOrder: 10,
    };

    const tierEvent = {
      type: 'checkout.session.completed',
      session_id: 's-tier',
      plan_id: 'ai_pro',
      org_id: 'org-1',
      kind: 'pool_tier' as const,
      pool_id: 'pool-1',
      from_plan_id: 'ai_lite',
      amount: 6000,
    };

    function arrangeTierMirror(overrides: Record<string, unknown> = {}) {
      mockCatalog(poolPlan, proPlan);
      vi.mocked(rules.getSeatPool).mockResolvedValue(
        success({ id: 'pool-1', assigned: 1, total: 3 }),
      );
      vi.mocked(quantities.findPoolSubscription).mockResolvedValue(
        success({
          subscriptionId: 'sub_1',
          quantity: 3,
          currentPeriodEnd: '2027-02-01T00:00:00.000Z',
          cancelAtPeriodEnd: false,
          snapshotGeneration: 1,
          priceId: 'mock_price_ai_lite',
          planKey: 'ai_lite',
          pendingQuantity: null,
          pendingQuantityAt: null,
          pendingPlanKey: null,
          ...overrides,
        }),
      );
    }

    it('rekeys the pool through the same fenced write the Stripe completion uses', async () => {
      arrangeTierMirror();

      const result = await service.handleWebhook(tierEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(success(undefined));
      expect(quantities.applySeatPoolTier).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        expectedGeneration: 1,
        targetPlanKey: 'ai_pro',
        targetPriceId: 'mock_price_ai_pro',
        total: 3,
      });
    });

    it('refuses an amount the catalogue did not derive', async () => {
      arrangeTierMirror();

      const result = await service.handleWebhook(
        { ...tierEvent, amount: 1 },
        AccountType.MANAGER,
        'u-1',
      );

      expect(result).toEqual(failure('BAD_REQUEST'));
      expect(quantities.applySeatPoolTier).not.toHaveBeenCalled();
    });

    it('treats a replayed session as a no-op', async () => {
      arrangeTierMirror();
      vi.mocked(quantities.applySeatPoolTier).mockResolvedValueOnce(success('stale'));

      const result = await service.handleWebhook(tierEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(success(undefined));
    });

    it('refuses a pool that still bills another tier', async () => {
      arrangeTierMirror({ planKey: 'ai_max' });

      const result = await service.handleWebhook(tierEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(failure('BAD_REQUEST'));
      expect(quantities.applySeatPoolTier).not.toHaveBeenCalled();
    });

    it('refuses a taken target key', async () => {
      arrangeTierMirror();
      vi.mocked(quantities.applySeatPoolTier).mockResolvedValueOnce(success('taken'));

      const result = await service.handleWebhook(tierEvent, AccountType.MANAGER, 'u-1');

      expect(result).toEqual(failure('CONFLICT'));
    });
  });
});
