// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { AccountType, type RequestContext } from '@studiq/authz';
import { CHECKOUT_BUCKET_MS } from '@studiq/server/lib/payment/checkout-timing';
import type { StripeConfig } from '@studiq/server/lib/payment/payment-gateway.factory';
import type { StripeClient } from '@studiq/server/lib/payment/stripe-client';
import { StripePaymentGateway } from '@studiq/server/lib/payment/stripe-payment.gateway';
import type { StripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { failure, success } from '@studiq/server/lib/service-result';
import type { StripeWebhookService } from '@studiq/server/services/stripe-webhook.service';
import { asJson } from '#test/helpers/json';
import { asService } from '#test/helpers/service-double';
import { firstCall, firstRecorded } from '#test/mocks/recorded';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const config: StripeConfig = {
  secretKey: 'sk_test_123',
  webhookSecret: 'whsec_123',
  portalConfigurationId: 'bpc_123',
  livemode: false,
};

const NOW = new Date('2027-01-15T12:00:00.000Z');

function createClient() {
  return asJson<StripeClient>({
    customers: { create: vi.fn().mockResolvedValue({ id: 'cus_1' }) },
    checkout: {
      sessions: {
        create: vi
          .fn()
          .mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' }),
        retrieve: vi.fn(),
      },
    },
    prices: {
      retrieve: vi.fn().mockResolvedValue({ id: 'price_plus', product: 'prod_plus' }),
      list: vi.fn().mockResolvedValue({ data: [] }),
      create: vi.fn().mockResolvedValue({ id: 'price_delta' }),
      update: vi.fn().mockResolvedValue({ id: 'price_delta', active: false }),
    },
    invoices: { createPreview: vi.fn() },
    subscriptions: { retrieve: vi.fn(), update: vi.fn() },
    subscriptionSchedules: {
      create: vi.fn(),
      retrieve: vi.fn(),
      update: vi.fn(),
      release: vi.fn(),
    },
    billingPortal: { sessions: { create: vi.fn() } },
    refunds: { create: vi.fn() },
    paymentIntents: { retrieve: vi.fn().mockResolvedValue({ latest_charge: null }) },
    charges: { retrieve: vi.fn() },
    webhooks: { constructEvent: vi.fn() },
  });
}

function listedPrice(overrides: Record<string, unknown> = {}) {
  return {
    planKey: 'plus',
    stripePriceId: 'price_plus',
    currency: 'PLN',
    unitAmount: 999,
    interval: 'month',
    active: true,
    ...overrides,
  };
}

function createRepository(
  overrides: Partial<StripeBillingRepository> = {},
): StripeBillingRepository {
  return asJson<StripeBillingRepository>({
    getPlan: vi.fn().mockResolvedValue(
      success({
        key: 'plus',
        name: 'StudiQ Plus',
        priceMonthly: 999,
        currency: 'PLN',
        isActive: true,
        scope: 'personal',
        sortOrder: 1,
      }),
    ),
    canManageBilling: vi.fn(),
    planIsAssignedToOrg: vi.fn().mockResolvedValue(success(true)),
    findCustomer: vi.fn().mockResolvedValue(success(null)),
    insertCustomer: vi
      .fn()
      .mockImplementation((_owner, stripeCustomerId: string) =>
        Promise.resolve(success({ stripeCustomerId })),
      ),
    getCustomerDetails: vi
      .fn()
      .mockResolvedValue(success({ email: 'student@example.com', name: 'Test Student' })),
    findPriceById: vi.fn().mockResolvedValue(success(listedPrice())),
    findListedPrice: vi.fn().mockResolvedValue(success(listedPrice())),
    findActiveSubscription: vi.fn().mockResolvedValue(success(null)),
    setPendingPlan: vi.fn().mockResolvedValue(success(undefined)),
    clearPendingPlanIfApplied: vi.fn().mockResolvedValue(success(undefined)),
    ...overrides,
  });
}

function personalInput(overrides: Record<string, unknown> = {}) {
  return {
    owner: { type: 'user' as const, userId: 'u-1', accountType: AccountType.STUDENT },
    planKey: 'plus',
    planName: 'StudiQ Plus',
    amount: 999,
    currency: 'PLN',
    billingCycle: 'monthly' as const,
    priceId: 'price_plus',
    locale: 'pl' as const,
    idempotencyKey: 'checkout-key',
    ...overrides,
  };
}

function subscriptionFixture(overrides: Record<string, unknown> = {}) {
  return asJson<Stripe.Subscription>({
    id: 'sub_1',
    customer: 'cus_1',
    currency: 'pln',
    schedule: null,
    items: {
      data: [
        {
          id: 'si_1',
          price: { id: 'price_plus' },
          current_period_start: 1_800_000_000,
          current_period_end: 1_802_592_000,
        },
      ],
    },
    metadata: {},
    ...overrides,
  });
}

/**
 * A live subscription whose item carries a paid seat count. `subscriptionFixture`
 * has no quantity; a seat pool always does.
 */
function liveQuantitySubscription(quantity: number, overrides: Record<string, unknown> = {}) {
  return subscriptionFixture({
    items: {
      data: [
        {
          id: 'si_1',
          quantity,
          price: { id: 'price_plus' },
          current_period_start: 1_800_000_000,
          current_period_end: 1_802_592_000,
        },
      ],
    },
    ...overrides,
  });
}

function sessionFixture(overrides: Record<string, unknown> = {}) {
  return asJson<Stripe.Checkout.Session>({
    id: 'cs_1',
    object: 'checkout.session',
    client_reference_id: 'u-1',
    customer: 'cus_1',
    subscription: 'sub_1',
    payment_status: 'paid',
    livemode: false,
    metadata: {
      studiq_owner_type: 'user',
      studiq_user_id: 'u-1',
      studiq_org_id: '',
    },
    ...overrides,
  });
}

function previewInvoice(overrides: Record<string, unknown> = {}) {
  return asJson<Stripe.Invoice>({
    id: 'upcoming_in_1',
    object: 'invoice',
    currency: 'pln',
    amount_due: 3999,
    period_start: 1_800_000_000,
    period_end: 1_802_592_000,
    lines: {
      data: [
        {
          id: 'il_credit',
          pricing: {
            type: 'price_details',
            price_details: { price: 'price_plus', product: 'prod_1' },
          },
          period: { start: 1_791_000_000, end: 1_800_000_000 },
        },
        {
          id: 'il_target',
          pricing: {
            type: 'price_details',
            price_details: { price: 'price_pro', product: 'prod_1' },
          },
          period: { start: 1_800_000_000, end: 1_802_592_000 },
        },
      ],
    },
    ...overrides,
  });
}

function createGatewayWithWebhooks(client: StripeClient, repository: StripeBillingRepository) {
  const reconcileCheckout = vi.fn().mockResolvedValue(success({ activated: true }));
  const gateway = new StripePaymentGateway({
    client,
    config,
    repository,
    webhooks: asService<StripeWebhookService>({
      handle: vi.fn(),
      reconcileCheckout,
    }),
    siteUrl: () => 'https://studiq.test',
    now: () => NOW,
  });

  return { gateway, reconcileCheckout };
}

/**
 * A pool subscription whose single item bills `priceId` for three seats. The
 * tier move keeps that count; only the price changes.
 */
function tierPoolSubscription(priceId: string) {
  return liveQuantitySubscription(3, {
    items: {
      data: [
        {
          id: 'si_1',
          quantity: 3,
          price: { id: priceId },
          current_period_start: 1_800_000_000,
          current_period_end: 1_802_592_000,
        },
      ],
    },
  });
}

/** The preview invoice of a tier move: one line at the target price. */
function tierInvoice(amountDue: number, priceId: string) {
  return previewInvoice({
    amount_due: amountDue,
    lines: {
      data: [
        {
          id: 'il_target',
          pricing: {
            type: 'price_details',
            price_details: { price: priceId, product: 'prod_1' },
          },
          period: { start: 1_800_000_000, end: 1_802_592_000 },
        },
      ],
    },
  });
}

/** The live source price the tier move fences on. */
function arrangeSourcePrice(
  repository: StripeBillingRepository,
  planKey: string,
  priceId: string,
  amount: number,
) {
  vi.mocked(repository.findPriceById).mockResolvedValueOnce(
    success(listedPrice({ planKey, stripePriceId: priceId, unitAmount: amount })),
  );
}

describe('StripePaymentGateway', () => {
  let client: StripeClient;
  let repository: StripeBillingRepository;
  let gateway: StripePaymentGateway;

  beforeEach(() => {
    vi.clearAllMocks();
    client = createClient();
    repository = createRepository();
    gateway = new StripePaymentGateway({
      client,
      config,
      repository,
      siteUrl: () => 'https://studiq.test',
      now: () => NOW,
    });
  });

  it('reports the stripe driver and the key mode', () => {
    expect(gateway.driver).toBe('stripe');
    expect(gateway.livemode).toBe(false);
  });

  it('reuses an existing customer mapping', async () => {
    vi.mocked(repository.findCustomer).mockResolvedValueOnce(
      success({ stripeCustomerId: 'cus_existing' }),
    );

    const result = await gateway.createCheckoutSession(personalInput());

    expect(result).toEqual(
      success({ url: 'https://checkout.stripe.com/c/pay/cs_1', sessionId: 'cs_1' }),
    );
    expect(client.customers.create).not.toHaveBeenCalled();
    expect(repository.insertCustomer).not.toHaveBeenCalled();
    expect(client.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_existing' }),
      { idempotencyKey: 'checkout-key' },
    );
  });

  it('creates and stores a customer when none exists', async () => {
    const result = await gateway.createCheckoutSession(personalInput());

    expect(result.success).toBe(true);
    expect(client.customers.create).toHaveBeenCalledWith({
      email: 'student@example.com',
      name: 'Test Student',
      metadata: {
        studiq_owner_type: 'user',
        studiq_user_id: 'u-1',
        studiq_org_id: '',
      },
    });
    expect(repository.insertCustomer).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      'cus_1',
      false,
    );
  });

  it('creates the session with classic billing mode, server-side price and metadata', async () => {
    await gateway.createCheckoutSession(personalInput());

    const [params, options] = firstCall(vi.mocked(client.checkout.sessions.create));

    expect(params).toMatchObject({
      mode: 'subscription',
      customer: 'cus_1',
      line_items: [{ price: 'price_plus', quantity: 1 }],
      client_reference_id: 'u-1',
      allow_promotion_codes: false,
      // Managed Payments is the merchant of record and handles tax; it forbids
      // automatic_tax/tax_id_collection on the session.
      managed_payments: { enabled: true },
      locale: 'pl',
      success_url:
        'https://studiq.test/billing/success?session_id={CHECKOUT_SESSION_ID}&plan_id=plus',
      cancel_url: 'https://studiq.test/checkout?plan_id=plus&canceled=1',
      expires_at:
        Math.floor(
          ((Math.floor(NOW.getTime() / CHECKOUT_BUCKET_MS) + 2) * CHECKOUT_BUCKET_MS) / 1000,
        ) + 60,
    });
    expect(params.subscription_data?.billing_mode).toEqual({ type: 'classic' });
    // The forbidden Managed Payments parameters must be absent, not `false`.
    expect(params).not.toHaveProperty('automatic_tax');
    expect(params).not.toHaveProperty('tax_id_collection');
    expect(params.metadata).toMatchObject({
      studiq_owner_type: 'user',
      studiq_user_id: 'u-1',
      studiq_org_id: '',
      studiq_plan_key: 'plus',
      studiq_billing_cycle: 'monthly',
    });
    expect(params.subscription_data?.metadata).toEqual(params.metadata);
    expect(options).toEqual({ idempotencyKey: 'checkout-key' });
  });

  it('forwards the caller snapshot expiry so idempotent retries match', async () => {
    await gateway.createCheckoutSession(personalInput({ expiresAt: 1_900_000_000 }));

    const [params] = firstCall(vi.mocked(client.checkout.sessions.create));
    expect(params.expires_at).toBe(1_900_000_000);
  });

  it('marks an organization customer and records the purchaser', async () => {
    vi.mocked(repository.getPlan).mockResolvedValueOnce(
      success({
        key: 'hub',
        name: 'StudiQ Hub',
        priceMonthly: 1999,
        currency: 'PLN',
        isActive: true,
        scope: 'organization',
        sortOrder: 2,
      }),
    );
    vi.mocked(repository.getCustomerDetails).mockResolvedValueOnce(
      success({ email: 'admin@example.com', name: 'Acme School' }),
    );
    vi.mocked(repository.findPriceById).mockResolvedValueOnce(
      success(listedPrice({ planKey: 'hub', stripePriceId: 'price_hub', unitAmount: 1999 })),
    );

    await gateway.createCheckoutSession(
      personalInput({
        owner: {
          type: 'org',
          orgId: 'org-1',
          userId: 'u-9',
          accountType: AccountType.MANAGER,
        },
        planKey: 'hub',
        planName: 'StudiQ Hub',
        amount: 1999,
        priceId: 'price_hub',
      }),
    );

    expect(client.customers.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'admin@example.com',
        name: 'Acme School',
        metadata: {
          studiq_owner_type: 'org',
          studiq_user_id: 'u-9',
          studiq_org_id: 'org-1',
        },
      }),
    );

    const [params] = firstCall(vi.mocked(client.checkout.sessions.create));
    expect(params.success_url).toBe(
      'https://studiq.test/billing/success?session_id={CHECKOUT_SESSION_ID}&plan_id=hub&org_id=org-1',
    );
    expect(params.cancel_url).toBe(
      'https://studiq.test/checkout?plan_id=hub&canceled=1&org_id=org-1',
    );
    expect(params.client_reference_id).toBe('org-1');
    expect(params.metadata).toMatchObject({
      studiq_owner_type: 'org',
      studiq_user_id: 'u-9',
      studiq_org_id: 'org-1',
    });
  });

  it('sends the paid seat count and the pool return URLs (#1511)', async () => {
    vi.mocked(repository.getPlan).mockResolvedValueOnce(
      success({
        key: 'ai_lite',
        name: 'StudiQ AI Lite',
        priceMonthly: 1999,
        currency: 'PLN',
        isActive: true,
        scope: 'personal',
        sortOrder: 9,
        visibility: 'public',
        billingMode: 'stripe',
        salesChannels: ['seat_pool'],
      }),
    );
    vi.mocked(repository.findPriceById).mockResolvedValueOnce(
      success(
        listedPrice({ planKey: 'ai_lite', stripePriceId: 'price_ai_lite', unitAmount: 1999 }),
      ),
    );

    const result = await gateway.createCheckoutSession(
      personalInput({
        owner: {
          type: 'org',
          orgId: 'org-1',
          userId: 'u-9',
          accountType: AccountType.MANAGER,
        },
        planKey: 'ai_lite',
        planName: 'StudiQ AI Lite',
        amount: 1999,
        priceId: 'price_ai_lite',
        quantity: 3,
        purpose: 'seat_pool',
      }),
    );

    expect(result.success).toBe(true);
    const [params] = firstCall(vi.mocked(client.checkout.sessions.create));
    expect(params.line_items).toEqual([{ price: 'price_ai_lite', quantity: 3 }]);
    expect(params.success_url).toBe(
      'https://studiq.test/manage/seats?session_id={CHECKOUT_SESSION_ID}&org_id=org-1',
    );
    expect(params.cancel_url).toBe('https://studiq.test/manage/seats?checkout=canceled');
    expect(params.metadata).toMatchObject({
      studiq_owner_type: 'org',
      studiq_org_id: 'org-1',
      studiq_plan_key: 'ai_lite',
      studiq_seat_pool: 'new',
    });
    expect(params.subscription_data?.metadata).toEqual(params.metadata);
  });

  it('fails closed when the command amount differs from the catalog', async () => {
    const result = await gateway.createCheckoutSession(personalInput({ amount: 1000 }));

    expect(result).toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
    expect(client.customers.create).not.toHaveBeenCalled();
    expect(client.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('fails closed when the mapped price does not match the catalog amount', async () => {
    vi.mocked(repository.findPriceById).mockResolvedValueOnce(
      success(listedPrice({ unitAmount: 1000 })),
    );

    const result = await gateway.createCheckoutSession(personalInput());

    expect(result).toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
    expect(client.customers.create).not.toHaveBeenCalled();
    expect(client.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('fails closed when the mapped price is missing or inactive', async () => {
    vi.mocked(repository.findPriceById).mockResolvedValueOnce(success(null));

    await expect(gateway.createCheckoutSession(personalInput())).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });

    vi.mocked(repository.findPriceById).mockResolvedValueOnce(
      success(listedPrice({ active: false })),
    );
    await expect(gateway.createCheckoutSession(personalInput())).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });
    expect(client.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('requires a price id before doing any provider work', async () => {
    const result = await gateway.createCheckoutSession(personalInput({ priceId: undefined }));

    expect(result).toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
    expect(repository.findPriceById).not.toHaveBeenCalled();
    expect(client.customers.create).not.toHaveBeenCalled();
  });

  it('maps Stripe rate limits onto RATE_LIMITED', async () => {
    vi.mocked(client.checkout.sessions.create).mockRejectedValueOnce({
      type: 'StripeRateLimitError',
    });

    await expect(gateway.createCheckoutSession(personalInput())).resolves.toEqual({
      success: false,
      error: 'RATE_LIMITED',
    });
  });

  it('maps a Managed Payments configuration failure to a retryable SERVICE_UNAVAILABLE', async () => {
    vi.mocked(client.checkout.sessions.create).mockRejectedValueOnce({
      type: 'StripeInvalidRequestError',
      code: 'parameter_invalid',
      param: 'managed_payments[enabled]',
      message: 'The product is not eligible for Managed Payments',
    });

    await expect(gateway.createCheckoutSession(personalInput())).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });
  });

  it('returns SERVICE_UNAVAILABLE for provider outages', async () => {
    vi.mocked(client.checkout.sessions.create).mockRejectedValueOnce(
      new Error('connection refused'),
    );

    await expect(gateway.createCheckoutSession(personalInput())).resolves.toEqual({
      success: false,
      error: 'SERVICE_UNAVAILABLE',
    });
  });

  it('creates a portal session for the resolved customer and account-type return URL', async () => {
    vi.mocked(client.billingPortal.sessions.create).mockResolvedValueOnce(
      asJson<Stripe.BillingPortal.Session>({
        id: 'bps_1',
        url: 'https://billing.stripe.com/p/session',
      }),
    );

    const result = await gateway.createPortalSession({
      owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      customerId: 'cus_1',
      returnUrl: 'https://studiq.test/app/billing',
      locale: 'pl',
    });

    expect(result).toEqual(success({ url: 'https://billing.stripe.com/p/session' }));
    expect(client.billingPortal.sessions.create).toHaveBeenCalledWith({
      customer: 'cus_1',
      return_url: 'https://studiq.test/app/billing',
      configuration: 'bpc_123',
      locale: 'pl',
    });
  });

  it('maps a missing customer mapping to NOT_FOUND without calling Stripe', async () => {
    const result = await gateway.createPortalSession({
      owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      returnUrl: 'https://studiq.test/app/billing',
    });

    expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
    expect(client.billingPortal.sessions.create).not.toHaveBeenCalled();
  });

  it('maps portal provider failures through the shared Stripe error mapping', async () => {
    vi.mocked(client.billingPortal.sessions.create).mockRejectedValueOnce({
      type: 'StripeRateLimitError',
    });

    await expect(
      gateway.createPortalSession({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        customerId: 'cus_1',
        returnUrl: 'https://studiq.test/app/billing',
      }),
    ).resolves.toEqual({ success: false, error: 'RATE_LIMITED' });
  });

  it('maps a Stripe-side resource deletion to NOT_FOUND', async () => {
    vi.mocked(client.billingPortal.sessions.create).mockRejectedValueOnce({
      type: 'StripeInvalidRequestError',
      code: 'resource_missing',
    });

    await expect(
      gateway.createPortalSession({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        customerId: 'cus_deleted',
        returnUrl: 'https://studiq.test/app/billing',
      }),
    ).resolves.toEqual({ success: false, error: 'NOT_FOUND' });
  });

  describe('reconcileCheckout', () => {
    const personalOwner = {
      type: 'user' as const,
      userId: 'u-1',
      accountType: AccountType.STUDENT,
    };

    it('verifies ownership, then reuses the webhook activation path', async () => {
      const session = sessionFixture();
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(session);
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual(success({ activated: true }));

      expect(client.checkout.sessions.retrieve).toHaveBeenCalledWith('cs_1');
      expect(reconcileCheckout).toHaveBeenCalledWith(session);
    });

    it('refuses a session owned by another user', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(
        sessionFixture({ client_reference_id: 'u-other' }),
      );
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual({ success: false, error: 'FORBIDDEN' });
      expect(reconcileCheckout).not.toHaveBeenCalled();
    });

    it('refuses a session whose owner metadata does not match', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(
        sessionFixture({
          metadata: {
            studiq_owner_type: 'user',
            studiq_user_id: 'u-other',
            studiq_org_id: '',
          },
        }),
      );
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual({ success: false, error: 'FORBIDDEN' });
      expect(reconcileCheckout).not.toHaveBeenCalled();
    });

    it('verifies organization metadata for an org session', async () => {
      const orgOwner = {
        type: 'org' as const,
        orgId: 'org-1',
        userId: 'u-9',
        accountType: AccountType.MANAGER,
      };
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(
        sessionFixture({
          client_reference_id: 'org-1',
          metadata: {
            studiq_owner_type: 'org',
            studiq_user_id: 'u-9',
            studiq_org_id: 'org-2',
          },
        }),
      );
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: orgOwner, sessionId: 'cs_org' }),
      ).resolves.toEqual({ success: false, error: 'FORBIDDEN' });
      expect(reconcileCheckout).not.toHaveBeenCalled();
    });

    it('accepts an organization session whose reference and metadata match', async () => {
      const orgOwner = {
        type: 'org' as const,
        orgId: 'org-1',
        userId: 'u-9',
        accountType: AccountType.MANAGER,
      };
      const session = sessionFixture({
        client_reference_id: 'org-1',
        metadata: {
          studiq_owner_type: 'org',
          studiq_user_id: 'u-9',
          studiq_org_id: 'org-1',
        },
      });
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(session);
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: orgOwner, sessionId: 'cs_org' }),
      ).resolves.toEqual(success({ activated: true }));
      expect(reconcileCheckout).toHaveBeenCalledWith(session);
    });

    it('refuses a personal session flagged as an organization purchase', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(
        sessionFixture({
          metadata: {
            studiq_owner_type: 'org',
            studiq_user_id: 'u-1',
            studiq_org_id: 'org-1',
          },
        }),
      );
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual({ success: false, error: 'FORBIDDEN' });
      expect(reconcileCheckout).not.toHaveBeenCalled();
    });

    it('refuses a session without owner metadata or a reference id', async () => {
      vi.mocked(client.checkout.sessions.retrieve)
        .mockResolvedValueOnce(sessionFixture({ metadata: null }))
        .mockResolvedValueOnce(sessionFixture({ client_reference_id: null }));
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual({ success: false, error: 'FORBIDDEN' });
      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_2' }),
      ).resolves.toEqual({ success: false, error: 'FORBIDDEN' });
      expect(reconcileCheckout).not.toHaveBeenCalled();
    });

    it('treats no_payment_required as paid', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(
        sessionFixture({ payment_status: 'no_payment_required' }),
      );
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual(success({ activated: true }));
      expect(reconcileCheckout).toHaveBeenCalled();
    });

    it('refuses a session from the other Stripe mode', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(
        sessionFixture({ livemode: true }),
      );
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual({ success: false, error: 'BAD_REQUEST' });
      expect(reconcileCheckout).not.toHaveBeenCalled();
    });

    it('maps a thrown activation error to SERVICE_UNAVAILABLE', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(sessionFixture());
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );
      reconcileCheckout.mockRejectedValueOnce(new Error('outage'));

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
    });

    it('does not activate an unpaid session', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(
        sessionFixture({ payment_status: 'unpaid' }),
      );
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual(success({ activated: false }));
      expect(reconcileCheckout).not.toHaveBeenCalled();
    });

    it('propagates a webhook activation failure', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(sessionFixture());
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );
      reconcileCheckout.mockResolvedValueOnce(failure('SERVICE_UNAVAILABLE'));

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
    });

    it('carries the seat-change kind so the page names the change', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(sessionFixture());
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );
      reconcileCheckout.mockResolvedValueOnce(
        success({ activated: true, kind: 'seat_quantity' as const }),
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual(success({ activated: true, kind: 'seat_quantity' }));
    });

    it('carries a failed refund as its own outcome', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockResolvedValueOnce(sessionFixture());
      const { gateway: withWebhooks, reconcileCheckout } = createGatewayWithWebhooks(
        client,
        repository,
      );
      reconcileCheckout.mockResolvedValueOnce(
        success({ activated: false, kind: 'seat_quantity' as const, refundFailed: true }),
      );

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_1' }),
      ).resolves.toEqual(success({ activated: false, kind: 'seat_quantity', refundFailed: true }));
    });

    it('maps a Stripe-side deletion to NOT_FOUND', async () => {
      vi.mocked(client.checkout.sessions.retrieve).mockRejectedValueOnce({
        type: 'StripeInvalidRequestError',
        code: 'resource_missing',
      });
      const { gateway: withWebhooks } = createGatewayWithWebhooks(client, repository);

      await expect(
        withWebhooks.reconcileCheckout({ owner: personalOwner, sessionId: 'cs_missing' }),
      ).resolves.toEqual({ success: false, error: 'NOT_FOUND' });
    });
  });

  describe('changePlan', () => {
    const changePlanInput = {
      owner: { type: 'user' as const, userId: 'u-1', accountType: AccountType.STUDENT },
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      currentPlanKey: 'plus',
      targetPlanKey: 'pro',
      targetPriceId: 'price_pro',
      planName: 'StudiQ Pro',
      currency: 'PLN',
      direction: 'upgrade' as const,
      resume: false,
      pendingPlanKey: null,
      idempotencyKey: 'change-key',
    };

    it('creates a Checkout Session for the prorated difference and moves nothing yet', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1000 }),
      );
      vi.mocked(client.prices.list).mockResolvedValueOnce(
        asJson<Stripe.ApiList<Stripe.Price>>({ data: [] }),
      );
      vi.mocked(client.prices.create).mockResolvedValueOnce(
        asJson<Stripe.Price>({ id: 'price_delta_1000' }),
      );

      const result = await gateway.changePlan(changePlanInput);

      expect(result).toEqual(
        success({
          status: 'payment_required',
          checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1',
          sessionId: 'cs_1',
        }),
      );
      // The period is kept: the preview must not reset the anchor.
      expect(client.invoices.createPreview).toHaveBeenCalledWith({
        customer: 'cus_1',
        subscription: 'sub_1',
        subscription_details: {
          items: [{ id: 'si_1', price: 'price_pro', quantity: 1 }],
          proration_behavior: 'always_invoice',
          cancel_at_period_end: false,
        },
      });
      // The delta is paid at Checkout; moving the item here would charge it
      // twice.
      expect(client.subscriptions.update).not.toHaveBeenCalled();
      expect(client.checkout.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'payment',
          customer: 'cus_1',
          line_items: [{ price: 'price_delta_1000', quantity: 1 }],
          success_url:
            'https://studiq.test/billing/success?session_id={CHECKOUT_SESSION_ID}&kind=plan_change&plan_id=pro&scope=personal',
          cancel_url: 'https://studiq.test/app/billing?checkout=canceled',
        }),
        { idempotencyKey: 'change-key' },
      );
      // No 30-minute expiry: the deterministic key relies on Stripe's 24 h
      // default so a replay sends identical parameters.
      const [sessionParams] = firstCall(vi.mocked(client.checkout.sessions.create));
      expect(sessionParams).not.toHaveProperty('expires_at');
      expect(sessionParams.metadata).toMatchObject({
        studiq_owner_type: 'user',
        studiq_plan_key: 'pro',
        studiq_plan_change: 'upgrade',
        studiq_plan_from_key: 'plus',
        studiq_plan_subscription_id: 'sub_1',
        studiq_plan_from_price_id: 'price_plus',
        studiq_plan_target_price_id: 'price_pro',
        studiq_plan_period_end: '2027-02-14T08:00:00.000Z',
      });
      // The delta Price is the plan delta, on the target plan's Product.
      expect(client.prices.create).toHaveBeenCalledWith(
        expect.objectContaining({
          unit_amount: 1000,
          lookup_key: 'studiq_plan_delta_pro_1000',
          nickname: 'StudiQ Pro — plan delta',
        }),
        { idempotencyKey: 'studiq-plan-delta-price:test:pro:1000' },
      );
    });

    it('sends a personal manager to the personal billing page, not the org dashboard', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1000 }),
      );
      vi.mocked(client.prices.list).mockResolvedValueOnce(
        asJson<Stripe.ApiList<Stripe.Price>>({ data: [] }),
      );
      vi.mocked(client.prices.create).mockResolvedValueOnce(
        asJson<Stripe.Price>({ id: 'price_delta_1000' }),
      );

      await gateway.changePlan({
        ...changePlanInput,
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.MANAGER },
      });

      // `billingPath(MANAGER)` is `/manage/billing`; a personal change belongs
      // on the own-subscription surface, and its return carries the scope.
      const [params] = firstCall(vi.mocked(client.checkout.sessions.create));
      expect(params.success_url).toContain('&scope=personal');
      expect(params.cancel_url).toBe('https://studiq.test/app/billing?checkout=canceled');
    });

    it('applies a credit-covered difference with always_invoice and no session', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 0 }),
      );

      const result = await gateway.changePlan(changePlanInput);

      expect(result).toEqual(success({ status: 'applied', releasedSchedule: false }));
      // A customer credit balance covers the difference; `always_invoice`
      // consumes it. `none` would move the plan and leave the credit unspent.
      expect(client.subscriptions.update).toHaveBeenCalledWith(
        'sub_1',
        {
          items: [{ id: 'si_1', price: 'price_pro' }],
          proration_behavior: 'always_invoice',
        },
        { idempotencyKey: 'change-key:apply' },
      );
      const [params] = firstCall(vi.mocked(client.subscriptions.update));
      expect(params).not.toHaveProperty('billing_cycle_anchor');
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('lets a sub-minimum difference ride the next invoice with create_prorations', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      // Below Stripe's PLN 2.00 minimum one-off charge.
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 199 }),
      );

      const result = await gateway.changePlan(changePlanInput);

      expect(result).toEqual(success({ status: 'applied', releasedSchedule: false }));
      expect(client.subscriptions.update).toHaveBeenCalledWith(
        'sub_1',
        { items: [{ id: 'si_1', price: 'price_pro' }], proration_behavior: 'create_prorations' },
        { idempotencyKey: 'change-key:apply' },
      );
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('leaves a pending schedule and the subscription untouched while an upgrade awaits payment', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sched_old' }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1000 }),
      );

      const result = await gateway.changePlan(changePlanInput);

      // Abandoning the checkout must keep a scheduled downgrade exactly as it
      // was; the completion releases it only after the payment.
      expect(result).toMatchObject({ success: true, data: { status: 'payment_required' } });
      expect(client.subscriptionSchedules.release).not.toHaveBeenCalled();
      expect(client.subscriptions.update).not.toHaveBeenCalled();
      expect(client.checkout.sessions.create).toHaveBeenCalled();
    });

    it('releases a pending schedule before applying a credit-covered change', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sched_old' }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 0 }),
      );

      await gateway.changePlan(changePlanInput);

      expect(client.subscriptionSchedules.release).toHaveBeenCalledWith('sched_old');
    });

    it('releases an expanded schedule object before the mutation', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: { id: 'sched_expanded' } }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 0 }),
      );

      await gateway.changePlan(changePlanInput);

      expect(client.subscriptionSchedules.release).toHaveBeenCalledWith('sched_expanded');
      expect(
        firstRecorded(vi.mocked(client.subscriptionSchedules.release).mock.invocationCallOrder),
      ).toBeLessThan(
        firstRecorded(vi.mocked(client.subscriptions.update).mock.invocationCallOrder),
      );
    });

    it('treats an already-released schedule as benign', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sched_old' }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 0 }),
      );
      vi.mocked(client.subscriptionSchedules.release).mockRejectedValueOnce({
        type: 'StripeInvalidRequestError',
        message: 'This subscription schedule has already been released.',
      });

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual(
        success({ status: 'applied', releasedSchedule: true }),
      );
      expect(client.subscriptions.update).toHaveBeenCalled();
    });

    it('applies nothing when Stripe already bills the target price', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());

      const result = await gateway.changePlan({
        ...changePlanInput,
        targetPriceId: 'price_plus',
      });

      expect(result).toEqual(success({ status: 'applied' }));
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
      expect(client.subscriptions.update).not.toHaveBeenCalled();
      expect(client.subscriptionSchedules.create).not.toHaveBeenCalled();
    });

    it('refuses a subscription that belongs to another customer', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ customer: 'cus_other' }),
      );

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual({
        success: false,
        error: 'FORBIDDEN',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('resolves a rotated (unmapped) live Price through the Price metadata', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(repository.findPriceById).mockResolvedValueOnce(success(null));
      vi.mocked(client.prices.retrieve).mockResolvedValueOnce(
        asJson<Stripe.Price>({
          id: 'price_plus',
          object: 'price',
          metadata: { studiq_plan_key: 'plus' },
        }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 0 }),
      );

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual(
        success({ status: 'applied', releasedSchedule: false }),
      );
      expect(client.prices.retrieve).toHaveBeenCalledWith('price_plus');
      expect(client.subscriptions.update).toHaveBeenCalled();
    });

    it('refuses a rotated Price whose metadata names another plan', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(repository.findPriceById).mockResolvedValueOnce(success(null));
      vi.mocked(client.prices.retrieve).mockResolvedValueOnce(
        asJson<Stripe.Price>({
          id: 'price_plus',
          object: 'price',
          metadata: { studiq_plan_key: 'pro' },
        }),
      );

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual({
        success: false,
        error: 'CONFLICT',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('reports a transient Price read failure as retryable, not as a conflict', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(repository.findPriceById).mockResolvedValueOnce(success(null));
      vi.mocked(client.prices.retrieve).mockRejectedValueOnce({
        type: 'StripeRateLimitError',
      });

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual({
        success: false,
        error: 'RATE_LIMITED',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('refuses a stale mirror whose plan does not match the live price', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(repository.findPriceById).mockResolvedValueOnce(
        success(listedPrice({ planKey: 'pro', stripePriceId: 'price_plus' })),
      );

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual({
        success: false,
        error: 'CONFLICT',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('fails closed for a multi-item subscription', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({
          items: {
            data: [
              {
                id: 'si_1',
                price: { id: 'price_plus' },
                current_period_start: 1,
                current_period_end: 2,
              },
              {
                id: 'si_2',
                price: { id: 'price_addon' },
                current_period_start: 1,
                current_period_end: 2,
              },
            ],
          },
        }),
      );

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual({
        success: false,
        error: 'SERVICE_UNAVAILABLE',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('maps a schedule creation failure', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptionSchedules.create).mockRejectedValueOnce({
        type: 'StripeRateLimitError',
      });

      await expect(
        gateway.changePlan({ ...changePlanInput, direction: 'downgrade' }),
      ).resolves.toEqual({ success: false, error: 'RATE_LIMITED' });
    });

    it('maps a schedule update failure', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptionSchedules.create).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1' }),
      );
      vi.mocked(client.subscriptionSchedules.retrieve).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1', status: 'active' }),
      );
      vi.mocked(client.subscriptionSchedules.update).mockRejectedValueOnce(new Error('outage'));

      await expect(
        gateway.changePlan({ ...changePlanInput, direction: 'downgrade' }),
      ).resolves.toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
    });

    it('maps a non-benign release failure', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sched_old' }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 0 }),
      );
      vi.mocked(client.subscriptionSchedules.release).mockRejectedValueOnce(new Error('outage'));

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual({
        success: false,
        error: 'SERVICE_UNAVAILABLE',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('clears a scheduled cancellation in the direct upgrade update', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ cancel_at_period_end: true }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 0 }),
      );

      await gateway.changePlan({ ...changePlanInput, resume: true });

      expect(client.subscriptions.update).toHaveBeenCalledWith(
        'sub_1',
        expect.objectContaining({ cancel_at_period_end: false }),
        { idempotencyKey: 'change-key:apply' },
      );
    });

    it('clears a scheduled cancellation before scheduling a downgrade', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ cancel_at_period_end: true }),
      );
      vi.mocked(client.subscriptions.update).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptionSchedules.create).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1' }),
      );
      vi.mocked(client.subscriptionSchedules.retrieve).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1', status: 'active' }),
      );
      vi.mocked(client.subscriptionSchedules.update).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1' }),
      );

      await gateway.changePlan({ ...changePlanInput, direction: 'downgrade', resume: true });

      expect(client.subscriptions.update).toHaveBeenCalledWith('sub_1', {
        cancel_at_period_end: false,
      });
      expect(
        firstRecorded(vi.mocked(client.subscriptions.update).mock.invocationCallOrder),
      ).toBeLessThan(
        firstRecorded(vi.mocked(client.subscriptionSchedules.create).mock.invocationCallOrder),
      );
    });

    it('schedules a downgrade at the current period end', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptionSchedules.create).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1' }),
      );
      vi.mocked(client.subscriptionSchedules.retrieve).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1', status: 'active' }),
      );
      vi.mocked(client.subscriptionSchedules.update).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1' }),
      );

      const result = await gateway.changePlan({ ...changePlanInput, direction: 'downgrade' });

      // A downgrade charges nothing today: it names the period end instead.
      expect(result).toEqual(
        success({ status: 'scheduled', effectiveAt: '2027-02-14T08:00:00.000Z' }),
      );
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
      expect(client.subscriptionSchedules.create).toHaveBeenCalledWith(
        { from_subscription: 'sub_1' },
        { idempotencyKey: 'change-key:schedule' },
      );
      expect(client.subscriptionSchedules.update).toHaveBeenCalledWith(
        'sched_1',
        {
          phases: [
            {
              start_date: 1_800_000_000,
              end_date: 1_802_592_000,
              items: [{ price: 'price_plus', quantity: 1 }],
              metadata: {},
            },
            {
              start_date: 1_802_592_000,
              items: [{ price: 'price_pro', quantity: 1 }],
              metadata: {},
            },
          ],
        },
        { idempotencyKey: 'change-key:phases:sched_1' },
      );
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('replaces a replayed schedule that was released', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptionSchedules.create)
        .mockResolvedValueOnce(asJson<Stripe.SubscriptionSchedule>({ id: 'sched_released' }))
        .mockResolvedValueOnce(asJson<Stripe.SubscriptionSchedule>({ id: 'sched_new' }));
      vi.mocked(client.subscriptionSchedules.retrieve)
        .mockResolvedValueOnce(
          asJson<Stripe.SubscriptionSchedule>({ id: 'sched_released', status: 'released' }),
        )
        .mockResolvedValueOnce(
          asJson<Stripe.SubscriptionSchedule>({ id: 'sched_new', status: 'active' }),
        );
      vi.mocked(client.subscriptionSchedules.update).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_new' }),
      );

      await expect(
        gateway.changePlan({ ...changePlanInput, direction: 'downgrade' }),
      ).resolves.toEqual(success({ status: 'scheduled', effectiveAt: '2027-02-14T08:00:00.000Z' }));

      expect(client.subscriptionSchedules.create).toHaveBeenNthCalledWith(
        2,
        { from_subscription: 'sub_1' },
        { idempotencyKey: 'change-key:schedule:sched_released' },
      );
      expect(client.subscriptionSchedules.update).toHaveBeenCalledWith(
        'sched_new',
        expect.any(Object),
        { idempotencyKey: 'change-key:phases:sched_new' },
      );
    });

    it('keeps replacing schedules until a retrieved one is active', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptionSchedules.create)
        .mockResolvedValueOnce(asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1' }))
        .mockResolvedValueOnce(asJson<Stripe.SubscriptionSchedule>({ id: 'sched_2' }))
        .mockResolvedValueOnce(asJson<Stripe.SubscriptionSchedule>({ id: 'sched_3' }));
      vi.mocked(client.subscriptionSchedules.retrieve)
        .mockResolvedValueOnce(
          asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1', status: 'released' }),
        )
        .mockResolvedValueOnce(
          asJson<Stripe.SubscriptionSchedule>({ id: 'sched_2', status: 'canceled' }),
        )
        .mockResolvedValueOnce(
          asJson<Stripe.SubscriptionSchedule>({ id: 'sched_3', status: 'active' }),
        );
      vi.mocked(client.subscriptionSchedules.update).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_3' }),
      );

      await expect(
        gateway.changePlan({ ...changePlanInput, direction: 'downgrade' }),
      ).resolves.toEqual(success({ status: 'scheduled', effectiveAt: '2027-02-14T08:00:00.000Z' }));

      expect(client.subscriptionSchedules.create).toHaveBeenNthCalledWith(
        2,
        { from_subscription: 'sub_1' },
        { idempotencyKey: 'change-key:schedule:sched_1' },
      );
      expect(client.subscriptionSchedules.create).toHaveBeenNthCalledWith(
        3,
        { from_subscription: 'sub_1' },
        { idempotencyKey: 'change-key:schedule:sched_2' },
      );
      expect(client.subscriptionSchedules.update).toHaveBeenCalledWith(
        'sched_3',
        expect.any(Object),
        { idempotencyKey: 'change-key:phases:sched_3' },
      );
    });

    it('fails closed when the subscription has no item', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ items: { data: [] } }),
      );

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual({
        success: false,
        error: 'SERVICE_UNAVAILABLE',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('fails closed when a downgrade has no period boundary', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({
          items: {
            data: [
              {
                id: 'si_1',
                price: { id: 'price_plus' },
                current_period_start: 1_800_000_000,
                current_period_end: null,
              },
            ],
          },
        }),
      );

      await expect(
        gateway.changePlan({ ...changePlanInput, direction: 'downgrade' }),
      ).resolves.toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
      expect(client.subscriptionSchedules.create).not.toHaveBeenCalled();
    });

    it('maps provider failures through the shared Stripe mapping', async () => {
      vi.mocked(client.subscriptions.retrieve).mockRejectedValueOnce({
        type: 'StripeInvalidRequestError',
        code: 'resource_missing',
      });

      await expect(gateway.changePlan(changePlanInput)).resolves.toEqual({
        success: false,
        error: 'NOT_FOUND',
      });
    });
  });

  describe('previewChange', () => {
    const previewInput = {
      owner: { type: 'user' as const, userId: 'u-1', accountType: AccountType.STUDENT },
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      currentPlanKey: 'plus',
      targetPlanKey: 'pro',
      targetPriceId: 'price_pro',
      planName: 'StudiQ Pro',
      currency: 'PLN',
      direction: 'upgrade' as const,
      resume: false,
      pendingPlanKey: null,
    };

    it('previews an upgrade with Stripe’s amount and the target period start', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(previewInvoice());

      const result = await gateway.previewChange(previewInput);

      expect(result).toEqual(
        success({
          direction: 'upgrade',
          currentPlanKey: 'plus',
          targetPlanKey: 'pro',
          amountDue: 3999,
          currency: 'PLN',
          effectiveAt: '2027-01-15T08:00:00.000Z',
          resumesAtPeriodEnd: false,
          replacesPendingPlanKey: null,
          blockedBySchedule: false,
        }),
      );
      expect(client.invoices.createPreview).toHaveBeenCalledWith({
        customer: 'cus_1',
        subscription: 'sub_1',
        subscription_details: {
          items: [{ id: 'si_1', price: 'price_pro', quantity: 1 }],
          proration_behavior: 'always_invoice',
          cancel_at_period_end: false,
        },
      });
      // Read-only: no provider mutation and no schedule.
      expect(client.subscriptions.update).not.toHaveBeenCalled();
      expect(client.subscriptionSchedules.create).not.toHaveBeenCalled();
    });

    it('previews a scheduled-downgrade subscription without the cancellation flag', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sub_sched_1' }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(previewInvoice());

      const result = await gateway.previewChange({ ...previewInput, pendingPlanKey: 'free' });

      expect(result).toEqual(
        success({
          direction: 'upgrade',
          currentPlanKey: 'plus',
          targetPlanKey: 'pro',
          amountDue: 3999,
          currency: 'PLN',
          effectiveAt: '2027-01-15T08:00:00.000Z',
          resumesAtPeriodEnd: false,
          replacesPendingPlanKey: 'free',
          blockedBySchedule: false,
        }),
      );
      expect(client.invoices.createPreview).toHaveBeenCalledWith({
        customer: 'cus_1',
        subscription: 'sub_1',
        subscription_details: {
          items: [{ id: 'si_1', price: 'price_pro', quantity: 1 }],
          proration_behavior: 'always_invoice',
        },
      });
    });

    it('reports a schedule refusal as a typed block instead of a dead end', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sub_sched_1' }),
      );
      vi.mocked(client.invoices.createPreview).mockRejectedValueOnce({
        type: 'StripeInvalidRequestError',
        message:
          'The subscription is managed by the subscription schedule `sub_sched_1`, and updating any cancelation behavior is not allowed.',
      });

      const result = await gateway.previewChange({ ...previewInput, pendingPlanKey: 'free' });

      expect(result).toEqual(
        success({
          direction: 'upgrade',
          currentPlanKey: 'plus',
          targetPlanKey: 'pro',
          amountDue: 0,
          currency: 'PLN',
          effectiveAt: '2027-02-14T08:00:00.000Z',
          resumesAtPeriodEnd: false,
          replacesPendingPlanKey: 'free',
          blockedBySchedule: true,
        }),
      );
    });

    it('previews a downgrade at the current period end without a Stripe invoice call', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());

      const result = await gateway.previewChange({
        ...previewInput,
        direction: 'downgrade',
      });

      expect(result).toEqual(
        success({
          direction: 'downgrade',
          currentPlanKey: 'plus',
          targetPlanKey: 'pro',
          amountDue: 0,
          currency: 'PLN',
          effectiveAt: '2027-02-14T08:00:00.000Z',
          resumesAtPeriodEnd: false,
          replacesPendingPlanKey: null,
          blockedBySchedule: false,
        }),
      );
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('marks a preview that resumes a scheduled cancellation', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ cancel_at_period_end: true }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(previewInvoice());

      const result = await gateway.previewChange({ ...previewInput, resume: true });

      expect(result).toMatchObject({ success: true, data: { resumesAtPeriodEnd: true } });
      expect(client.invoices.createPreview).toHaveBeenCalledWith(
        expect.objectContaining({
          subscription_details: {
            items: [{ id: 'si_1', price: 'price_pro', quantity: 1 }],
            proration_behavior: 'always_invoice',
            cancel_at_period_end: false,
          },
        }),
      );
    });

    it('fails closed when the preview has no line for the target price', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ lines: { data: [] } }),
      );

      await expect(gateway.previewChange(previewInput)).resolves.toEqual({
        success: false,
        error: 'SERVICE_UNAVAILABLE',
      });
    });

    it('maps a Stripe preview failure instead of returning an estimate', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.invoices.createPreview).mockRejectedValueOnce({
        type: 'StripeInvalidRequestError',
        message: 'This subscription cannot be previewed.',
      });

      await expect(gateway.previewChange(previewInput)).resolves.toEqual({
        success: false,
        error: 'BAD_REQUEST',
      });
    });

    it('refuses a subscription that belongs to another customer', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ customer: 'cus_other' }),
      );

      await expect(gateway.previewChange(previewInput)).resolves.toEqual({
        success: false,
        error: 'FORBIDDEN',
      });
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
    });
  });

  describe('previewQuantity and changeQuantity (#1511)', () => {
    const quantityInput = {
      owner: {
        type: 'org' as const,
        orgId: 'org-1',
        userId: 'u-9',
        accountType: AccountType.MANAGER,
      },
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      poolId: 'pool-1',
      planKey: 'plus',
      planName: 'StudiQ Plus',
      currentPriceId: 'price_plus',
      currentQuantity: 5,
      targetQuantity: 3,
      unitAmount: 999,
      currency: 'PLN',
      currentPeriodEnd: '2027-02-14T08:00:00.000Z',
      snapshotGeneration: 7,
      idempotencyKey: 'quantity-key',
    };

    /** `changeQuantity` increases start from the live count the provider bills. */
    function increase(targetQuantity: number) {
      return { ...quantityInput, currentQuantity: 3, targetQuantity };
    }

    it('previews a decrease as zero with the period end, and asks Stripe nothing', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(5));

      const result = await gateway.previewQuantity(quantityInput);

      expect(result).toEqual(
        success(
          expect.objectContaining({
            direction: 'downgrade',
            amountDue: 0,
            currency: 'PLN',
            effectiveAt: '2027-02-14T08:00:00.000Z',
            targetQuantity: 3,
          }),
        ),
      );
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('previews an increase from the provider', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(3));
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1998 }),
      );

      const result = await gateway.previewQuantity(increase(4));

      expect(result).toMatchObject({
        success: true,
        data: { direction: 'upgrade', amountDue: 1998, targetQuantity: 4 },
      });
      expect(client.invoices.createPreview).toHaveBeenCalledWith({
        customer: 'cus_1',
        subscription: 'sub_1',
        subscription_details: {
          items: [{ id: 'si_1', quantity: 4 }],
          proration_behavior: 'always_invoice',
        },
      });
    });

    it('answers zero and skips Stripe when the target is already the live count', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(5));

      const result = await gateway.previewQuantity(quantityInput);

      expect(result).toMatchObject({ success: true, data: { amountDue: 0 } });
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
    });

    it('creates a payment-mode Checkout on the plan Product, with tax and an invoice', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(3));
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1998 }),
      );
      vi.mocked(client.prices.list).mockResolvedValueOnce(
        asJson<Stripe.ApiList<Stripe.Price>>({ data: [] }),
      );
      vi.mocked(client.prices.create).mockResolvedValueOnce(
        asJson<Stripe.Price>({ id: 'price_delta_1998' }),
      );

      const result = await gateway.changeQuantity(increase(4));

      expect(result).toEqual(
        success({
          status: 'payment_required',
          checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1',
          sessionId: 'cs_1',
        }),
      );
      // The delta is a real Price on the plan's existing Product: the product
      // tax code and the tax-inclusive behaviour reach this charge too.
      expect(repository.findListedPrice).toHaveBeenCalledWith('plus', 'monthly', false);
      expect(client.prices.retrieve).toHaveBeenCalledWith('price_plus');
      expect(client.prices.create).toHaveBeenCalledWith(
        {
          product: 'prod_plus',
          currency: 'pln',
          unit_amount: 1998,
          tax_behavior: 'inclusive',
          lookup_key: 'studiq_seat_delta_plus_1998',
          nickname: 'StudiQ Plus — seat delta',
          metadata: { studiq_plan_key: 'plus', studiq_seat_delta: '1998' },
        },
        { idempotencyKey: 'studiq-seat-delta-price:test:plus:1998' },
      );
      expect(client.checkout.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'payment',
          customer: 'cus_1',
          client_reference_id: 'org-1',
          line_items: [{ price: 'price_delta_1998', quantity: 1 }],
          managed_payments: { enabled: true },
          invoice_creation: { enabled: true },
          success_url:
            'https://studiq.test/manage/seats?session_id={CHECKOUT_SESSION_ID}&org_id=org-1',
        }),
        { idempotencyKey: 'quantity-key' },
      );
      const [sessionParams] = firstCall(vi.mocked(client.checkout.sessions.create));
      expect(sessionParams.metadata).toMatchObject({
        studiq_owner_type: 'org',
        studiq_org_id: 'org-1',
        studiq_seat_pool_quantity: 'increase',
        studiq_seat_pool_id: 'pool-1',
        studiq_seat_pool_subscription_id: 'sub_1',
        studiq_seat_pool_target_quantity: '4',
        studiq_seat_pool_generation: '7',
        studiq_seat_pool_delta: '1',
      });
      // The delta is paid at Checkout; moving the item here would charge it
      // twice (once as proration, once as the paid session).
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('retires the plan’s superseded delta Price when it creates a new one', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(3));
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1998 }),
      );
      vi.mocked(client.prices.list)
        .mockResolvedValueOnce(asJson<Stripe.ApiList<Stripe.Price>>({ data: [] }))
        // The retirement scan: one old delta Price for this plan and one
        // subscription Price, which carries no delta marker and must stay.
        .mockResolvedValueOnce(
          asJson<Stripe.ApiList<Stripe.Price>>({
            data: [
              {
                id: 'price_delta_old',
                active: true,
                type: 'one_time',
                metadata: { studiq_plan_key: 'plus', studiq_seat_delta: '999' },
              },
              {
                id: 'price_plus',
                active: true,
                type: 'recurring',
                metadata: { studiq_plan_key: 'plus' },
              },
            ],
          }),
        );
      vi.mocked(client.prices.create).mockResolvedValueOnce(
        asJson<Stripe.Price>({ id: 'price_delta_1998' }),
      );

      await gateway.changeQuantity(increase(4));

      // A Price per historical amount would accumulate forever otherwise.
      expect(client.prices.update).toHaveBeenCalledWith('price_delta_old', { active: false });
      expect(client.prices.update).toHaveBeenCalledTimes(1);
    });

    it('reuses the delta Price found by its lookup key', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(3));
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1998 }),
      );
      vi.mocked(client.prices.list).mockResolvedValueOnce(
        asJson<Stripe.ApiList<Stripe.Price>>({
          data: [
            {
              id: 'price_delta_existing',
              type: 'one_time',
              product: 'prod_plus',
              currency: 'pln',
              unit_amount: 1998,
              tax_behavior: 'inclusive',
              active: true,
            },
          ],
        }),
      );

      await gateway.changeQuantity(increase(4));

      expect(client.prices.list).toHaveBeenCalledWith({
        lookup_keys: ['studiq_seat_delta_plus_1998'],
        active: true,
        limit: 1,
      });
      expect(client.prices.create).not.toHaveBeenCalled();
      const [params] = firstCall(vi.mocked(client.checkout.sessions.create));
      expect(params.line_items).toEqual([{ price: 'price_delta_existing', quantity: 1 }]);
    });

    it('fails closed when Stripe refuses Managed Payments on the delta session', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(3));
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1998 }),
      );
      vi.mocked(client.checkout.sessions.create).mockRejectedValueOnce({
        type: 'StripeInvalidRequestError',
        param: 'managed_payments[enabled]',
        message: 'Managed Payments is not available for this account',
      });

      await expect(gateway.changeQuantity(increase(4))).resolves.toEqual({
        success: false,
        error: 'SERVICE_UNAVAILABLE',
      });
    });

    it('applies a credit-covered increase through Stripe so the credit is consumed', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(3));
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 0 }),
      );
      vi.mocked(client.subscriptions.update).mockResolvedValueOnce(liveQuantitySubscription(4));

      const result = await gateway.changeQuantity(increase(4));

      expect(result).toEqual(success({ status: 'applied', releasedSchedule: false }));
      // The customer has a credit balance; `always_invoice` draws it down. A
      // `none` update would add the seats and leave the credit unspent.
      expect(client.subscriptions.update).toHaveBeenCalledWith(
        'sub_1',
        { items: [{ id: 'si_1', quantity: 4 }], proration_behavior: 'always_invoice' },
        { idempotencyKey: 'quantity-key:apply' },
      );
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('schedules a decrease with no proration and never moves the count', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(5));
      vi.mocked(client.subscriptionSchedules.create).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_q_1', status: 'not_started' }),
      );
      vi.mocked(client.subscriptionSchedules.retrieve).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_q_1', status: 'not_started' }),
      );

      const result = await gateway.changeQuantity(quantityInput);

      expect(result).toEqual(
        success({ status: 'scheduled', effectiveAt: '2027-02-14T08:00:00.000Z' }),
      );
      expect(client.subscriptionSchedules.update).toHaveBeenCalledWith(
        'sched_q_1',
        {
          end_behavior: 'release',
          phases: [
            {
              start_date: 1_800_000_000,
              end_date: 1_802_592_000,
              items: [{ price: 'price_plus', quantity: 5 }],
              proration_behavior: 'none',
              metadata: {},
            },
            {
              start_date: 1_802_592_000,
              items: [{ price: 'price_plus', quantity: 3 }],
              proration_behavior: 'none',
              metadata: {},
            },
          ],
        },
        { idempotencyKey: 'quantity-key:phases:sched_q_1' },
      );
      // No refund and no credit: the item itself never moves here.
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('schedules phase 1 from the live item count, not the mirror copy', async () => {
      // The mirror says 5 but the provider already bills 4: phase 1 must keep
      // what the provider actually bills.
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(4));
      vi.mocked(client.subscriptionSchedules.create).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_q_2', status: 'not_started' }),
      );
      vi.mocked(client.subscriptionSchedules.retrieve).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_q_2', status: 'not_started' }),
      );

      await gateway.changeQuantity({ ...quantityInput, currentQuantity: 5, targetQuantity: 3 });

      expect(client.subscriptionSchedules.update).toHaveBeenCalledWith(
        'sched_q_2',
        expect.objectContaining({
          phases: [
            expect.objectContaining({ items: [{ price: 'price_plus', quantity: 4 }] }),
            expect.objectContaining({ items: [{ price: 'price_plus', quantity: 3 }] }),
          ],
        }),
        { idempotencyKey: 'quantity-key:phases:sched_q_2' },
      );
    });

    it('keeps a pending reduction intact while an increase awaits payment', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        liveQuantitySubscription(3, { schedule: 'sub_sched_1' }),
      );
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        previewInvoice({ amount_due: 1998 }),
      );

      const result = await gateway.changeQuantity(increase(4));

      // Abandoning the checkout must not cancel the scheduled decrease: the
      // schedule is released only by the paid completion.
      expect(result).toMatchObject({ success: true, data: { status: 'payment_required' } });
      expect(client.subscriptionSchedules.release).not.toHaveBeenCalled();
      expect(client.checkout.sessions.create).toHaveBeenCalled();
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('applies nothing when Stripe already bills the target count', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(3));

      await expect(gateway.changeQuantity(increase(3))).resolves.toEqual(
        success({ status: 'applied', releasedSchedule: false }),
      );
      expect(client.subscriptions.update).not.toHaveBeenCalled();
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('releases a pending reduction when the manager keeps the current count', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        liveQuantitySubscription(3, { schedule: 'sub_sched_1' }),
      );

      const result = await gateway.changeQuantity(increase(3));

      expect(result).toEqual(success({ status: 'applied', releasedSchedule: true }));
      expect(client.subscriptionSchedules.release).toHaveBeenCalledWith('sub_sched_1');
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('refuses a live price that is not the pool mirror price', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        liveQuantitySubscription(5, {
          items: {
            data: [
              {
                id: 'si_1',
                quantity: 5,
                price: { id: 'price_rotated' },
                current_period_start: 1_800_000_000,
                current_period_end: 1_802_592_000,
              },
            ],
          },
        }),
      );

      await expect(gateway.changeQuantity(quantityInput)).resolves.toEqual({
        success: false,
        error: 'CONFLICT',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('refuses a quantity change on a subscription that cancels at period end', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        liveQuantitySubscription(5, { cancel_at_period_end: true }),
      );

      await expect(gateway.changeQuantity(quantityInput)).resolves.toEqual({
        success: false,
        error: 'CONFLICT',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('refuses a live price whose mapped plan is not the pool plan', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(liveQuantitySubscription(5));
      vi.mocked(repository.findPriceById).mockResolvedValueOnce(
        success(listedPrice({ planKey: 'pro', stripePriceId: 'price_plus' })),
      );

      await expect(gateway.changeQuantity(quantityInput)).resolves.toEqual({
        success: false,
        error: 'CONFLICT',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('refuses a subscription that belongs to another customer', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        liveQuantitySubscription(5, { customer: 'cus_other' }),
      );

      await expect(gateway.changeQuantity(quantityInput)).resolves.toEqual({
        success: false,
        error: 'FORBIDDEN',
      });
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });
  });

  describe('previewPoolTier and changePoolTier (#1511 PR5)', () => {
    const tierInput = {
      owner: {
        type: 'org' as const,
        orgId: 'org-1',
        userId: 'u-9',
        accountType: AccountType.MANAGER,
      },
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      poolId: 'pool-1',
      fromPlanKey: 'ai_lite',
      targetPlanKey: 'ai_pro',
      targetPriceId: 'price_ai_pro',
      targetPlanName: 'StudiQ AI Pro',
      currentPriceId: 'price_ai_lite',
      quantity: 3,
      unitAmount: 3999,
      currentUnitAmount: 1999,
      currency: 'PLN',
      direction: 'upgrade' as const,
      currentPeriodEnd: '2027-02-14T08:00:00.000Z',
      snapshotGeneration: 4,
      locale: 'pl' as const,
      idempotencyKey: 'tier-key',
    };
    const downgradeInput = {
      ...tierInput,
      fromPlanKey: 'ai_pro',
      targetPlanKey: 'ai_lite',
      targetPriceId: 'price_ai_lite',
      targetPlanName: 'StudiQ AI Lite',
      currentPriceId: 'price_ai_pro',
      unitAmount: 1999,
      currentUnitAmount: 3999,
      direction: 'downgrade' as const,
    };

    it('previews a decrease as zero with the period end', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        tierPoolSubscription('price_ai_pro'),
      );
      arrangeSourcePrice(repository, 'ai_pro', 'price_ai_pro', 3999);

      const result = await gateway.previewPoolTier(downgradeInput);

      expect(result).toMatchObject({
        success: true,
        data: {
          direction: 'downgrade',
          currentPlanKey: 'ai_pro',
          targetPlanKey: 'ai_lite',
          amountDue: 0,
          effectiveAt: new Date(1_802_592_000 * 1000).toISOString(),
          targetQuantity: 3,
        },
      });
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
    });

    it('previews an increase from the provider for the pool seats', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        tierPoolSubscription('price_ai_lite'),
      );
      arrangeSourcePrice(repository, 'ai_lite', 'price_ai_lite', 1999);
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        tierInvoice(6000, 'price_ai_pro'),
      );

      const result = await gateway.previewPoolTier(tierInput);

      expect(result).toMatchObject({
        success: true,
        data: {
          direction: 'upgrade',
          amountDue: 6000,
          targetQuantity: 3,
          effectiveAt: new Date(1_800_000_000 * 1000).toISOString(),
        },
      });
      expect(client.invoices.createPreview).toHaveBeenCalledWith({
        customer: 'cus_1',
        subscription: 'sub_1',
        subscription_details: {
          items: [{ id: 'si_1', price: 'price_ai_pro', quantity: 3 }],
          proration_behavior: 'always_invoice',
        },
      });
    });

    it('starts a paid Upgrade for an increase and carries the tier fence', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        tierPoolSubscription('price_ai_lite'),
      );
      arrangeSourcePrice(repository, 'ai_lite', 'price_ai_lite', 1999);
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        tierInvoice(6000, 'price_ai_pro'),
      );
      vi.mocked(client.prices.list).mockResolvedValueOnce(
        asJson<Stripe.ApiList<Stripe.Price>>({ data: [] }),
      );
      vi.mocked(client.prices.create).mockResolvedValueOnce(
        asJson<Stripe.Price>({ id: 'price_tier_delta' }),
      );

      const result = await gateway.changePoolTier(tierInput);

      expect(result).toEqual(
        success({
          status: 'payment_required',
          checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1',
          sessionId: 'cs_1',
        }),
      );
      // A tier delta Price is its own kind, so retiring one flow's Prices
      // never touches the others.
      expect(repository.findListedPrice).toHaveBeenCalledWith('ai_pro', 'monthly', false);
      expect(client.prices.create).toHaveBeenCalledWith(
        expect.objectContaining({
          unit_amount: 6000,
          lookup_key: 'studiq_tier_delta_ai_pro_6000',
          nickname: 'StudiQ AI Pro — tier delta',
          metadata: { studiq_plan_key: 'ai_pro', studiq_tier_delta: '6000' },
        }),
        { idempotencyKey: 'studiq-tier-delta-price:test:ai_pro:6000' },
      );
      const [sessionParams, options] = firstCall(vi.mocked(client.checkout.sessions.create));
      expect(options).toEqual({ idempotencyKey: 'tier-key' });
      expect(sessionParams).toMatchObject({
        mode: 'payment',
        customer: 'cus_1',
        client_reference_id: 'org-1',
        line_items: [{ price: 'price_tier_delta', quantity: 1 }],
        success_url:
          'https://studiq.test/manage/seats?session_id={CHECKOUT_SESSION_ID}&org_id=org-1',
        cancel_url: 'https://studiq.test/manage/seats?checkout=canceled&org_id=org-1',
      });
      expect(sessionParams.metadata).toMatchObject({
        studiq_owner_type: 'org',
        studiq_org_id: 'org-1',
        studiq_plan_key: 'ai_pro',
        studiq_seat_pool_tier: 'increase',
        studiq_seat_pool_id: 'pool-1',
        studiq_seat_pool_subscription_id: 'sub_1',
        studiq_seat_pool_from_plan_key: 'ai_lite',
        studiq_seat_pool_target_plan_key: 'ai_pro',
        studiq_seat_pool_from_price_id: 'price_ai_lite',
        studiq_seat_pool_target_price_id: 'price_ai_pro',
        studiq_seat_pool_period_end: '2027-02-14T08:00:00.000Z',
        studiq_seat_pool_generation: '4',
      });
      // The count never changes on a tier move, so no reader consumes a quantity
      // marker: `_seat_pool_quantity` would route the session to the seat-count
      // completion.
      expect(sessionParams.metadata).not.toHaveProperty('studiq_seat_pool_quantity');
      // The org-plan completion must never claim this session.
      expect(sessionParams.metadata).not.toHaveProperty('studiq_plan_change');
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('applies an increase below the one-off minimum with always_invoice', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        tierPoolSubscription('price_ai_lite'),
      );
      arrangeSourcePrice(repository, 'ai_lite', 'price_ai_lite', 1999);
      vi.mocked(client.invoices.createPreview).mockResolvedValueOnce(
        tierInvoice(100, 'price_ai_pro'),
      );

      const result = await gateway.changePoolTier(tierInput);

      expect(result).toEqual(success({ status: 'applied', releasedSchedule: false }));
      expect(client.subscriptions.update).toHaveBeenCalledWith(
        'sub_1',
        {
          items: [{ id: 'si_1', price: 'price_ai_pro', quantity: 3 }],
          proration_behavior: 'always_invoice',
        },
        { idempotencyKey: 'tier-key:apply' },
      );
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('schedules a decrease: current price and count to the boundary, then the target price', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        tierPoolSubscription('price_ai_pro'),
      );
      arrangeSourcePrice(repository, 'ai_pro', 'price_ai_pro', 3999);
      vi.mocked(client.subscriptionSchedules.create).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1' }),
      );
      vi.mocked(client.subscriptionSchedules.retrieve).mockResolvedValueOnce(
        asJson<Stripe.SubscriptionSchedule>({ id: 'sched_1', status: 'active' }),
      );

      const result = await gateway.changePoolTier(downgradeInput);

      expect(result).toEqual(
        success({
          status: 'scheduled',
          effectiveAt: new Date(1_802_592_000 * 1000).toISOString(),
        }),
      );
      const [scheduleId, params, options] = firstCall(
        vi.mocked(client.subscriptionSchedules.update),
      );
      expect(scheduleId).toBe('sched_1');
      expect(params).toMatchObject({ end_behavior: 'release' });
      expect(params.phases).toHaveLength(2);
      expect(params.phases?.[0]).toMatchObject({
        start_date: 1_800_000_000,
        end_date: 1_802_592_000,
        items: [{ price: 'price_ai_pro', quantity: 3 }],
        proration_behavior: 'none',
      });
      expect(params.phases?.[1]).toMatchObject({
        start_date: 1_802_592_000,
        items: [{ price: 'price_ai_lite', quantity: 3 }],
      });
      expect(params.phases?.[1]).not.toHaveProperty('end_date');
      expect(options).toEqual({ idempotencyKey: 'tier-key:phases:sched_1' });
      // A decrease charges nothing today, so no Preview and no Checkout.
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('answers applied without charging when the provider already bills the target', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        tierPoolSubscription('price_ai_pro'),
      );

      const result = await gateway.changePoolTier(tierInput);

      expect(result).toEqual(success({ status: 'applied' }));
      expect(client.invoices.createPreview).not.toHaveBeenCalled();
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });
  });

  describe('cancelAtPeriodEnd', () => {
    const cancelInput = {
      owner: { type: 'user' as const, userId: 'u-1', accountType: AccountType.STUDENT },
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      cancel: true,
    };

    it("schedules cancellation and returns Stripe's authoritative value", async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptions.update).mockResolvedValueOnce(
        asJson<Stripe.Subscription>({ id: 'sub_1', cancel_at_period_end: true }),
      );

      await expect(gateway.cancelAtPeriodEnd(cancelInput)).resolves.toEqual(
        success({ cancelAtPeriodEnd: true, releasedSchedule: false }),
      );
      expect(client.subscriptions.update).toHaveBeenCalledWith('sub_1', {
        cancel_at_period_end: true,
      });
    });

    it('reactivates before the period ends', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptions.update).mockResolvedValueOnce(
        asJson<Stripe.Subscription>({ id: 'sub_1', cancel_at_period_end: false }),
      );

      await expect(gateway.cancelAtPeriodEnd({ ...cancelInput, cancel: false })).resolves.toEqual(
        success({ cancelAtPeriodEnd: false, releasedSchedule: false }),
      );

      expect(client.subscriptions.update).toHaveBeenCalledWith('sub_1', {
        cancel_at_period_end: false,
      });
    });

    it('releases a pending schedule before scheduling cancellation', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sched_old' }),
      );
      vi.mocked(client.subscriptions.update).mockResolvedValueOnce(
        asJson<Stripe.Subscription>({ id: 'sub_1', cancel_at_period_end: true }),
      );

      await gateway.cancelAtPeriodEnd(cancelInput);

      expect(client.subscriptionSchedules.release).toHaveBeenCalledWith('sched_old');
    });

    it('maps a generic provider failure', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());
      vi.mocked(client.subscriptions.update).mockRejectedValueOnce(new Error('outage'));

      await expect(gateway.cancelAtPeriodEnd(cancelInput)).resolves.toEqual({
        success: false,
        error: 'SERVICE_UNAVAILABLE',
      });
    });
  });

  describe('releaseScheduledPlan', () => {
    const releaseInput = {
      owner: { type: 'user' as const, userId: 'u-1', accountType: AccountType.STUDENT },
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      currentPlanKey: 'plus',
    };

    it('detaches a pending downgrade schedule without touching the price', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sched_old' }),
      );

      await expect(gateway.releaseScheduledPlan(releaseInput)).resolves.toEqual(
        success({ released: true }),
      );
      expect(client.subscriptionSchedules.release).toHaveBeenCalledWith('sched_old');
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('refuses to release when a scheduled phase already changed the price', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sched_old' }),
      );
      vi.mocked(repository.findPriceById).mockResolvedValueOnce(
        success(listedPrice({ planKey: 'pro', stripePriceId: 'price_plus' })),
      );

      await expect(gateway.releaseScheduledPlan(releaseInput)).resolves.toEqual({
        success: false,
        error: 'CONFLICT',
      });
      expect(client.subscriptionSchedules.release).not.toHaveBeenCalled();
    });

    it('reports no schedule when the subscription has none', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(subscriptionFixture());

      await expect(gateway.releaseScheduledPlan(releaseInput)).resolves.toEqual(
        success({ released: false }),
      );
      expect(client.subscriptionSchedules.release).not.toHaveBeenCalled();
    });

    it('refuses a subscription that belongs to another customer', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ customer: 'cus_other' }),
      );

      await expect(gateway.releaseScheduledPlan(releaseInput)).resolves.toEqual({
        success: false,
        error: 'FORBIDDEN',
      });
      expect(client.subscriptionSchedules.release).not.toHaveBeenCalled();
    });

    it('treats an already-released schedule as released', async () => {
      vi.mocked(client.subscriptions.retrieve).mockResolvedValueOnce(
        subscriptionFixture({ schedule: 'sched_old' }),
      );
      vi.mocked(client.subscriptionSchedules.release).mockRejectedValueOnce(
        asJson<Error>({ type: 'StripeInvalidRequestError', message: 'Schedule already released' }),
      );

      await expect(gateway.releaseScheduledPlan(releaseInput)).resolves.toEqual(
        success({ released: true }),
      );
    });
  });

  it('refuses a mock webhook envelope on the Stripe driver', async () => {
    await expect(
      gateway.handleWebhook({
        kind: 'mock',
        ctx: asJson<RequestContext>({}),
        event: { type: '', session_id: '', plan_id: '' },
      }),
    ).resolves.toEqual({ success: false, error: 'BAD_REQUEST' });
  });

  it('delegates a stripe envelope to the webhook service', async () => {
    const handle = vi.fn().mockResolvedValue(success({ received: true }));
    const withWebhooks = new StripePaymentGateway({
      client,
      config,
      repository,
      webhooks: asService<StripeWebhookService>({ handle }),
    });

    await expect(
      withWebhooks.handleWebhook({
        kind: 'stripe',
        rawBody: '{"id":"evt_1"}',
        signature: 't=1,v1=abc',
      }),
    ).resolves.toEqual({ success: true, data: { received: true } });

    expect(handle).toHaveBeenCalledWith('{"id":"evt_1"}', 't=1,v1=abc');
  });
});
