import { AccountType, type RequestContext } from '@studiq/authz';
import type {
  BillingReadRepository,
  SubscriptionReadRow,
} from '@studiq/server/lib/payment/billing-read.repository';
import type { PaymentGateway } from '@studiq/server/lib/payment/payment-gateway';
import type {
  CatalogPlan,
  StripeBillingRepository,
} from '@studiq/server/lib/payment/stripe-repository';
import { failure, success, type ServiceResult } from '@studiq/server/lib/service-result';
import type {
  PlanInfo,
  SubscriptionPlanService,
} from '@studiq/server/services/subscription-plan.service';
import { BillingService } from '@studiq/server/services/billing.service';
import { asJson } from '#test/helpers/json';
import { asService } from '#test/helpers/service-double';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { FIXED_SITE_URL } = vi.hoisted(() => ({ FIXED_SITE_URL: 'https://studiq.test' }));

// Keep portal return URLs independent of NEXT_PUBLIC_SITE_URL/APP_URL injected
// by the test runner or a developer shell.
vi.mock('@studiq/server/lib/site-url', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@studiq/server/lib/site-url')>();
  return { ...actual, getSiteUrl: () => FIXED_SITE_URL };
});

const studentCtx: RequestContext = {
  traceId: 'test',
  userId: 'u-1',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '',
  method: 'GET',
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

function planInfo(overrides: Partial<PlanInfo> = {}): PlanInfo {
  return {
    id: 'plan-1',
    key: 'plus',
    name: 'StudiQ Plus',
    description: null,
    priceMonthly: 999,
    priceYearly: 0,
    currency: 'PLN',
    features: [],
    limits: {},
    sortOrder: 1,
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['individual'],
    isActive: true,
    scope: 'personal',
    seatEligible: false,
    ...overrides,
  };
}

function catalogPlan(overrides: Partial<CatalogPlan> = {}): CatalogPlan {
  return {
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
    ...overrides,
  };
}

function subscriptionRow(overrides: Partial<SubscriptionReadRow> = {}): SubscriptionReadRow {
  return {
    stripeSubscriptionId: 'sub_1',
    planKey: 'plus',
    entitlementAppliedPlanKey: 'plus',
    status: 'active',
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
    createPortalSession: vi
      .fn<PaymentGateway['createPortalSession']>()
      .mockImplementation((input) => Promise.resolve(success({ url: input.returnUrl }))),
    changePlan: vi.fn<PaymentGateway['changePlan']>(),
    cancelAtPeriodEnd: vi.fn<PaymentGateway['cancelAtPeriodEnd']>(),
    releaseScheduledPlan: vi.fn<PaymentGateway['releaseScheduledPlan']>(),
    handleWebhook: vi.fn<PaymentGateway['handleWebhook']>(),
  };
}

function createRepository(
  overrides: Partial<StripeBillingRepository> = {},
): StripeBillingRepository {
  return asJson<StripeBillingRepository>({
    getPlan: vi.fn().mockResolvedValue(success(catalogPlan())),
    canManageBilling: vi.fn().mockResolvedValue(success(true)),
    planIsAssignedToOrg: vi.fn().mockResolvedValue(success(true)),
    findCustomer: vi.fn().mockResolvedValue(success({ stripeCustomerId: 'cus_1' })),
    insertCustomer: vi.fn(),
    getCustomerDetails: vi.fn(),
    findPriceById: vi.fn(),
    findListedPrice: vi.fn(),
    findActiveSubscription: vi.fn().mockResolvedValue(success(null)),
    setPendingPlan: vi.fn().mockResolvedValue(success(undefined)),
    clearPendingPlanIfApplied: vi.fn().mockResolvedValue(success(undefined)),
    ...overrides,
  });
}

function createReads(overrides: Partial<BillingReadRepository> = {}): BillingReadRepository {
  return asJson<BillingReadRepository>({
    findSubscription: vi.fn().mockResolvedValue(success(null)),
    findLatestHostedInvoiceUrl: vi.fn().mockResolvedValue(success(null)),
    ...overrides,
  });
}

function createPlans(
  result: ServiceResult<PlanInfo> = success(planInfo()),
  personalResult: ServiceResult<PlanInfo> = result,
) {
  return asService<Pick<SubscriptionPlanService, 'getMyPlan' | 'getPersonalPlan'>>({
    getMyPlan: vi.fn().mockResolvedValue(result),
    getPersonalPlan: vi.fn().mockResolvedValue(personalResult),
  });
}

describe('BillingService.getSubscription', () => {
  let gateway: PaymentGateway;
  let repository: StripeBillingRepository;
  let reads: BillingReadRepository;
  let plans: Pick<SubscriptionPlanService, 'getMyPlan' | 'getPersonalPlan'>;
  let service: BillingService;

  beforeEach(() => {
    vi.clearAllMocks();
    gateway = createGateway();
    repository = createRepository();
    reads = createReads();
    plans = createPlans();
    service = new BillingService(gateway, repository, reads, plans);
  });

  it('synthesizes an active provider-agnostic model from the mock entitlement', async () => {
    gateway = createGateway('mock');
    service = new BillingService(gateway, repository, reads, plans);

    const result = await service.getSubscription(studentCtx);

    expect(result).toEqual(
      success({
        provider: 'mock',
        planKey: 'plus',
        planName: 'StudiQ Plus',
        billedPlanKey: null,
        billedPlanName: null,
        entitlementAppliedPlanKey: null,
        status: 'active',
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        pendingPlanKey: null,
        priceMonthly: 999,
        currency: 'PLN',
        canManagePortal: false,
        canChangePlan: false,
        canCancel: false,
        hostedInvoiceUrl: null,
      }),
    );
    // The mock has no billing row, no hosted invoice and no hosted portal; a
    // plan change is the one provider action it can walk, and only on the
    // surface that owns the plan: this member's organization surface resolves a
    // personal owner, so the change would fail the plan-family rule.
    expect(reads.findSubscription).not.toHaveBeenCalled();
    expect(reads.findLatestHostedInvoiceUrl).not.toHaveBeenCalled();
    expect(repository.getPlan).not.toHaveBeenCalled();
  });

  it('offers the mock plan change on the caller’s personal surface', async () => {
    gateway = createGateway('mock');
    service = new BillingService(gateway, repository, reads, plans);

    const result = await service.getSubscription(studentCtx, true);

    expect(result).toMatchObject({ success: true, data: { canChangePlan: true } });
  });

  it('offers the mock plan change to the organization owner', async () => {
    gateway = createGateway('mock');
    service = new BillingService(gateway, repository, reads, plans);

    const result = await service.getSubscription(managerCtx);

    expect(result).toMatchObject({ success: true, data: { canChangePlan: true } });
  });

  it('marks a free mock plan as free', async () => {
    gateway = createGateway('mock');
    plans = createPlans(success(planInfo({ key: 'free', name: 'StudiQ Base', priceMonthly: 0 })));
    service = new BillingService(gateway, repository, reads, plans);

    const result = await service.getSubscription(studentCtx);

    expect(result).toMatchObject({
      success: true,
      data: { provider: 'mock', status: 'free', planKey: 'free', priceMonthly: 0 },
    });
  });

  it('offers no mock plan change when there is no plan to move from', async () => {
    gateway = createGateway('mock');
    plans = createPlans(failure('NOT_FOUND'));
    service = new BillingService(gateway, repository, reads, plans);

    const result = await service.getSubscription(studentCtx);

    expect(result).toMatchObject({ success: true, data: { canChangePlan: false } });
  });

  it('still answers a caller with no plan yet', async () => {
    plans = createPlans(failure('NOT_FOUND'));
    service = new BillingService(gateway, repository, reads, plans);

    const result = await service.getSubscription(studentCtx);

    expect(result).toMatchObject({
      success: true,
      data: { planKey: null, status: 'none', priceMonthly: 0 },
    });
  });

  it('propagates a real plan read failure instead of hiding it', async () => {
    plans = createPlans(failure('INTERNAL_SERVER'));
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toEqual({
      success: false,
      error: 'INTERNAL_SERVER',
    });
  });

  it('falls back to the effective plan when Stripe has no mirror row yet', async () => {
    const result = await service.getSubscription(studentCtx);

    expect(result).toMatchObject({
      success: true,
      data: {
        provider: 'stripe',
        planKey: 'plus',
        status: 'active',
        currentPeriodEnd: null,
        canManagePortal: false,
        canChangePlan: false,
        canCancel: false,
        hostedInvoiceUrl: null,
      },
    });
    expect(reads.findSubscription).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      false,
    );
    expect(reads.findLatestHostedInvoiceUrl).not.toHaveBeenCalled();
  });

  it('returns the Stripe mirror state, dates, pending plan and action flags', async () => {
    reads = createReads({
      findSubscription: vi
        .fn()
        .mockResolvedValue(success(subscriptionRow({ pendingPlanKey: 'guide' }))),
      findLatestHostedInvoiceUrl: vi
        .fn()
        .mockResolvedValue(success('https://invoice.stripe.com/i/1')),
    });
    service = new BillingService(gateway, repository, reads, plans);

    const result = await service.getSubscription(studentCtx);

    expect(result).toEqual(
      success({
        provider: 'stripe',
        planKey: 'plus',
        planName: 'StudiQ Plus',
        billedPlanKey: 'plus',
        billedPlanName: 'StudiQ Plus',
        entitlementAppliedPlanKey: 'plus',
        status: 'active',
        currentPeriodEnd: '2026-12-01T00:00:00.000Z',
        cancelAtPeriodEnd: false,
        pendingPlanKey: 'guide',
        priceMonthly: 999,
        currency: 'PLN',
        canManagePortal: true,
        canChangePlan: true,
        canCancel: true,
        hostedInvoiceUrl: 'https://invoice.stripe.com/i/1',
      }),
    );
    expect(reads.findLatestHostedInvoiceUrl).toHaveBeenCalledWith({
      userId: 'u-1',
      organizationId: null,
      stripeSubscriptionId: 'sub_1',
    });
  });

  it('keeps the resume state for an active subscription scheduled to cancel', async () => {
    reads = createReads({
      findSubscription: vi
        .fn()
        .mockResolvedValue(success(subscriptionRow({ cancelAtPeriodEnd: true }))),
    });
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toMatchObject({
      success: true,
      data: {
        status: 'active',
        cancelAtPeriodEnd: true,
        canChangePlan: true,
        canCancel: true,
      },
    });
  });

  it('hides a pending marker that already equals the applied plan', async () => {
    reads = createReads({
      findSubscription: vi
        .fn()
        .mockResolvedValue(success(subscriptionRow({ planKey: 'plus', pendingPlanKey: 'plus' }))),
    });
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toMatchObject({
      success: true,
      data: { planKey: 'plus', pendingPlanKey: null },
    });
  });

  it('disables plan changes for a canceled subscription while keeping portal access', async () => {
    reads = createReads({
      findSubscription: vi
        .fn()
        .mockResolvedValue(
          success(subscriptionRow({ status: 'canceled', cancelAtPeriodEnd: true })),
        ),
    });
    service = new BillingService(gateway, repository, reads, plans);

    const result = await service.getSubscription(studentCtx);

    expect(result).toMatchObject({
      success: true,
      data: {
        status: 'canceled',
        cancelAtPeriodEnd: true,
        canManagePortal: true,
        canChangePlan: false,
        canCancel: false,
      },
    });
  });

  it('keeps access and actions for a past_due subscription (D14)', async () => {
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow({ status: 'past_due' }))),
    });
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toMatchObject({
      success: true,
      data: { status: 'past_due', canChangePlan: true, canCancel: true },
    });
  });

  it('shows the effective (seat) plan while lifecycle state comes from the mirror', async () => {
    plans = createPlans(
      success(
        planInfo({
          key: 'pro',
          name: 'StudiQ Pro',
          priceMonthly: 4999,
          scope: 'organization',
        }),
      ),
    );
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow({ planKey: 'plus' }))),
    });
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toMatchObject({
      success: true,
      data: {
        planKey: 'pro',
        planName: 'StudiQ Pro',
        billedPlanKey: 'plus',
        billedPlanName: 'StudiQ Plus',
        priceMonthly: 4999,
        status: 'active',
      },
    });
    expect(repository.getPlan).toHaveBeenCalledWith('plus');
  });

  it('falls back to the catalog row when the caller has no effective plan', async () => {
    plans = createPlans(failure('NOT_FOUND'));
    reads = createReads({
      findSubscription: vi
        .fn()
        .mockResolvedValue(success(subscriptionRow({ planKey: 'pro', status: 'active' }))),
    });
    vi.mocked(repository.getPlan).mockResolvedValueOnce(
      success(catalogPlan({ key: 'pro', name: 'StudiQ Pro', priceMonthly: 4999 })),
    );
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toMatchObject({
      success: true,
      data: {
        planKey: 'pro',
        planName: 'StudiQ Pro',
        billedPlanKey: 'pro',
        billedPlanName: 'StudiQ Pro',
        priceMonthly: 4999,
      },
    });
    expect(repository.getPlan).toHaveBeenCalledWith('pro');
  });

  it('leaves the billed name null when the billed catalogue row is missing', async () => {
    plans = createPlans(failure('NOT_FOUND'));
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow())),
    });
    vi.mocked(repository.getPlan).mockResolvedValueOnce(success(null));
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toMatchObject({
      success: true,
      data: { billedPlanKey: 'plus', billedPlanName: null },
    });
  });

  it('propagates a catalog failure while falling back', async () => {
    plans = createPlans(failure('NOT_FOUND'));
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow())),
    });
    vi.mocked(repository.getPlan).mockResolvedValueOnce(failure('INTERNAL_SERVER'));
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toEqual({
      success: false,
      error: 'INTERNAL_SERVER',
    });
  });

  it('reads the organization row and scopes the invoice to that organization', async () => {
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow())),
    });
    service = new BillingService(gateway, repository, reads, plans);

    await service.getSubscription(managerCtx);

    expect(reads.findSubscription).toHaveBeenCalledWith(
      { type: 'org', orgId: 'org-1', userId: 'u-9', accountType: AccountType.MANAGER },
      false,
    );
    expect(reads.findLatestHostedInvoiceUrl).toHaveBeenCalledWith({
      userId: 'u-9',
      organizationId: 'org-1',
      stripeSubscriptionId: 'sub_1',
    });
  });

  it('resolves a caller without org.billing.manage to their personal row, never the org one', async () => {
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow())),
    });
    service = new BillingService(gateway, repository, reads, plans);
    // A manager whose role lacks the key: no org owner, so the read is scoped
    // to their own row (RLS would hide the org row anyway).
    const memberCtx: RequestContext = { ...managerCtx, permissionScopes: {} };

    await service.getSubscription(memberCtx);

    expect(reads.findSubscription).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-9', accountType: AccountType.MANAGER },
      false,
    );
    expect(reads.findLatestHostedInvoiceUrl).toHaveBeenCalledWith({
      userId: 'u-9',
      organizationId: null,
      stripeSubscriptionId: 'sub_1',
    });
  });

  it('reads the caller’s own row in personal mode even when they may bill the org', async () => {
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow())),
    });
    service = new BillingService(gateway, repository, reads, plans);

    // `/app/billing` and `/edu/billing` are the personal surfaces: the same
    // manager who reads the org row by default reads only their own row here.
    await service.getSubscription(managerCtx, true);

    expect(reads.findSubscription).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-9', accountType: AccountType.MANAGER },
      false,
    );
    expect(reads.findLatestHostedInvoiceUrl).toHaveBeenCalledWith({
      userId: 'u-9',
      organizationId: null,
      stripeSubscriptionId: 'sub_1',
    });
  });

  it('names the personal plan on the personal surface and the org plan by default', async () => {
    const orgPlan = planInfo({
      key: 'launch',
      name: 'Launch',
      priceMonthly: 0,
      scope: 'organization',
    });
    const personalPlan = planInfo({ key: 'plus', name: 'StudiQ Plus', priceMonthly: 1999 });
    plans = createPlans(success(orgPlan), success(personalPlan));
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow())),
    });
    service = new BillingService(gateway, repository, reads, plans);

    // A manager holding org.billing.manage with a paid personal plan must see
    // that plan on `/app/billing`, never the organization's.
    await expect(service.getSubscription(managerCtx, true)).resolves.toMatchObject({
      success: true,
      data: {
        planKey: 'plus',
        planName: 'StudiQ Plus',
        priceMonthly: 1999,
        status: 'active',
      },
    });
    expect(plans.getPersonalPlan).toHaveBeenCalledWith(managerCtx);
    expect(plans.getMyPlan).not.toHaveBeenCalled();

    await expect(service.getSubscription(managerCtx)).resolves.toMatchObject({
      success: true,
      data: { planKey: 'launch', planName: 'Launch', priceMonthly: 0 },
    });
    expect(plans.getMyPlan).toHaveBeenCalledWith(managerCtx);
  });

  it('resolves a student holding org.billing.manage to the org row', async () => {
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow())),
    });
    service = new BillingService(gateway, repository, reads, plans);
    const billingStudentCtx: RequestContext = {
      ...studentCtx,
      activeOrgId: 'org-1',
      permissionScopes: { 'org.billing.manage': 'organization' },
    };

    await service.getSubscription(billingStudentCtx);

    expect(reads.findSubscription).toHaveBeenCalledWith(
      { type: 'org', orgId: 'org-1', userId: 'u-1', accountType: AccountType.STUDENT },
      false,
    );
  });

  it('propagates an RLS/read failure', async () => {
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(failure('INTERNAL_SERVER')),
    });
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toEqual({
      success: false,
      error: 'INTERNAL_SERVER',
    });
  });

  it('propagates an invoice lookup failure', async () => {
    reads = createReads({
      findSubscription: vi.fn().mockResolvedValue(success(subscriptionRow())),
      findLatestHostedInvoiceUrl: vi.fn().mockResolvedValue(failure('INTERNAL_SERVER')),
    });
    service = new BillingService(gateway, repository, reads, plans);

    await expect(service.getSubscription(studentCtx)).resolves.toEqual({
      success: false,
      error: 'INTERNAL_SERVER',
    });
  });
});

describe('BillingService.createPortalSession', () => {
  let gateway: PaymentGateway;
  let repository: StripeBillingRepository;
  let service: BillingService;

  beforeEach(() => {
    vi.clearAllMocks();
    gateway = createGateway();
    repository = createRepository();
    service = new BillingService(gateway, repository, createReads(), createPlans());
  });

  it('returns the account-type-aware local page for the mock driver', async () => {
    gateway = createGateway('mock');
    service = new BillingService(gateway, repository, createReads(), createPlans());

    const result = await service.createPortalSession(studentCtx, 'pl');

    expect(result).toEqual(success({ url: 'https://studiq.test/app/billing' }));
    expect(gateway.createPortalSession).toHaveBeenCalledWith({
      owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      returnUrl: 'https://studiq.test/app/billing',
      locale: 'pl',
    });
    expect(repository.findCustomer).not.toHaveBeenCalled();
    expect(repository.canManageBilling).not.toHaveBeenCalled();
  });

  it('returns the educator billing page for an educator', async () => {
    gateway = createGateway('mock');
    service = new BillingService(gateway, repository, createReads(), createPlans());
    const educatorCtx = { ...studentCtx, accountType: AccountType.EDUCATOR };

    await service.createPortalSession(educatorCtx);

    expect(gateway.createPortalSession).toHaveBeenCalledWith(
      expect.objectContaining({ returnUrl: 'https://studiq.test/edu/billing' }),
    );
  });

  it('resolves an educator in an org without org.billing.manage to a personal owner', async () => {
    const educatorCtx = {
      ...studentCtx,
      accountType: AccountType.EDUCATOR,
      activeOrgId: 'org-1',
    };

    await service.createPortalSession(educatorCtx);

    expect(repository.canManageBilling).not.toHaveBeenCalled();
    expect(gateway.createPortalSession).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.EDUCATOR },
        returnUrl: 'https://studiq.test/edu/billing',
      }),
    );
  });

  it('resolves an educator holding org.billing.manage (Billing preset) to the org owner', async () => {
    const billingEducatorCtx: RequestContext = {
      ...studentCtx,
      accountType: AccountType.EDUCATOR,
      activeOrgId: 'org-1',
      permissionScopes: { 'org.billing.manage': 'organization' },
    };

    await service.createPortalSession(billingEducatorCtx, 'en');

    expect(repository.findCustomer).toHaveBeenCalledWith(
      { type: 'org', orgId: 'org-1', userId: 'u-1', accountType: AccountType.EDUCATOR },
      false,
    );
    expect(gateway.createPortalSession).toHaveBeenCalledWith({
      owner: { type: 'org', orgId: 'org-1', userId: 'u-1', accountType: AccountType.EDUCATOR },
      customerId: 'cus_1',
      returnUrl: 'https://studiq.test/edu/billing',
      locale: 'en',
    });
  });

  it('opens the caller’s own portal and returns to the personal page in personal mode', async () => {
    await service.createPortalSession(managerCtx, 'pl', true);

    expect(repository.findCustomer).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-9', accountType: AccountType.MANAGER },
      false,
    );
    expect(gateway.createPortalSession).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'user', userId: 'u-9', accountType: AccountType.MANAGER },
        returnUrl: 'https://studiq.test/app/billing',
      }),
    );
  });

  it('resolves a manager without an organization as a personal owner, key or not', async () => {
    const managerWithoutOrg = { ...managerCtx, activeOrgId: null };

    await service.createPortalSession(managerWithoutOrg);

    expect(gateway.createPortalSession).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'user', userId: 'u-9', accountType: AccountType.MANAGER },
        returnUrl: 'https://studiq.test/manage/billing',
      }),
    );
  });

  it('resolves a manager whose role lacks org.billing.manage to a personal owner', async () => {
    // The active org alone never makes an org owner: without the key the
    // caller keeps their personal row (the operator decision of 2026-11-22).
    const shallowManagerCtx: RequestContext = { ...managerCtx, permissionScopes: {} };

    await service.createPortalSession(shallowManagerCtx);

    expect(repository.findCustomer).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-9', accountType: AccountType.MANAGER },
      false,
    );
    expect(gateway.createPortalSession).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { type: 'user', userId: 'u-9', accountType: AccountType.MANAGER },
      }),
    );
  });

  it('resolves the organization customer for an org.billing.manage holder', async () => {
    await service.createPortalSession(managerCtx, 'en');

    expect(repository.findCustomer).toHaveBeenCalledWith(
      { type: 'org', orgId: 'org-1', userId: 'u-9', accountType: AccountType.MANAGER },
      false,
    );
    expect(gateway.createPortalSession).toHaveBeenCalledWith({
      owner: { type: 'org', orgId: 'org-1', userId: 'u-9', accountType: AccountType.MANAGER },
      customerId: 'cus_1',
      returnUrl: 'https://studiq.test/manage/billing',
      locale: 'en',
    });
  });

  it('returns NOT_FOUND when the owner has no Stripe customer mapping', async () => {
    vi.mocked(repository.findCustomer).mockResolvedValueOnce(success(null));

    await expect(service.createPortalSession(studentCtx)).resolves.toEqual({
      success: false,
      error: 'NOT_FOUND',
    });
    expect(gateway.createPortalSession).not.toHaveBeenCalled();
  });

  it('propagates a customer lookup failure', async () => {
    vi.mocked(repository.findCustomer).mockResolvedValueOnce(failure('INTERNAL_SERVER'));

    await expect(service.createPortalSession(studentCtx)).resolves.toEqual({
      success: false,
      error: 'INTERNAL_SERVER',
    });
  });

  it('resolves the customer mapping in live mode', async () => {
    gateway = { ...createGateway(), livemode: true };
    service = new BillingService(gateway, repository, createReads(), createPlans());

    await service.createPortalSession(studentCtx);

    expect(repository.findCustomer).toHaveBeenCalledWith(expect.anything(), true);
  });

  it('propagates a gateway portal failure', async () => {
    vi.mocked(gateway.createPortalSession).mockResolvedValueOnce(failure('SERVICE_UNAVAILABLE'));

    await expect(service.createPortalSession(studentCtx)).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });
  });
});
