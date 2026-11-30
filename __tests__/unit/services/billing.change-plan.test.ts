import { AccountType, type RequestContext } from '@studiq/authz';
import type { BillingReadRepository } from '@studiq/server/lib/payment/billing-read.repository';
import {
  changePlanIdempotencyKey,
  changeQuantityIdempotencyKey,
} from '@studiq/server/lib/payment/checkout-timing';
import type { PaymentGateway } from '@studiq/server/lib/payment/payment-gateway';
import type {
  ActiveSubscription,
  CatalogPlan,
  ListedPrice,
  StripeBillingRepository,
} from '@studiq/server/lib/payment/stripe-repository';
import { warn as logWarn } from '@studiq/server/lib/log';
import { failure, success } from '@studiq/server/lib/service-result';
import { BillingService } from '@studiq/server/services/billing.service';
import type {
  PlanInfo,
  SubscriptionPlanService,
} from '@studiq/server/services/subscription-plan.service';
import { asJson } from '#test/helpers/json';
import { asService } from '#test/helpers/service-double';
import { firstCall, requiredValue } from '#test/mocks/recorded';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@studiq/server/lib/log', () => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const studentCtx: RequestContext = {
  traceId: 'test',
  userId: 'u-1',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '',
  method: 'POST',
  groupIds: [],
  permissionScopes: {},
};

const managerCtx: RequestContext = {
  ...studentCtx,
  userId: 'u-9',
  accountType: AccountType.MANAGER,
  activeOrgId: 'org-1',
  permissionScopes: { 'org.billing.manage': 'organization' },
};

const CATALOG: Record<string, CatalogPlan> = {
  plus: {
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
  },
  pro: {
    key: 'pro',
    name: 'StudiQ Pro',
    priceMonthly: 2999,
    currency: 'PLN',
    isActive: true,
    scope: 'personal',
    sortOrder: 2,
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['individual'],
  },
  hub: {
    key: 'hub',
    name: 'StudiQ Hub',
    priceMonthly: 4999,
    currency: 'PLN',
    isActive: true,
    scope: 'organization',
    sortOrder: 3,
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['individual'],
  },
  campus: {
    key: 'campus',
    name: 'StudiQ Campus',
    priceMonthly: 6999,
    currency: 'PLN',
    isActive: true,
    scope: 'organization',
    sortOrder: 4,
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['individual'],
  },
  max: {
    key: 'max',
    name: 'StudiQ Max',
    priceMonthly: 7999,
    currency: 'PLN',
    isActive: true,
    scope: 'personal',
    sortOrder: 5,
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['individual'],
  },
};

function listedPrice(plan: CatalogPlan): ListedPrice {
  return {
    planKey: plan.key,
    stripePriceId: `price_${plan.key}`,
    currency: plan.currency,
    unitAmount: plan.priceMonthly,
    interval: 'month',
    active: true,
  };
}

function activeSubscription(overrides: Partial<ActiveSubscription> = {}): ActiveSubscription {
  return {
    stripeSubscriptionId: 'sub_1',
    status: 'active',
    planKey: 'plus',
    currentPeriodEnd: '2026-12-01T00:00:00.000Z',
    cancelAtPeriodEnd: false,
    pendingPlanKey: null,
    ...overrides,
  };
}

function createGateway(driver: 'mock' | 'stripe' = 'stripe'): PaymentGateway {
  return {
    driver,
    livemode: false,
    createCheckoutSession: vi.fn<PaymentGateway['createCheckoutSession']>(),
    createPortalSession: vi.fn<PaymentGateway['createPortalSession']>(),
    changePlan: vi
      .fn<PaymentGateway['changePlan']>()
      .mockResolvedValue(success({ status: 'applied' })),
    cancelAtPeriodEnd: vi
      .fn<PaymentGateway['cancelAtPeriodEnd']>()
      .mockResolvedValue(success(undefined)),
    releaseScheduledPlan: vi.fn<PaymentGateway['releaseScheduledPlan']>(),
    handleWebhook: vi.fn<PaymentGateway['handleWebhook']>(),
  };
}

/** The entitlement read a mock plan change uses as its current plan. */
function planInfo(plan: CatalogPlan): PlanInfo {
  return {
    id: `plan-${plan.key}`,
    key: plan.key,
    name: plan.name,
    description: null,
    priceMonthly: plan.priceMonthly,
    priceYearly: plan.priceMonthly * 10,
    currency: plan.currency,
    features: [],
    limits: {},
    sortOrder: plan.sortOrder,
    visibility: plan.visibility,
    billingMode: plan.billingMode,
    salesChannels: plan.salesChannels,
    isActive: plan.isActive,
    scope: plan.scope,
    selfServe: true,
    seatEligible: false,
    sources: [],
  };
}

function createPlans(current: CatalogPlan | null) {
  const read = current ? success(planInfo(current)) : failure('NOT_FOUND');
  return asService<Pick<SubscriptionPlanService, 'getMyPlan' | 'getPersonalPlan'>>({
    getMyPlan: vi.fn().mockResolvedValue(read),
    getPersonalPlan: vi.fn().mockResolvedValue(read),
  });
}

/** The mock arm never reads the mirror, so only the plan read is supplied. */
function createMockService(
  gateway: PaymentGateway,
  repository: StripeBillingRepository,
  plans: Pick<SubscriptionPlanService, 'getMyPlan' | 'getPersonalPlan'>,
): BillingService {
  return new BillingService(gateway, repository, asJson<BillingReadRepository>({}), plans);
}

function createRepository(
  overrides: Partial<StripeBillingRepository> = {},
): StripeBillingRepository {
  return asJson<StripeBillingRepository>({
    getPlan: vi
      .fn()
      .mockImplementation((key: string) => Promise.resolve(success(CATALOG[key] ?? null))),
    canManageBilling: vi.fn().mockResolvedValue(success(true)),
    planIsAssignedToOrg: vi.fn().mockResolvedValue(success(true)),
    findCustomer: vi.fn().mockResolvedValue(success({ stripeCustomerId: 'cus_1' })),
    insertCustomer: vi.fn(),
    getCustomerDetails: vi.fn(),
    findPriceById: vi.fn(),
    findListedPrice: vi
      .fn()
      .mockImplementation((key: string) =>
        Promise.resolve(success(CATALOG[key] ? listedPrice(CATALOG[key]) : null)),
      ),
    findActiveSubscription: vi.fn().mockResolvedValue(success(activeSubscription())),
    setPendingPlan: vi.fn().mockResolvedValue(success(undefined)),
    clearPendingPlanIfApplied: vi.fn().mockResolvedValue(success(undefined)),
    ...overrides,
  });
}

describe('BillingService.changePlan', () => {
  let gateway: PaymentGateway;
  let repository: StripeBillingRepository;
  let service: BillingService;

  beforeEach(() => {
    vi.clearAllMocks();
    gateway = createGateway();
    repository = createRepository();
    service = new BillingService(gateway, repository);
  });

  it('applies an upgrade now with the deterministic idempotency key and no marker write', async () => {
    const result = await service.changePlan(studentCtx, 'pro');

    expect(result).toEqual(success({ status: 'applied' }));
    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
        currentPlanKey: 'plus',
        targetPlanKey: 'pro',
        targetPriceId: 'price_pro',
        planName: 'StudiQ Pro',
        currency: 'PLN',
        direction: 'upgrade',
      }),
    );
    const input = firstCall(vi.mocked(gateway.changePlan))[0];
    expect(input.idempotencyKey).toBe('change-plan:sub_1:pro:price_pro:2026-12-01T00:00:00.000Z');
    // An applied change with no schedule released leaves the marker alone.
    expect(repository.setPendingPlan).not.toHaveBeenCalled();
  });

  it('clears the marker when the applied change released a schedule', async () => {
    vi.mocked(gateway.changePlan).mockResolvedValueOnce(
      success({ status: 'applied', releasedSchedule: true }),
    );

    await service.changePlan(studentCtx, 'pro');

    expect(repository.setPendingPlan).toHaveBeenCalledWith('sub_1', null);
  });

  it('schedules a downgrade and stores the pending plan marker', async () => {
    vi.mocked(repository.findActiveSubscription).mockResolvedValueOnce(
      success(activeSubscription({ planKey: 'pro' })),
    );
    vi.mocked(gateway.changePlan).mockResolvedValueOnce(success({ status: 'scheduled' }));

    const result = await service.changePlan(studentCtx, 'plus');

    expect(result).toEqual(success({ status: 'scheduled' }));
    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        currentPlanKey: 'pro',
        targetPlanKey: 'plus',
        targetPriceId: 'price_plus',
        direction: 'downgrade',
      }),
    );
    expect(repository.setPendingPlan).toHaveBeenCalledWith('sub_1', 'plus');
  });

  it('rejects the current plan', async () => {
    await expect(service.changePlan(studentCtx, 'plus')).resolves.toEqual({
      success: false,
      error: 'BAD_REQUEST',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('rejects a free or inactive target plan', async () => {
    await expect(service.changePlan(studentCtx, 'missing')).resolves.toEqual({
      success: false,
      error: 'BAD_REQUEST',
    });

    vi.mocked(repository.getPlan).mockResolvedValueOnce(
      success({ ...requiredValue(CATALOG.pro, 'pro plan'), isActive: false }),
    );
    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'BAD_REQUEST',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('rejects an organization plan with no org to bill (D34)', async () => {
    // `hub` is an organization plan; without an org id the answer is FORBIDDEN.
    await expect(service.changePlan(studentCtx, 'hub')).resolves.toEqual({
      success: false,
      error: 'FORBIDDEN',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('refuses an unlisted target plan for an organization it is not assigned to (B3)', async () => {
    vi.mocked(repository.getPlan).mockResolvedValueOnce(
      success({ ...requiredValue(CATALOG.hub, 'hub plan'), visibility: 'unlisted' }),
    );
    vi.mocked(repository.planIsAssignedToOrg).mockResolvedValueOnce(success(false));

    await expect(service.changePlan(managerCtx, 'hub')).resolves.toEqual({
      success: false,
      error: 'FORBIDDEN',
    });
    expect(repository.planIsAssignedToOrg).toHaveBeenCalledWith('hub', 'org-1');
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('resolves a caller without org.billing.manage to the personal owner (org plans refused, personal targets bought for the user)', async () => {
    const memberCtx: RequestContext = { ...studentCtx, permissionScopes: {} };

    // An organization plan can never attach to the personal owner, so the
    // subscription is never read for this target.
    await expect(service.changePlan(memberCtx, 'campus')).resolves.toEqual({
      success: false,
      error: 'FORBIDDEN',
    });
    expect(repository.findActiveSubscription).not.toHaveBeenCalled();
    expect(gateway.changePlan).not.toHaveBeenCalled();

    // A personal plan goes through on the user owner.
    await service.changePlan(memberCtx, 'max');

    expect(repository.findActiveSubscription).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      false,
    );
    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      }),
    );
  });

  it('changes the organization plan on the org owner by default', async () => {
    await service.changePlan(managerCtx, 'hub');

    expect(repository.findActiveSubscription).toHaveBeenCalledWith(
      { type: 'org', orgId: 'org-1', userId: 'u-9', accountType: AccountType.MANAGER },
      false,
    );
    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'org', orgId: 'org-1', userId: 'u-9', accountType: AccountType.MANAGER },
      }),
    );
  });

  it('changes the caller’s own plan in personal mode even when they may bill the org', async () => {
    // A student persona that holds org.billing.manage (an Admin in this org)
    // still changes their own personal subscription on a personal surface.
    const studentAdminCtx: RequestContext = { ...managerCtx, accountType: AccountType.STUDENT };
    await service.changePlan(studentAdminCtx, 'max', true);

    expect(repository.findActiveSubscription).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-9', accountType: AccountType.STUDENT },
      false,
    );
    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'user', userId: 'u-9', accountType: AccountType.STUDENT },
      }),
    );
  });

  it('refuses a manager a personal plan, even in personal mode (ADR-0007)', async () => {
    await expect(service.changePlan(managerCtx, 'max', true)).resolves.toEqual({
      success: false,
      error: 'FORBIDDEN',
    });
    expect(repository.findActiveSubscription).not.toHaveBeenCalled();
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('returns NOT_FOUND when the owner has no active subscription', async () => {
    vi.mocked(repository.findActiveSubscription).mockResolvedValueOnce(success(null));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'NOT_FOUND',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('returns NOT_FOUND when there is no customer mapping', async () => {
    vi.mocked(repository.findCustomer).mockResolvedValueOnce(success(null));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'NOT_FOUND',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('fails closed when the target price does not match the catalog', async () => {
    vi.mocked(repository.findListedPrice).mockResolvedValueOnce(
      success({ ...listedPrice(requiredValue(CATALOG.pro, 'pro plan')), unitAmount: 1000 }),
    );

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('propagates a gateway failure without writing the marker', async () => {
    vi.mocked(gateway.changePlan).mockResolvedValueOnce(failure('SERVICE_UNAVAILABLE'));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });
    expect(repository.setPendingPlan).not.toHaveBeenCalled();
  });

  it('keeps the provider change when the display marker cannot be written', async () => {
    vi.mocked(repository.setPendingPlan).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual(
      success({ status: 'applied' }),
    );
  });

  it('rejects a free target plan', async () => {
    vi.mocked(repository.getPlan).mockResolvedValueOnce(
      success({ ...requiredValue(CATALOG.pro, 'pro plan'), priceMonthly: 0 }),
    );

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'BAD_REQUEST',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('propagates a catalog read failure for the target plan', async () => {
    vi.mocked(repository.getPlan).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'INTERNAL_SERVER',
    });
  });

  it('returns NOT_FOUND when the current plan disappeared from the catalog', async () => {
    vi.mocked(repository.getPlan)
      .mockResolvedValueOnce(success(requiredValue(CATALOG.pro, 'pro plan')))
      .mockResolvedValueOnce(success(null));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'NOT_FOUND',
    });
  });

  it('fails closed when price and sort order disagree on the direction', async () => {
    vi.mocked(repository.getPlan).mockResolvedValueOnce(
      success({ ...requiredValue(CATALOG.pro, 'pro plan'), sortOrder: 0 }),
    );

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('fails closed when the target price is not mapped', async () => {
    vi.mocked(repository.findListedPrice).mockResolvedValueOnce(success(null));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });
  });

  it('propagates a subscription read failure', async () => {
    vi.mocked(repository.findActiveSubscription).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'INTERNAL_SERVER',
    });
  });

  it('propagates a customer lookup failure', async () => {
    vi.mocked(repository.findCustomer).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'INTERNAL_SERVER',
    });
  });

  it('changes an organization plan for a role holding org.billing.manage', async () => {
    vi.mocked(repository.findActiveSubscription).mockResolvedValueOnce(
      success(activeSubscription({ planKey: 'hub', priceId: 'price_hub' })),
    );
    vi.mocked(gateway.changePlan).mockResolvedValueOnce(success({ status: 'applied' }));

    await service.changePlan(managerCtx, 'campus');

    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: {
          type: 'org',
          orgId: 'org-1',
          userId: 'u-9',
          accountType: AccountType.MANAGER,
        },
        currentPlanKey: 'hub',
        targetPlanKey: 'campus',
        direction: 'upgrade',
      }),
    );
  });

  it('writes no marker while an upgrade awaits its Checkout payment', async () => {
    vi.mocked(gateway.changePlan).mockResolvedValueOnce(
      success({
        status: 'payment_required',
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1',
        sessionId: 'cs_1',
      }),
    );

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual(
      success({
        status: 'payment_required',
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1',
        sessionId: 'cs_1',
      }),
    );
    // Abandoning the checkout must leave every marker as it was.
    expect(repository.setPendingPlan).not.toHaveBeenCalled();
  });

  it('warns but keeps the provider change when the marker write fails', async () => {
    vi.mocked(gateway.changePlan).mockResolvedValueOnce(success({ status: 'scheduled' }));
    vi.mocked(repository.setPendingPlan).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

    await service.changePlan(studentCtx, 'pro');

    expect(logWarn).toHaveBeenCalledWith(
      'billing.pending_plan_marker_failed',
      expect.objectContaining({ subscriptionId: 'sub_1', planKey: 'pro' }),
    );
  });

  it('changes a plan in mock from the effective plan read, without a subscription row', async () => {
    gateway = createGateway('mock');
    const plans = createPlans(requiredValue(CATALOG.plus, 'plus plan'));
    service = createMockService(gateway, repository, plans);

    await expect(service.changePlan(studentCtx, 'pro', true)).resolves.toEqual(
      success({ status: 'applied' }),
    );
    expect(plans.getPersonalPlan).toHaveBeenCalledWith(studentCtx);
    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        customerId: '',
        subscriptionId: 'mock:user:u-1:plus',
        currentPlanKey: 'plus',
        targetPlanKey: 'pro',
        targetPriceId: '',
        currentAmount: 999,
        targetAmount: 2999,
        direction: 'upgrade',
      }),
    );
    // The simulation has no mirror row, no customer mapping and no Price.
    expect(repository.findActiveSubscription).not.toHaveBeenCalled();
    expect(repository.findCustomer).not.toHaveBeenCalled();
    expect(repository.findListedPrice).not.toHaveBeenCalled();
  });

  it('resolves a mock downgrade from the same effective plan read', async () => {
    gateway = createGateway('mock');
    const plans = createPlans(requiredValue(CATALOG.pro, 'pro plan'));
    service = createMockService(gateway, repository, plans);

    await service.changePlan(studentCtx, 'plus');

    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        currentPlanKey: 'pro',
        targetPlanKey: 'plus',
        currentAmount: 2999,
        targetAmount: 999,
        direction: 'downgrade',
      }),
    );
  });

  it('resolves the mock organization plan through the org-first read', async () => {
    gateway = createGateway('mock');
    const plans = createPlans(requiredValue(CATALOG.hub, 'hub plan'));
    service = createMockService(gateway, repository, plans);

    await service.changePlan(managerCtx, 'campus');

    expect(plans.getMyPlan).toHaveBeenCalledWith(managerCtx);
    expect(plans.getPersonalPlan).not.toHaveBeenCalled();
    expect(gateway.changePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'org', orgId: 'org-1', userId: 'u-9', accountType: AccountType.MANAGER },
        subscriptionId: 'mock:org:org-1:hub',
        currentPlanKey: 'hub',
        targetPlanKey: 'campus',
      }),
    );
  });

  it('returns NOT_FOUND in mock when the caller has no plan to change', async () => {
    gateway = createGateway('mock');
    service = createMockService(gateway, repository, createPlans(null));

    await expect(service.changePlan(studentCtx, 'pro')).resolves.toEqual({
      success: false,
      error: 'NOT_FOUND',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });

  it('still refuses a mock target plan the shared rules refuse', async () => {
    gateway = createGateway('mock');
    service = createMockService(
      gateway,
      repository,
      createPlans(requiredValue(CATALOG.plus, 'plus plan')),
    );

    // `hub` is an organization plan; a personal owner may never attach it.
    await expect(service.changePlan(studentCtx, 'hub')).resolves.toEqual({
      success: false,
      error: 'FORBIDDEN',
    });
    expect(gateway.changePlan).not.toHaveBeenCalled();
  });
});

describe('changePlanIdempotencyKey', () => {
  it('is derived from the exact mutation identity, not the clock', () => {
    const key = changePlanIdempotencyKey('sub_1', 'pro', 'price_pro', '2026-12-01');
    expect(changePlanIdempotencyKey('sub_1', 'pro', 'price_pro', '2026-12-01')).toBe(key);
    expect(changePlanIdempotencyKey('sub_1', 'pro', 'price_pro', '2026-12-01')).not.toBe(
      changePlanIdempotencyKey('sub_1', 'hub', 'price_hub', '2026-12-01'),
    );
    expect(changePlanIdempotencyKey('sub_1', 'pro', 'price_pro', '2026-12-01')).not.toBe(
      changePlanIdempotencyKey('sub_1', 'pro', 'price_pro', '2027-01-01'),
    );
  });
});

describe('changeQuantityIdempotencyKey', () => {
  it('collapses a double-click on one generation and changes key when the mirror moved', () => {
    const key = changeQuantityIdempotencyKey('sub_1', 3, '2026-12-01', 5);

    // Two clicks before our own write or a webhook moves the mirror share a key.
    expect(changeQuantityIdempotencyKey('sub_1', 3, '2026-12-01', 5)).toBe(key);
    // A retry after the write settles must not replay the cached response.
    expect(changeQuantityIdempotencyKey('sub_1', 3, '2026-12-01', 6)).not.toBe(key);
    expect(changeQuantityIdempotencyKey('sub_1', 3, '2027-01-01', 5)).not.toBe(key);
  });
});
