import { STRIPE_API_VERSION } from '@studiq/server/lib/payment/stripe-client';
import type { StripeClient } from '@studiq/server/lib/payment/stripe-client';
import type { CatalogPlan, ListedPrice } from '@studiq/server/lib/payment/stripe-repository';
import type {
  PaymentRowInput,
  StripeWebhookRepository,
  SubscriptionMirror,
} from '@studiq/server/lib/payment/stripe-webhook.repository';
import { failure, success } from '@studiq/server/lib/service-result';
import { StripeWebhookService } from '@studiq/server/services/stripe-webhook.service';
// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asJson } from '#test/helpers/json';
import { firstCall, firstRecorded, requiredValue } from '#test/mocks/recorded';

const WEBHOOK_SECRET = 'whsec_test';
const CLAIM_TOKEN = '2026-11-01T09:00:00.000Z';
const NOW = new Date('2026-11-01T10:00:00.000Z');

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
    priceMonthly: 1999,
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
    priceMonthly: 9999,
    currency: 'PLN',
    isActive: true,
    scope: 'organization',
    sortOrder: 3,
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['individual'],
  },
  ai_lite: {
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
  },
  ai_pro: {
    key: 'ai_pro',
    name: 'StudiQ AI Pro',
    priceMonthly: 3999,
    currency: 'PLN',
    isActive: true,
    scope: 'personal',
    sortOrder: 10,
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['seat_pool'],
  },
};

const PRICES: Record<string, ListedPrice> = {
  price_plus: {
    planKey: 'plus',
    stripePriceId: 'price_plus',
    currency: 'PLN',
    unitAmount: 999,
    interval: 'month',
    active: true,
  },
  price_pro: {
    planKey: 'pro',
    stripePriceId: 'price_pro',
    currency: 'PLN',
    unitAmount: 1999,
    interval: 'month',
    active: true,
  },
  price_hub: {
    planKey: 'hub',
    stripePriceId: 'price_hub',
    currency: 'PLN',
    unitAmount: 9999,
    interval: 'month',
    active: true,
  },
  price_ai_lite: {
    planKey: 'ai_lite',
    stripePriceId: 'price_ai_lite',
    currency: 'PLN',
    unitAmount: 1999,
    interval: 'month',
    active: true,
  },
  price_ai_pro: {
    planKey: 'ai_pro',
    stripePriceId: 'price_ai_pro',
    currency: 'PLN',
    unitAmount: 3999,
    interval: 'month',
    active: true,
  },
};

const USER_METADATA = {
  studiq_owner_type: 'user',
  studiq_user_id: 'u-1',
  studiq_org_id: '',
  studiq_plan_key: 'plus',
  studiq_billing_cycle: 'monthly',
  studiq_livemode: 'false',
};

const ORG_METADATA = {
  studiq_owner_type: 'org',
  studiq_user_id: 'u-admin',
  studiq_org_id: 'org-1',
  studiq_plan_key: 'hub',
  studiq_billing_cycle: 'monthly',
  studiq_livemode: 'false',
};

/** The pool marker the gateway writes on a seat-pool Checkout Session (#1511). */
const POOL_METADATA = {
  ...ORG_METADATA,
  studiq_plan_key: 'ai_lite',
  studiq_seat_pool: 'new',
};

let eventCounter = 0;

function makeEvent(
  type: string,
  object: unknown,
  overrides: Partial<Stripe.Event> = {},
): Stripe.Event {
  eventCounter += 1;
  return asJson<Stripe.Event>({
    id: `evt_${eventCounter}`,
    object: 'event',
    api_version: STRIPE_API_VERSION,
    created: 1_700_000_000,
    livemode: false,
    type,
    data: { object },
    ...overrides,
  });
}

function makeSubscription(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return asJson<Stripe.Subscription>({
    id: 'sub_1',
    object: 'subscription',
    customer: 'cus_1',
    status: 'active',
    metadata: USER_METADATA,
    items: {
      data: [
        {
          current_period_start: 1_700_000_000,
          current_period_end: 1_702_592_000,
          price: { id: 'price_plus' },
        },
      ],
    },
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    livemode: false,
    ...overrides,
  });
}

function makeSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'cs_1',
    object: 'checkout.session',
    customer: 'cus_1',
    subscription: 'sub_1',
    payment_status: 'paid',
    metadata: USER_METADATA,
    client_reference_id: 'u-1',
    ...overrides,
  };
}

function makeInvoice(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'in_1',
    object: 'invoice',
    customer: 'cus_1',
    amount_paid: 999,
    currency: 'pln',
    parent: { subscription_details: { subscription: 'sub_1', metadata: USER_METADATA } },
    status_transitions: { paid_at: 1_700_000_100 },
    hosted_invoice_url: 'https://invoice.stripe.test/in_1',
    invoice_pdf: 'https://invoice.stripe.test/in_1.pdf',
    billing_reason: 'subscription_create',
    ...overrides,
  };
}

function makeMirror(overrides: Partial<SubscriptionMirror> = {}): SubscriptionMirror {
  return {
    id: 'bs_1',
    stripeSubscriptionId: 'sub_1',
    billingCustomerId: 'bc_1',
    userId: 'u-1',
    organizationId: null,
    purchaserUserId: 'u-1',
    checkoutSessionId: 'cs_1',
    planKey: 'plus',
    priceId: 'price_plus',
    status: 'active',
    currentPeriodStart: '2026-01-01T00:00:00.000Z',
    currentPeriodEnd: '2026-02-01T00:00:00.000Z',
    cancelAtPeriodEnd: false,
    cancelAt: null,
    canceledAt: null,
    licencePoolId: null,
    quantity: 1,
    pendingQuantity: null,
    pendingQuantityAt: null,
    pendingPlanKey: null,
    lastEventCreated: 1_600_000_000,
    snapshotGeneration: 0,
    livemode: false,
    ...overrides,
  };
}

function createClient() {
  return asJson<StripeClient>({
    webhooks: { constructEvent: vi.fn() },
    subscriptions: { retrieve: vi.fn(), update: vi.fn() },
    customers: { create: vi.fn() },
    checkout: { sessions: { create: vi.fn(), retrieve: vi.fn() } },
    // A real Stripe Price always carries a metadata map; tests that care about
    // a mapped/unmapped price override this with mockResolvedValueOnce.
    prices: {
      retrieve: vi
        .fn()
        .mockResolvedValue(asJson<Stripe.Price>({ id: 'price_unmapped', metadata: {} })),
    },
    invoices: {
      createPreview: vi.fn(),
      retrieve: vi
        .fn()
        .mockResolvedValue(asJson<Stripe.Invoice>({ hosted_invoice_url: null, invoice_pdf: null })),
    },
    refunds: { create: vi.fn() },
    paymentIntents: { retrieve: vi.fn().mockResolvedValue({ latest_charge: null }) },
    charges: { retrieve: vi.fn() },
    subscriptionSchedules: {
      create: vi.fn(),
      retrieve: vi.fn(),
      update: vi.fn(),
      release: vi.fn(),
    },
    billingPortal: { sessions: { create: vi.fn() } },
  });
}

type FakeRepository = StripeWebhookRepository & {
  invoices: Set<string>;
  payments: PaymentRowInput[];
  /** Applied plan-change sessions, per subscription. */
  applied: Map<string, Set<string>>;
  /** Plan-change claim holder, per subscription. */
  claims: Map<string, string>;
};

function createRepository(): FakeRepository {
  const invoices = new Set<string>();
  const payments: PaymentRowInput[] = [];
  const applied = new Map<string, Set<string>>();
  const claims = new Map<string, string>();

  return {
    claimEvent: vi.fn().mockResolvedValue(success({ outcome: 'claimed', receivedAt: CLAIM_TOKEN })),
    finishEvent: vi.fn().mockResolvedValue(success(undefined)),
    getSubscriptionByStripeId: vi.fn().mockResolvedValue(success(null)),
    findCustomerByStripeId: vi.fn().mockResolvedValue(success(null)),
    ensureCustomer: vi.fn<StripeWebhookRepository['ensureCustomer']>().mockImplementation((input) =>
      Promise.resolve(
        success({
          id: 'bc_1',
          stripeCustomerId: input.stripeCustomerId,
          userId: input.userId,
          organizationId: input.organizationId,
          livemode: input.livemode,
        }),
      ),
    ),
    upsertSubscription: vi.fn().mockResolvedValue(success({ outcome: 'applied', generation: 1 })),
    upsertSeatPool: vi.fn().mockResolvedValue(success({ id: 'pool-1' })),
    ensureSeatPool: vi.fn().mockResolvedValue(success({ id: 'pool-1' })),
    findSeatPoolPlanKey: vi.fn().mockResolvedValue(success(null)),
    revokeSeatPool: vi.fn().mockResolvedValue(success('revoked')),
    attachCheckoutSession: vi.fn().mockResolvedValue(success(undefined)),
    clearPendingPlanIfApplied: vi.fn().mockResolvedValue(success(undefined)),
    clearPendingPlan: vi.fn().mockResolvedValue(success(undefined)),
    findActiveSubscription: vi.fn().mockResolvedValue(success(null)),
    isClaimOwner: vi.fn().mockResolvedValue(success(true)),
    getPlan: vi
      .fn()
      .mockImplementation((planKey: string) => Promise.resolve(success(CATALOG[planKey] ?? null))),
    findPrice: vi
      .fn()
      .mockImplementation((priceId: string) => Promise.resolve(success(PRICES[priceId] ?? null))),
    insertPayment: vi.fn().mockImplementation((row: PaymentRowInput) => {
      const key = row.stripeInvoiceId ?? row.stripeCheckoutSessionId ?? '';
      if (invoices.has(key)) {
        return Promise.resolve(success({ outcome: 'duplicate', existing: null }));
      }
      invoices.add(key);
      payments.push(row);
      return Promise.resolve(success({ outcome: 'inserted', existing: null }));
    }),
    markPaymentRefunded: vi.fn().mockResolvedValue(success(undefined)),
    markPlanChangeApplied: vi
      .fn()
      .mockImplementation((subscriptionId: string, sessionId: string) => {
        if (claims.get(subscriptionId) !== sessionId) return Promise.resolve(success(false));
        const sessions = applied.get(subscriptionId) ?? new Set<string>();
        sessions.add(sessionId);
        applied.set(subscriptionId, sessions);
        return Promise.resolve(success(true));
      }),
    findAppliedCheckoutSessions: vi
      .fn()
      .mockImplementation((subscriptionId: string) =>
        Promise.resolve(success([...(applied.get(subscriptionId) ?? [])])),
      ),
    claimPlanChange: vi
      .fn()
      .mockImplementation((subscriptionId: string, checkoutSessionId: string) => {
        claims.set(subscriptionId, checkoutSessionId);
        return Promise.resolve(success(true));
      }),
    releasePlanChangeClaim: vi
      .fn()
      .mockImplementation((subscriptionId: string, checkoutSessionId: string) => {
        if (claims.get(subscriptionId) === checkoutSessionId) claims.delete(subscriptionId);
        return Promise.resolve(success(undefined));
      }),
    findOldestOrgAdmin: vi.fn().mockResolvedValue(success(null)),
    invoices,
    payments,
    applied,
    claims,
  };
}

interface Harness {
  service: StripeWebhookService;
  client: StripeClient;
  repository: FakeRepository;
  entitlements: {
    applyPlanFenced: ReturnType<typeof vi.fn>;
    downgradeToFreeFenced: ReturnType<typeof vi.fn>;
  };
  quantities: {
    applyQuantity: ReturnType<typeof vi.fn>;
    clearPendingQuantityIfApplied: ReturnType<typeof vi.fn>;
    setPendingQuantity: ReturnType<typeof vi.fn>;
    applySeatPoolTier: ReturnType<typeof vi.fn>;
    setPendingPlanKey: ReturnType<typeof vi.fn>;
    clearPendingPlanKeyIfApplied: ReturnType<typeof vi.fn>;
  };
}

function createHarness(options: { livemode?: boolean } = {}): Harness {
  const client = createClient();
  const repository = createRepository();
  const entitlements = {
    applyPlanFenced: vi.fn().mockResolvedValue(success('applied')),
    downgradeToFreeFenced: vi.fn().mockResolvedValue(success('applied')),
  };
  const quantities = {
    applyQuantity: vi.fn().mockResolvedValue(success('applied')),
    clearPendingQuantityIfApplied: vi.fn().mockResolvedValue(success(undefined)),
    setPendingQuantity: vi.fn().mockResolvedValue(success(undefined)),
    applySeatPoolTier: vi.fn().mockResolvedValue(success('applied')),
    setPendingPlanKey: vi.fn().mockResolvedValue(success(undefined)),
    clearPendingPlanKeyIfApplied: vi.fn().mockResolvedValue(success(undefined)),
  };

  const service = new StripeWebhookService({
    client,
    webhookSecret: WEBHOOK_SECRET,
    livemode: options.livemode ?? false,
    repository,
    entitlements,
    quantities,
    now: () => NOW,
  });

  return { service, client, repository, entitlements, quantities };
}

function sign(harness: Harness, event: Stripe.Event) {
  vi.mocked(harness.client.webhooks.constructEvent).mockReturnValue(event);
  return harness.service.handle('{"raw":"body"}', 't=1,v1=signature');
}

/** The pool subscription: one line item, quantity = paid seats. */
function poolSubscription(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return makeSubscription({
    metadata: POOL_METADATA,
    items: {
      data: [
        {
          id: 'si_pool',
          current_period_start: 1_700_000_000,
          current_period_end: 1_702_592_000,
          price: { id: 'price_ai_lite' },
          quantity: 3,
        },
      ],
    },
    ...overrides,
  });
}

/** The pool item after a paid tier session moved it to the target price. */
function tierTargetSubscription(): Stripe.Subscription {
  return poolSubscription({
    items: {
      data: [
        {
          id: 'si_pool',
          current_period_start: 1_700_000_000,
          current_period_end: 1_702_592_000,
          price: { id: 'price_ai_pro' },
          quantity: 3,
        },
      ],
    },
  });
}

/** The one-off session that pays an increase, as the gateway creates it. */
const QUANTITY_METADATA = {
  ...POOL_METADATA,
  studiq_seat_pool_quantity: 'increase',
  studiq_seat_pool_id: 'pool-1',
  studiq_seat_pool_subscription_id: 'sub_1',
  studiq_seat_pool_target_quantity: '5',
  studiq_seat_pool_generation: '4',
};

function quantitySession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return makeSession({
    metadata: QUANTITY_METADATA,
    // A payment-mode session has no subscription; the subscription id is in
    // the metadata the gateway wrote.
    subscription: null,
    client_reference_id: 'org-1',
    payment_intent: 'pi_1',
    // The paid delta and the one-off invoice `invoice_creation` makes.
    amount_total: 1998,
    currency: 'pln',
    invoice: 'in_delta_1',
    ...overrides,
  });
}

/** The pooled mirror a paid increase writes against. */
function quantityMirror(overrides: Partial<SubscriptionMirror> = {}): SubscriptionMirror {
  return makeMirror({
    organizationId: 'org-1',
    userId: null,
    planKey: 'ai_lite',
    priceId: 'price_ai_lite',
    licencePoolId: 'pool-1',
    quantity: 3,
    snapshotGeneration: 4,
    ...overrides,
  });
}

/** The reads a paid increase needs before it may write anything. */
function arrangeIncrease(harness: Harness) {
  vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
    success(quantityMirror()),
  );
  vi.mocked(harness.repository.findCustomerByStripeId).mockResolvedValueOnce(
    success({
      id: 'bc_1',
      stripeCustomerId: 'cus_1',
      userId: null,
      organizationId: 'org-1',
      livemode: false,
    }),
  );
  vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());
  vi.mocked(harness.client.subscriptions.update).mockResolvedValueOnce(poolSubscription());
}

/** The one-off session that pays a plan upgrade, as the gateway creates it. */
const PLAN_CHANGE_METADATA = {
  ...USER_METADATA,
  studiq_plan_key: 'pro',
  studiq_plan_change: 'upgrade',
  studiq_plan_from_key: 'plus',
  studiq_plan_subscription_id: 'sub_1',
  studiq_plan_from_price_id: 'price_plus',
  studiq_plan_target_price_id: 'price_pro',
  // The same instant as `planSubscription`'s `current_period_end`: the gateway
  // writes this from the live item at session creation.
  studiq_plan_period_end: '2023-12-14T22:13:20.000Z',
};

function planChangeSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return makeSession({
    metadata: PLAN_CHANGE_METADATA,
    // A payment-mode session has no subscription; the subscription id is in
    // the metadata the gateway wrote.
    subscription: null,
    payment_intent: 'pi_plan_1',
    amount_total: 1000,
    currency: 'pln',
    invoice: 'in_plan_delta',
    ...overrides,
  });
}

function planSubscription(
  priceId: string,
  overrides: Record<string, unknown> = {},
): Stripe.Subscription {
  return makeSubscription({
    items: {
      data: [
        {
          id: 'si_1',
          current_period_start: 1_700_000_000,
          current_period_end: 1_702_592_000,
          price: { id: priceId },
        },
      ],
    },
    ...overrides,
  });
}

/**
 * The reads a paid plan upgrade needs: the mirror, the customer, the live
 * subscription before the update and the fresh one after it.
 */
function arrangePlanChange(harness: Harness, options: { livePriceId?: string } = {}): void {
  vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(success(makeMirror()));
  vi.mocked(harness.repository.findCustomerByStripeId).mockResolvedValue(
    success({
      id: 'bc_1',
      stripeCustomerId: 'cus_1',
      userId: 'u-1',
      organizationId: null,
      livemode: false,
    }),
  );
  vi.mocked(harness.client.subscriptions.retrieve)
    .mockResolvedValueOnce(planSubscription(options.livePriceId ?? 'price_plus'))
    .mockResolvedValue(planSubscription('price_pro'));
  vi.mocked(harness.client.subscriptions.update).mockResolvedValue(planSubscription('price_pro'));
}

describe('StripeWebhookService', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  let consoleWarn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    eventCounter = 0;
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('verification and idempotency', () => {
    it('rejects a missing signature without touching the database', async () => {
      const harness = createHarness();

      await expect(harness.service.handle('{}', null)).resolves.toEqual({
        success: false,
        error: 'BAD_REQUEST',
      });
      expect(harness.client.webhooks.constructEvent).not.toHaveBeenCalled();
      expect(harness.repository.claimEvent).not.toHaveBeenCalled();
    });

    it('rejects an invalid signature with 400 and no writes', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.webhooks.constructEvent).mockImplementation(() => {
        throw new Error('No signatures found matching the expected signature for payload');
      });

      await expect(harness.service.handle('{}', 't=1,v1=bad')).resolves.toEqual({
        success: false,
        error: 'BAD_REQUEST',
      });
      expect(harness.repository.claimEvent).not.toHaveBeenCalled();
      expect(harness.repository.finishEvent).not.toHaveBeenCalled();
    });

    it('rejects an event from the other livemode', async () => {
      const harness = createHarness({ livemode: false });
      const event = makeEvent('invoice.paid', makeInvoice(), { livemode: true });
      vi.mocked(harness.client.webhooks.constructEvent).mockReturnValue(event);

      await expect(harness.service.handle('{}', 'sig')).resolves.toEqual({
        success: false,
        error: 'BAD_REQUEST',
      });
      expect(harness.repository.claimEvent).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('billing.webhook_livemode_mismatch'),
      );
    });

    it('returns duplicate without re-running the handler', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.claimEvent).mockResolvedValueOnce(
        success({ outcome: 'duplicate', receivedAt: null }),
      );
      const event = makeEvent('customer.subscription.updated', makeSubscription());

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, duplicate: true } });
      expect(harness.client.subscriptions.retrieve).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
    });

    it('returns a retryable 503 while another delivery holds the processing lease', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.claimEvent).mockResolvedValueOnce(
        success({ outcome: 'busy', receivedAt: null }),
      );
      const event = makeEvent('customer.subscription.updated', makeSubscription());

      const result = await sign(harness, event);

      expect(result).toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
      expect(harness.client.subscriptions.retrieve).not.toHaveBeenCalled();
      expect(harness.repository.finishEvent).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('marks a failed handler failed and returns a retryable error', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce({
        success: false,
        error: 'INTERNAL_SERVER',
      });
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_500,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(
        event.id,
        CLAIM_TOKEN,
        'failed',
        expect.any(String),
      );
    });

    it('records an API-version mismatch but still processes the event', async () => {
      const harness = createHarness();
      const event = makeEvent(
        'checkout.session.expired',
        { id: 'cs_1' },
        {
          api_version: '2020-01-01.old',
        },
      );

      await sign(harness, event);

      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('billing.webhook_api_version_mismatch'),
      );
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(event.id, CLAIM_TOKEN, 'ignored');
    });
  });

  describe('checkout.session.completed', () => {
    it('activates a personal plan exactly once and writes no payments row', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('checkout.session.completed', makeSession());

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true } });
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledTimes(1);
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      expect(harness.repository.insertPayment).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({
          stripeSubscriptionId: 'sub_1',
          checkoutSessionId: 'cs_1',
          userId: 'u-1',
          organizationId: null,
          planKey: 'plus',
        }),
      );
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(
        event.id,
        CLAIM_TOKEN,
        'processed',
      );
    });

    it('applies an organization purchase through the org owner only', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          metadata: ORG_METADATA,
          items: {
            data: [{ current_period_start: 1, current_period_end: 2, price: { id: 'price_hub' } }],
          },
        }),
      );
      const event = makeEvent(
        'checkout.session.completed',
        makeSession({ metadata: ORG_METADATA, client_reference_id: 'org-1' }),
      );

      await sign(harness, event);

      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledTimes(1);
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'org', orgId: 'org-1' },
        'hub',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: null,
          organizationId: 'org-1',
          purchaserUserId: 'u-admin',
          planKey: 'hub',
        }),
      );
    });

    it('does not activate a session that is not paid yet', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'incomplete' }),
      );
      const event = makeEvent(
        'checkout.session.completed',
        makeSession({ payment_status: 'unpaid' }),
      );

      await sign(harness, event);

      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).toHaveBeenCalled();
    });

    it('ignores a session whose owner metadata is missing', async () => {
      const harness = createHarness();
      const event = makeEvent('checkout.session.completed', makeSession({ metadata: {} }));

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('billing.owner_unresolved'),
      );
    });
  });

  describe('customer.subscription.*', () => {
    it('applies an upgrade from the current subscription snapshot', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          metadata: { ...USER_METADATA, studiq_plan_key: 'pro' },
          items: {
            data: [{ current_period_start: 1, current_period_end: 2, price: { id: 'price_pro' } }],
          },
        }),
      );
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_600,
      });

      await sign(harness, event);

      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'pro',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ planKey: 'pro', priceId: 'price_pro' }),
      );
      // No schedule/pending update remains, so any marker is stale and cleared.
      expect(harness.repository.clearPendingPlan).toHaveBeenCalledWith('sub_1');
      expect(harness.repository.clearPendingPlanIfApplied).not.toHaveBeenCalled();
    });

    it('clears only the scheduled target when a phase applies', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          schedule: 'sched_1',
          metadata: { ...USER_METADATA, studiq_plan_key: 'pro' },
          items: {
            data: [{ current_period_start: 1, current_period_end: 2, price: { id: 'price_pro' } }],
          },
        }),
      );
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_600,
      });

      await sign(harness, event);

      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'pro',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      expect(harness.repository.clearPendingPlanIfApplied).toHaveBeenCalledWith('sub_1', 'pro');
      expect(harness.repository.clearPendingPlan).not.toHaveBeenCalled();
    });

    it('keeps the marker when a paid checkout is still incomplete', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'incomplete' }),
      );
      const event = makeEvent(
        'checkout.session.completed',
        makeSession({ payment_status: 'paid' }),
      );

      await sign(harness, event);

      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.repository.clearPendingPlanIfApplied).not.toHaveBeenCalled();
      expect(harness.repository.clearPendingPlan).not.toHaveBeenCalled();
    });

    it('does not fail a successful event when the marker clear fails', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          metadata: { ...USER_METADATA, studiq_plan_key: 'pro' },
          items: {
            data: [{ current_period_start: 1, current_period_end: 2, price: { id: 'price_pro' } }],
          },
        }),
      );
      vi.mocked(harness.repository.clearPendingPlan).mockResolvedValueOnce(
        failure('INTERNAL_SERVER'),
      );
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_600,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true } });
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('billing.pending_plan_clear_failed'),
      );
    });

    it('downgrades to free when the subscription becomes unpaid', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'unpaid' }),
      );
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_600,
      });

      await sign(harness, event);

      expect(harness.entitlements.downgradeToFreeFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('downgrades on customer.subscription.deleted', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ status: 'canceled' })),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'canceled', canceled_at: 1_700_000_600 }),
      );
      const event = makeEvent('customer.subscription.deleted', makeSubscription(), {
        created: 1_700_000_700,
      });

      await sign(harness, event);

      expect(harness.entitlements.downgradeToFreeFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      // A deleted subscription has no meaningful pending marker left.
      expect(harness.repository.clearPendingPlan).toHaveBeenCalledWith('sub_1');
    });

    it('downgrades on deletion even after the catalog plan was deactivated', async () => {
      const harness = createHarness();
      const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ status: 'canceled' })),
      );
      vi.mocked(harness.repository.getPlan).mockResolvedValue(
        success({ ...requiredValue(CATALOG.plus, 'plus plan'), isActive: false }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'canceled', canceled_at: 1_700_000_600 }),
      );
      const event = makeEvent('customer.subscription.deleted', makeSubscription(), {
        created: 1_700_000_700,
      });

      await expect(sign(harness, event)).resolves.toEqual({
        success: true,
        data: { received: true },
      });

      // Cancellation cleanup is not blocked by sellability: the mirror becomes
      // canceled and the retirement is reported to operators.
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ planKey: 'plus', status: 'canceled' }),
      );
      expect(harness.entitlements.downgradeToFreeFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      expect(consoleLog).toHaveBeenCalledWith(
        expect.stringContaining('billing.plan_retired_cancellation'),
      );
    });

    it('does not re-apply a deactivated plan outside cancellation', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.repository.getPlan).mockResolvedValue(
        success({ ...requiredValue(CATALOG.plus, 'plus plan'), isActive: false }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_700,
      });

      await expect(sign(harness, event)).resolves.toEqual({
        success: true,
        data: { received: true, ignored: true },
      });

      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('skips entitlement when a newer event already owns the subscription', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'stale', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_600,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      // The checkout session id is still recorded on the winner's row.
      expect(harness.repository.attachCheckoutSession).toHaveBeenCalledWith('sub_1', 'cs_1');
      // A stale snapshot must not clear the newer handler's pending marker.
      expect(harness.repository.clearPendingPlanIfApplied).not.toHaveBeenCalled();
      expect(harness.repository.clearPendingPlan).not.toHaveBeenCalled();
    });

    it('skips entitlement when a newer snapshot lands before the write', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(makeMirror()))
        .mockResolvedValueOnce(success(makeMirror({ lastEventCreated: 1_700_000_900 })));
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_600,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.upsertSubscription).toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('treats a database fence loss as stale without clearing the marker', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      // The mirror advanced between the final read and the fenced write, so the
      // database refused the entitlement mutation.
      vi.mocked(harness.entitlements.applyPlanFenced).mockResolvedValueOnce(success('stale'));
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_700,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        { stripeSubscriptionId: 'sub_1', eventCreated: 1_700_000_700, snapshotGeneration: 1 },
      );
      expect(harness.repository.clearPendingPlan).not.toHaveBeenCalled();
      expect(harness.repository.clearPendingPlanIfApplied).not.toHaveBeenCalled();
    });

    it('passes the pre-retrieval mirror generation into the write and the fence', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ snapshotGeneration: 4 })),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_700,
      });

      await sign(harness, event);

      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ expectedGeneration: 4 }),
      );
    });

    it('retries a lost mirror CAS once on the fresh generation', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(makeMirror()))
        .mockResolvedValueOnce(success(makeMirror({ snapshotGeneration: 1 })))
        .mockResolvedValue(success(makeMirror({ snapshotGeneration: 1 })));
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_700,
      });

      const result = await sign(harness, event);

      // The winner moved the generation without a newer event, so this snapshot
      // is still the newest. Apply it on the fresh generation instead of a 500.
      expect(result).toEqual({ success: true, data: { received: true } });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(2);
      expect(vi.mocked(harness.repository.upsertSubscription).mock.calls[1]?.[0]).toMatchObject({
        expectedGeneration: 1,
      });
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledTimes(1);
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(
        event.id,
        CLAIM_TOKEN,
        'processed',
      );
    });

    it('retries a lost mirror CAS on a plan checkout completion', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(null))
        .mockResolvedValue(success(makeMirror({ snapshotGeneration: 1 })));
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('checkout.session.completed', makeSession());

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true } });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(2);
      expect(vi.mocked(harness.repository.upsertSubscription).mock.calls[1]?.[0]).toMatchObject({
        expectedGeneration: 1,
      });
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledTimes(1);
    });

    it('finishes a paid one-off change after a lost mirror CAS retry', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'conflict', generation: null }),
      );
      const event = makeEvent('checkout.session.completed', planChangeSession());

      const result = await sign(harness, event);

      // The retry writes the local change, so the applied marker still lands.
      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(2);
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
    });

    it('marks the snapshot stale when a strictly newer event owns the mirror', async () => {
      const harness = createHarness();
      const event = makeEvent('checkout.session.completed', makeSession(), {
        created: 1_700_000_700,
      });
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(makeMirror()))
        .mockResolvedValue(
          success(makeMirror({ snapshotGeneration: 1, lastEventCreated: event.created + 1 })),
        );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());

      const result = await sign(harness, event);

      // A strictly newer snapshot owns the mirror; this one must not be applied.
      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(1);
      expect(harness.repository.attachCheckoutSession).toHaveBeenCalledWith('sub_1', 'cs_1');
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('retries a same-second winner instead of calling the snapshot stale', async () => {
      const harness = createHarness();
      const event = makeEvent('checkout.session.completed', makeSession(), {
        created: 1_700_000_700,
      });
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(null))
        .mockResolvedValue(
          success(makeMirror({ snapshotGeneration: 1, lastEventCreated: event.created })),
        );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());

      const result = await sign(harness, event);

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(2);
    });

    it('does not retry a snapshot the provider has moved past', async () => {
      const harness = createHarness();
      const event = makeEvent('customer.subscription.created', makeSubscription(), {
        created: 1_700_000_700,
      });
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ snapshotGeneration: 1, lastEventCreated: event.created })),
      );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(makeSubscription())
        .mockResolvedValue(makeSubscription({ status: 'canceled', canceled_at: event.created }));

      const result = await sign(harness, event);

      // The re-read shows a cancellation after this delivery fetched its
      // snapshot. Writing the older active snapshot would re-grant the plan.
      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(1);
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
    });

    it('returns a retryable 500 when the mirror disappears before the retry', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(success(null));
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('checkout.session.completed', makeSession(), {
        created: 1_700_000_700,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(
        event.id,
        CLAIM_TOKEN,
        'failed',
        'subscription mirror missing',
      );
    });

    it('retries a lost mirror CAS twice on the fresh generation', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(makeMirror({ snapshotGeneration: 0 })))
        .mockResolvedValueOnce(success(makeMirror({ snapshotGeneration: 1 })))
        .mockResolvedValue(success(makeMirror({ snapshotGeneration: 2 })));
      vi.mocked(harness.repository.upsertSubscription)
        .mockResolvedValueOnce(success({ outcome: 'conflict', generation: null }))
        .mockResolvedValueOnce(success({ outcome: 'conflict', generation: null }))
        .mockResolvedValueOnce(success({ outcome: 'applied', generation: 3 }));
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_700,
      });

      const result = await sign(harness, event);

      // A three-way delivery race moves the generation twice in one second.
      expect(result).toEqual({ success: true, data: { received: true } });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(3);
      expect(
        vi
          .mocked(harness.repository.upsertSubscription)
          .mock.calls.map((call) => call[0].expectedGeneration),
      ).toEqual([0, 1, 2]);
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledTimes(1);
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(
        event.id,
        CLAIM_TOKEN,
        'processed',
      );
    });

    it('settles stale when the mirror already matches the snapshot after the last conflict', async () => {
      const harness = createHarness();
      const subscription = makeSubscription();
      const event = makeEvent('checkout.session.completed', makeSession(), {
        created: 1_700_000_700,
      });
      const matchingMirror = (snapshotGeneration: number) =>
        makeMirror({
          snapshotGeneration,
          lastEventCreated: event.created,
          currentPeriodStart: new Date(1_700_000_000 * 1000).toISOString(),
          currentPeriodEnd: new Date(1_702_592_000 * 1000).toISOString(),
        });
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(null))
        .mockResolvedValueOnce(success(matchingMirror(1)))
        .mockResolvedValue(success(matchingMirror(2)));
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValue(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(subscription);

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(3);
      expect(harness.repository.attachCheckoutSession).toHaveBeenCalledWith('sub_1', 'cs_1');
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(event.id, CLAIM_TOKEN, 'ignored');
    });

    it('returns a retryable 500 when every mirror CAS attempt loses', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValue(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_700,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(3);
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('billing.webhook_mirror_cas_exhausted'),
      );
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(
        event.id,
        CLAIM_TOKEN,
        'failed',
        expect.any(String),
      );
    });

    it('does not settle a matching mirror whose recorded event is older than the delivery', async () => {
      const harness = createHarness();
      const event = makeEvent('checkout.session.completed', makeSession(), {
        created: 1_700_000_700,
      });
      const olderMatchingMirror = makeMirror({
        snapshotGeneration: 2,
        lastEventCreated: event.created - 1,
        currentPeriodStart: new Date(1_700_000_000 * 1000).toISOString(),
        currentPeriodEnd: new Date(1_702_592_000 * 1000).toISOString(),
      });
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(olderMatchingMirror),
      );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValue(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());

      const result = await sign(harness, event);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledTimes(3);
      expect(harness.repository.attachCheckoutSession).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('does not write when the claim lease was lost to a retry', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.isClaimOwner).mockResolvedValueOnce(success(false));
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_600,
      });

      const result = await sign(harness, event);

      // A reclaimed event may already have applied a newer snapshot; this
      // attempt must not overwrite it even though the handler ran.
      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('billing.webhook_claim_lost'),
      );
    });

    it('does not downgrade when another subscription is still active', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ status: 'canceled' })),
      );
      vi.mocked(harness.repository.findActiveSubscription).mockResolvedValueOnce(
        success({ stripeSubscriptionId: 'sub_main', planKey: 'plus' }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'canceled', canceled_at: 1_700_000_600 }),
      );
      const event = makeEvent('customer.subscription.deleted', makeSubscription(), {
        created: 1_700_000_700,
      });

      const result = await sign(harness, event);

      // The cancelled subscription was the refused duplicate: the owner still
      // pays through `sub_main`, so the plan must stay.
      expect(result).toEqual({ success: true, data: { received: true } });
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).toHaveBeenCalled();
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('billing.downgrade_skipped_active_subscription'),
      );
    });

    it('never regresses the plan for an older event', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ lastEventCreated: 1_700_000_900 })),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'unpaid' }),
      );
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_100,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
    });

    it('ignores a second active subscription for the same owner', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.findActiveSubscription).mockResolvedValueOnce(
        success({ stripeSubscriptionId: 'sub_other', planKey: 'plus' }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('customer.subscription.created', makeSubscription(), {
        created: 1_700_000_600,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('billing.duplicate_subscription'),
      );
    });
  });

  describe('plan resolution', () => {
    it('prefers the live Price metadata over stale subscription metadata', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.findPrice).mockResolvedValueOnce(success(null));
      const stale = { ...USER_METADATA, studiq_plan_key: 'pro' };
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          metadata: stale,
          items: {
            data: [
              { current_period_start: 1, current_period_end: 2, price: { id: 'price_rotated' } },
            ],
          },
        }),
      );
      vi.mocked(harness.client.prices.retrieve).mockResolvedValueOnce(
        asJson<Stripe.Price>({
          id: 'price_rotated',
          object: 'price',
          metadata: { studiq_plan_key: 'plus' },
        }),
      );
      const event = makeEvent('customer.subscription.created', makeSubscription(), {
        created: 1_700_000_600,
      });

      await sign(harness, event);

      // The in-app upgrade changed the live Price but not the subscription's
      // Checkout metadata; the rotated Price is authoritative.
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
    });

    it('retries on a transient Price read failure instead of using stale metadata', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.findPrice).mockResolvedValueOnce(success(null));
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      vi.mocked(harness.client.prices.retrieve).mockRejectedValueOnce({
        type: 'StripeRateLimitError',
      });
      const event = makeEvent('customer.subscription.created', makeSubscription(), {
        created: 1_700_000_600,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('falls back to metadata when the Price was deleted', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.findPrice).mockResolvedValueOnce(success(null));
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      vi.mocked(harness.client.prices.retrieve).mockRejectedValueOnce({
        type: 'StripeInvalidRequestError',
        code: 'resource_missing',
      });
      const event = makeEvent('customer.subscription.created', makeSubscription(), {
        created: 1_700_000_600,
      });

      await sign(harness, event);

      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
    });

    it('falls back to metadata when the price is not mapped, and logs it', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.findPrice).mockResolvedValueOnce(success(null));
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          items: {
            data: [
              { current_period_start: 1, current_period_end: 2, price: { id: 'price_unknown' } },
            ],
          },
        }),
      );
      const event = makeEvent('customer.subscription.created', makeSubscription(), {
        created: 1_700_000_600,
      });

      await sign(harness, event);

      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('billing.price_unmapped'));
    });

    it('ignores an unmapped price with no usable metadata', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.findPrice).mockResolvedValueOnce(success(null));
      vi.mocked(harness.repository.findCustomerByStripeId).mockResolvedValueOnce(
        success({
          id: 'bc_1',
          stripeCustomerId: 'cus_1',
          userId: 'u-1',
          organizationId: null,
          livemode: false,
        }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          metadata: {},
          items: {
            data: [
              { current_period_start: 1, current_period_end: 2, price: { id: 'price_unknown' } },
            ],
          },
        }),
      );
      const event = makeEvent('customer.subscription.created', makeSubscription({ metadata: {} }), {
        created: 1_700_000_600,
      });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });
  });

  describe('invoices', () => {
    it('writes exactly one payments row when invoice.paid is replayed', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());

      const first = makeEvent('invoice.paid', makeInvoice(), { created: 1_700_000_700 });
      const second = makeEvent('invoice.paid', makeInvoice(), { created: 1_700_000_701 });

      await sign(harness, first);
      await sign(harness, second);

      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.invoices.size).toBe(1);
      expect(harness.repository.payments[0]).toEqual({
        userId: 'u-1',
        organizationId: null,
        planKey: 'plus',
        planName: 'StudiQ Plus',
        amount: 999,
        currency: 'PLN',
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        stripeInvoiceId: 'in_1',
        stripeCheckoutSessionId: 'cs_1',
        hostedInvoiceUrl: 'https://invoice.stripe.test/in_1',
        invoicePdfUrl: 'https://invoice.stripe.test/in_1.pdf',
        paidAt: '2023-11-14T22:15:00.000Z',
      });
    });

    it('does not reuse the checkout session id on a renewal invoice', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent(
        'invoice.paid',
        makeInvoice({ id: 'in_renewal', billing_reason: 'subscription_cycle' }),
        { created: 1_700_000_800 },
      );

      await sign(harness, event);

      // `payments.stripe_checkout_session_id` is UNIQUE; a renewal must not
      // carry the id of the session that created the subscription.
      expect(harness.repository.payments[0]).toMatchObject({
        stripeInvoiceId: 'in_renewal',
        stripeCheckoutSessionId: null,
      });
    });

    it('still records the payment when the mirror write is stale', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'stale', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('invoice.paid', makeInvoice({ id: 'in_stale' }), {
        created: 1_700_000_800,
      });

      await sign(harness, event);

      // The newer subscription event owns the mirror/entitlement, but the money
      // was still collected, so the history row must exist.
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.payments[0]?.stripeInvoiceId).toBe('in_stale');
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('records the payment when a concurrent writer owns the mirror', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValue(
        success({ outcome: 'conflict', generation: null }),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const first = makeEvent('invoice.paid', makeInvoice({ id: 'in_conflict' }), {
        created: 1_700_000_800,
      });
      const replay = makeEvent('invoice.paid', makeInvoice({ id: 'in_conflict' }), {
        created: 1_700_000_801,
      });

      const result = await sign(harness, first);
      const replayResult = await sign(harness, replay);

      // The subscription event owns the mirror, but the money is collected, so
      // the delivery succeeds and the history row exists exactly once.
      expect(result).toEqual({ success: true, data: { received: true } });
      expect(replayResult).toEqual({ success: true, data: { received: true } });
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(
        first.id,
        CLAIM_TOKEN,
        'processed',
      );
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.payments[0]?.stripeInvoiceId).toBe('in_conflict');
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('retries the delivery when the mirror write fails for another reason', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        failure('INTERNAL_SERVER'),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(makeSubscription());
      const event = makeEvent('invoice.paid', makeInvoice({ id: 'in_mirror_failed' }), {
        created: 1_700_000_802,
      });

      const result = await sign(harness, event);

      // Only the generation conflict is the invoice's to absorb; a dead
      // repository still fails the delivery so Stripe retries it.
      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.repository.payments).toHaveLength(0);
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('attributes an organization invoice to the recorded purchaser', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(
          makeMirror({
            userId: null,
            organizationId: 'org-1',
            purchaserUserId: 'u-buyer',
            planKey: 'hub',
            priceId: 'price_hub',
          }),
        ),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          id: 'sub_1',
          metadata: ORG_METADATA,
          items: {
            data: [{ current_period_start: 1, current_period_end: 2, price: { id: 'price_hub' } }],
          },
        }),
      );
      const invoice = makeInvoice({
        id: 'in_org',
        amount_paid: 9999,
        parent: { subscription_details: { subscription: 'sub_1', metadata: ORG_METADATA } },
      });
      const event = makeEvent('invoice.paid', invoice, { created: 1_700_000_700 });

      await sign(harness, event);

      expect(harness.repository.payments[0]).toMatchObject({
        userId: 'u-buyer',
        organizationId: 'org-1',
        planKey: 'hub',
        amount: 9999,
      });
    });

    it('falls back to the oldest current org admin when the purchaser is gone', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(
          makeMirror({
            userId: null,
            organizationId: 'org-1',
            purchaserUserId: null,
            planKey: 'hub',
            priceId: 'price_hub',
          }),
        ),
      );
      vi.mocked(harness.repository.findOldestOrgAdmin).mockResolvedValueOnce(
        success('u-admin-current'),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({
          metadata: ORG_METADATA,
          items: {
            data: [{ current_period_start: 1, current_period_end: 2, price: { id: 'price_hub' } }],
          },
        }),
      );
      const event = makeEvent('invoice.paid', makeInvoice({ id: 'in_org_2' }), {
        created: 1_700_000_700,
      });

      await sign(harness, event);

      expect(harness.repository.payments[0]).toMatchObject({ userId: 'u-admin-current' });
    });

    it('syncs the current subscription and keeps paid access on invoice.payment_failed', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror()),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'past_due' }),
      );
      const event = makeEvent(
        'invoice.payment_failed',
        makeInvoice({ billing_reason: 'subscription_cycle' }),
        { created: 1_700_000_700 },
      );

      await sign(harness, event);

      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'past_due', expectedGeneration: 0 }),
      );
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({
          stripeSubscriptionId: 'sub_1',
          eventCreated: 1_700_000_700,
        }),
      );
      expect(harness.repository.insertPayment).not.toHaveBeenCalled();
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
    });

    it('keeps the previous plan on a first-invoice payment problem', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ status: 'incomplete' })),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        makeSubscription({ status: 'incomplete' }),
      );
      const event = makeEvent(
        'invoice.payment_action_required',
        makeInvoice({ billing_reason: 'subscription_create' }),
        { created: 1_700_000_700 },
      );

      await sign(harness, event);

      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'incomplete' }),
      );
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
    });
  });

  describe('seat increase completion (#1511 PR4)', () => {
    it('moves the item with no proration, then writes the pool on the session generation', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', quantitySession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      // The delta was paid by the Checkout Session; a proration here would
      // charge it a second time.
      expect(harness.client.subscriptions.update).toHaveBeenCalledWith(
        'sub_1',
        { items: [{ id: 'si_pool', quantity: 5 }], proration_behavior: 'none' },
        { idempotencyKey: 'seat-quantity-apply:cs_1' },
      );
      expect(harness.quantities.applyQuantity).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        expectedGeneration: 4,
        quantity: 5,
      });
      expect(
        firstRecorded(vi.mocked(harness.client.subscriptions.update).mock.invocationCallOrder),
      ).toBeLessThan(
        firstRecorded(vi.mocked(harness.quantities.applyQuantity).mock.invocationCallOrder),
      );
      expect(harness.quantities.clearPendingQuantityIfApplied).toHaveBeenCalledWith('sub_1', 5);
      // The delta is a real charge with no subscription invoice, so the
      // completion writes its own history row.
      expect(harness.repository.insertPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-1',
          planKey: 'ai_lite',
          amount: 1998,
          currency: 'PLN',
          stripeInvoiceId: 'in_delta_1',
          stripeCheckoutSessionId: 'cs_1',
          stripeSubscriptionId: 'sub_1',
        }),
      );
      // The organization plan never moves for a pool.
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('releases the pending schedule only after the payment, before the update', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        poolSubscription({ schedule: 'sub_sched_old' }),
      );

      await sign(harness, makeEvent('checkout.session.completed', quantitySession()));

      expect(harness.client.subscriptionSchedules.release).toHaveBeenCalledWith('sub_sched_old');
      // The detached schedule was the only meaning of the marker; the increase
      // must not leave a "drops to N" notice on the page.
      expect(harness.quantities.setPendingQuantity).toHaveBeenCalledWith('sub_1', null, null);
      expect(
        firstRecorded(
          vi.mocked(harness.client.subscriptionSchedules.release).mock.invocationCallOrder,
        ),
      ).toBeLessThan(
        firstRecorded(vi.mocked(harness.client.subscriptions.update).mock.invocationCallOrder),
      );
    });

    it('retries a lost completion fence once with the fresh generation', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      harness.quantities.applyQuantity
        .mockResolvedValueOnce(success('stale'))
        .mockResolvedValueOnce(success('applied'));
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(quantityMirror({ snapshotGeneration: 9, quantity: 4 })),
      );

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', quantitySession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.quantities.applyQuantity).toHaveBeenNthCalledWith(2, {
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        expectedGeneration: 9,
        quantity: 5,
      });
      expect(harness.repository.payments).toHaveLength(1);
    });

    it('keeps a larger concurrent increase instead of writing the target down', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      harness.quantities.applyQuantity.mockResolvedValueOnce(success('stale'));
      // Another increase landed first: the mirror already bills more seats than
      // this session paid for.
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(quantityMirror({ snapshotGeneration: 9, quantity: 8 })),
      );

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', quantitySession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      // The lead is not retried at all: applying 5 would take seats the other
      // increase already paid for.
      expect(harness.quantities.applyQuantity).toHaveBeenCalledTimes(1);
    });

    it('does not warn when the doubled delivery already wrote the target', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      harness.quantities.applyQuantity.mockResolvedValueOnce(success('stale'));
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(quantityMirror({ snapshotGeneration: 9, quantity: 5 })),
      );

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', quantitySession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.quantities.applyQuantity).toHaveBeenCalledTimes(1);
      expect(consoleWarn).not.toHaveBeenCalledWith(
        expect.stringContaining('billing.pool_quantity_fence_lost'),
      );
    });

    it('reports a permanently stale completion as a retryable failure', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      harness.quantities.applyQuantity
        .mockResolvedValueOnce(success('stale'))
        .mockResolvedValueOnce(success('stale'));
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(quantityMirror({ snapshotGeneration: 9, quantity: 4 })),
      );
      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', quantitySession()),
      );

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      // The charge happened, so its history row exists; the pool write is what
      // failed and makes the delivery retry.
      expect(harness.repository.payments).toHaveLength(1);
    });

    it('clears the pending marker when the payment is refunded after the release', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        poolSubscription({ schedule: 'sub_sched_old' }),
      );
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(quantitySession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'seat_quantity', refunded: true }));
      // The release detached the schedule before the update failed, so nothing
      // will clear the marker at the renewal; leaving it would promise a
      // reduction whose schedule is gone.
      expect(harness.quantities.setPendingQuantity).toHaveBeenCalledWith('sub_1', null, null);
    });

    it('records the delta invoice links on the history row', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.client.invoices.retrieve).mockResolvedValueOnce(
        asJson<Stripe.Invoice>({
          hosted_invoice_url: 'https://invoice.stripe.com/i/in_delta_1',
          invoice_pdf: 'https://invoice.stripe.com/i/in_delta_1.pdf',
        }),
      );

      await sign(harness, makeEvent('checkout.session.completed', quantitySession()));

      expect(harness.client.invoices.retrieve).toHaveBeenCalledWith('in_delta_1');
      expect(harness.repository.insertPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          stripeInvoiceId: 'in_delta_1',
          hostedInvoiceUrl: 'https://invoice.stripe.com/i/in_delta_1',
          invoicePdfUrl: 'https://invoice.stripe.com/i/in_delta_1.pdf',
        }),
      );
    });

    it('refunds the payment and writes nothing when the provider update fails', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', quantitySession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.client.refunds.create).toHaveBeenCalledWith(
        { payment_intent: 'pi_1' },
        { idempotencyKey: 'seat-quantity-refund:cs_1' },
      );
      // The paid count is the provider truth: a failed update must not write it.
      expect(harness.quantities.applyQuantity).not.toHaveBeenCalled();
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
    });

    it('does not refund twice when the payment intent already shows a refund', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.paymentIntents.retrieve).mockResolvedValueOnce(
        asJson<Stripe.PaymentIntent>({ latest_charge: 'ch_1' }),
      );
      vi.mocked(harness.client.charges.retrieve).mockResolvedValueOnce(
        asJson<Stripe.Charge>({ amount_refunded: 1998 }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(quantitySession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'seat_quantity', refunded: true }));
      // Beyond Stripe's 24 h idempotency window the intent is the proof.
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
    });

    it('marks the history row refunded when the payment is returned', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      await sign(harness, makeEvent('checkout.session.completed', quantitySession()));

      expect(harness.repository.insertPayment).toHaveBeenCalledWith(
        expect.objectContaining({ stripeCheckoutSessionId: 'cs_1', amount: 1998 }),
      );
      expect(harness.repository.markPaymentRefunded).toHaveBeenCalledWith('cs_1');
    });

    it('reports a failed refund as charged-but-not-applied, not as refunded', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.refunds.create).mockRejectedValueOnce(new Error('refund declined'));

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(quantitySession()),
      );

      expect(result).toEqual(
        success({ activated: false, kind: 'seat_quantity', refundFailed: true }),
      );
      expect(result).not.toHaveProperty('data.refunded');
      expect(harness.repository.markPaymentRefunded).not.toHaveBeenCalled();
      expect(harness.quantities.applyQuantity).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('billing.pool_quantity_refund_failed'),
      );
    });

    it('reports a refunded increase instead of an activated one on reconcile', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(quantitySession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'seat_quantity', refunded: true }));
      expect(harness.quantities.applyQuantity).not.toHaveBeenCalled();
    });

    it('completes an async_payment_succeeded delivery through the same path', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);

      const result = await sign(
        harness,
        makeEvent('checkout.session.async_payment_succeeded', quantitySession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.client.subscriptions.update).toHaveBeenCalled();
      expect(harness.quantities.applyQuantity).toHaveBeenCalled();
    });

    it('ignores a session whose pool metadata names another organization', async () => {
      const harness = createHarness();
      arrangeIncrease(harness);
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockReset();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(quantityMirror({ organizationId: 'org-other' })),
      );

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', quantitySession()),
      );

      expect(result).toMatchObject({ success: true, data: { ignored: true } });
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.quantities.applyQuantity).not.toHaveBeenCalled();
    });

    it('clears the pending marker when the webhook reports the scheduled quantity', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(
          quantityMirror({
            quantity: 1,
            pendingQuantity: 1,
            pendingQuantityAt: '2026-02-01T00:00:00Z',
          }),
        ),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        poolSubscription({
          items: {
            data: [
              {
                id: 'si_pool',
                current_period_start: 1_700_000_000,
                current_period_end: 1_702_592_000,
                price: { id: 'price_ai_lite' },
                quantity: 1,
              },
            ],
          },
        }),
      );

      await sign(harness, makeEvent('customer.subscription.updated', poolSubscription()));

      expect(harness.quantities.clearPendingQuantityIfApplied).toHaveBeenCalledWith('sub_1', 1);
    });
  });

  describe('pool tier completion (#1511 PR5)', () => {
    const TIER_METADATA = {
      ...POOL_METADATA,
      studiq_plan_key: 'ai_pro',
      studiq_seat_pool_tier: 'increase',
      studiq_seat_pool_id: 'pool-1',
      studiq_seat_pool_subscription_id: 'sub_1',
      studiq_seat_pool_from_plan_key: 'ai_lite',
      studiq_seat_pool_target_plan_key: 'ai_pro',
      studiq_seat_pool_from_price_id: 'price_ai_lite',
      studiq_seat_pool_target_price_id: 'price_ai_pro',
      studiq_seat_pool_period_end: new Date(1_702_592_000 * 1000).toISOString(),
      studiq_seat_pool_generation: '4',
    };

    function tierSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return makeSession({
        metadata: TIER_METADATA,
        subscription: null,
        client_reference_id: 'org-1',
        payment_intent: 'pi_tier',
        amount_total: 6000,
        currency: 'pln',
        invoice: 'in_tier_1',
        ...overrides,
      });
    }

    const CUSTOMER_ROW = {
      id: 'bc_1',
      stripeCustomerId: 'cus_1',
      userId: null,
      organizationId: 'org-1',
      livemode: false,
    };

    /** The reads before the provider update: the mirror, the payer, the owner. */
    function arrangeTierReads(harness: Harness) {
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(quantityMirror()))
        .mockResolvedValueOnce(success(quantityMirror()));
      vi.mocked(harness.repository.findCustomerByStripeId).mockResolvedValueOnce(
        success(CUSTOMER_ROW),
      );
    }

    it('ignores an unpaid tier session before the metadata check and never refunds it', async () => {
      const harness = createHarness();

      const result = await sign(
        harness,
        makeEvent(
          'checkout.session.completed',
          tierSession({
            payment_status: 'unpaid',
            metadata: { ...TIER_METADATA, studiq_seat_pool_id: '' },
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { received: true, ignored: true } });
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.repository.insertPayment).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('dispatches the tier marker before the quantity and plan markers', async () => {
      const harness = createHarness();
      arrangeTierReads(harness);
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(poolSubscription())
        .mockResolvedValueOnce(tierTargetSubscription());

      const result = await sign(
        harness,
        makeEvent(
          'checkout.session.completed',
          tierSession({
            metadata: {
              ...TIER_METADATA,
              studiq_seat_pool_quantity: 'increase',
              studiq_plan_change: 'upgrade',
            },
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.quantities.applySeatPoolTier).toHaveBeenCalled();
      expect(harness.quantities.applyQuantity).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('moves the price with none and rekeys the pool through the fenced write', async () => {
      const harness = createHarness();
      arrangeTierReads(harness);
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(poolSubscription())
        .mockResolvedValueOnce(tierTargetSubscription());

      const result = await sign(harness, makeEvent('checkout.session.completed', tierSession()));

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.client.subscriptions.update).toHaveBeenCalledWith(
        'sub_1',
        {
          // The paid count rides the price update: an omitted quantity would
          // reset a 3-seat pool to one seat.
          items: [{ id: 'si_pool', price: 'price_ai_pro', quantity: 3 }],
          proration_behavior: 'none',
        },
        { idempotencyKey: 'pool-tier-apply:cs_1' },
      );
      expect(harness.quantities.applySeatPoolTier).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        expectedGeneration: 4,
        targetPlanKey: 'ai_pro',
        targetPriceId: 'price_ai_pro',
        total: 3,
      });
      expect(harness.quantities.clearPendingPlanKeyIfApplied).toHaveBeenCalledWith(
        'sub_1',
        'ai_pro',
      );
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
    });

    it('refunds a session whose period already rolled', async () => {
      const harness = createHarness();
      arrangeTierReads(harness);
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());

      const result = await sign(
        harness,
        makeEvent(
          'checkout.session.completed',
          tierSession({
            metadata: {
              ...TIER_METADATA,
              studiq_seat_pool_period_end: '2027-03-01T00:00:00.000Z',
            },
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.quantities.applySeatPoolTier).not.toHaveBeenCalled();
      expect(harness.client.refunds.create).toHaveBeenCalled();
    });

    it('refunds when the provider still bills the source price after a failed update', async () => {
      const harness = createHarness();
      arrangeTierReads(harness);
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(poolSubscription())
        .mockResolvedValueOnce(poolSubscription());
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(new Error('outage'));

      await sign(harness, makeEvent('checkout.session.completed', tierSession()));

      expect(harness.quantities.applySeatPoolTier).not.toHaveBeenCalled();
      expect(harness.client.refunds.create).toHaveBeenCalled();
    });

    it('continues the local write when a failed update had committed the target price (#1635)', async () => {
      const harness = createHarness();
      arrangeTierReads(harness);
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(poolSubscription())
        .mockResolvedValueOnce(tierTargetSubscription())
        .mockResolvedValueOnce(tierTargetSubscription());
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(new Error('outage'));

      const result = await sign(harness, makeEvent('checkout.session.completed', tierSession()));

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.quantities.applySeatPoolTier).toHaveBeenCalled();
    });

    it('logs a taken target, keeps the money and never refunds', async () => {
      const harness = createHarness();
      arrangeTierReads(harness);
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(poolSubscription())
        .mockResolvedValueOnce(tierTargetSubscription());
      vi.mocked(harness.quantities.applySeatPoolTier).mockResolvedValueOnce(success('taken'));

      const result = await sign(harness, makeEvent('checkout.session.completed', tierSession()));

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      // The provider is at the target, so the session still marks applied.
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
    });

    it('logs a paid-count mismatch, keeps the money and leaves the pending tier', async () => {
      const harness = createHarness();
      arrangeTierReads(harness);
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(poolSubscription())
        .mockResolvedValueOnce(tierTargetSubscription());
      vi.mocked(harness.quantities.applySeatPoolTier).mockResolvedValueOnce(
        success('quantity_mismatch'),
      );

      const result = await sign(harness, makeEvent('checkout.session.completed', tierSession()));

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('billing.pool_tier_quantity_mismatch'),
      );
      // The provider is at the target and the money is recorded; a refund would
      // give away a live tier, and support resolves the drift.
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
      // The pool did not move, so the marker that names the target must stay.
      expect(harness.quantities.clearPendingPlanKeyIfApplied).not.toHaveBeenCalled();
    });

    it('retries a stale local write once on the fresh generation', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId)
        .mockResolvedValueOnce(success(quantityMirror()))
        .mockResolvedValueOnce(success(quantityMirror()))
        .mockResolvedValueOnce(success(quantityMirror({ snapshotGeneration: 5 })));
      vi.mocked(harness.repository.findCustomerByStripeId).mockResolvedValueOnce(
        success(CUSTOMER_ROW),
      );
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(poolSubscription())
        .mockResolvedValueOnce(tierTargetSubscription());
      vi.mocked(harness.quantities.applySeatPoolTier).mockResolvedValueOnce(success('stale'));

      const result = await sign(harness, makeEvent('checkout.session.completed', tierSession()));

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.quantities.applySeatPoolTier).toHaveBeenCalledTimes(2);
      expect(harness.quantities.applySeatPoolTier).toHaveBeenLastCalledWith(
        expect.objectContaining({ expectedGeneration: 5 }),
      );
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
    });

    it('rekeys the pool at the scheduled phase, derived from the live price', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(quantityMirror()),
      );
      vi.mocked(harness.repository.findSeatPoolPlanKey).mockResolvedValueOnce(success('ai_lite'));
      const moved = poolSubscription({
        items: {
          data: [
            {
              id: 'si_pool',
              current_period_start: 1_700_000_000,
              current_period_end: 1_702_592_000,
              price: { id: 'price_ai_pro' },
              quantity: 3,
            },
          ],
        },
      });
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(moved);

      await sign(harness, makeEvent('customer.subscription.updated', moved));

      expect(harness.quantities.applySeatPoolTier).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        expectedGeneration: 1,
        targetPlanKey: 'ai_pro',
        targetPriceId: 'price_ai_pro',
        total: 3,
      });
      // A tier move never creates a second pool row.
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
    });

    it('rekeys from the pool row, not the mirror, when a delivery left the mirror ahead', async () => {
      const harness = createHarness();
      // A crash between the mirror write and the pool write (or two deliveries
      // at a phase boundary) leaves the mirror on the target while the moving
      // pool still holds the source. The mirror must not decide the branch: the
      // upsert would insert a second row and leave the assignments on the old.
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(quantityMirror({ planKey: 'ai_pro', priceId: 'price_ai_pro' })),
      );
      vi.mocked(harness.repository.findSeatPoolPlanKey).mockResolvedValueOnce(success('ai_lite'));
      const moved = poolSubscription({
        items: {
          data: [
            {
              id: 'si_pool',
              current_period_start: 1_700_000_000,
              current_period_end: 1_702_592_000,
              price: { id: 'price_ai_pro' },
              quantity: 3,
            },
          ],
        },
      });
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(moved);

      const result = await sign(harness, makeEvent('customer.subscription.updated', moved));

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.findSeatPoolPlanKey).toHaveBeenCalledWith('pool-1');
      // The fresh generation from the mirror write above, so the rekey is fenced.
      expect(harness.quantities.applySeatPoolTier).toHaveBeenCalledWith({
        poolId: 'pool-1',
        subscriptionId: 'sub_1',
        expectedGeneration: 1,
        targetPlanKey: 'ai_pro',
        targetPriceId: 'price_ai_pro',
        total: 3,
      });
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
    });

    it('ignores a paid-count mismatch on the sync path and never creates a second row', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(quantityMirror()),
      );
      vi.mocked(harness.repository.findSeatPoolPlanKey).mockResolvedValueOnce(success('ai_lite'));
      const moved = poolSubscription({
        items: {
          data: [
            {
              id: 'si_pool',
              current_period_start: 1_700_000_000,
              current_period_end: 1_702_592_000,
              price: { id: 'price_ai_pro' },
              quantity: 2,
            },
          ],
        },
      });
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(moved);
      vi.mocked(harness.quantities.applySeatPoolTier).mockResolvedValueOnce(
        success('quantity_mismatch'),
      );

      const result = await sign(harness, makeEvent('customer.subscription.updated', moved));

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('billing.pool_tier_quantity_mismatch'),
      );
      // The pool keeps its key and its total; a second row is never the answer.
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
    });
  });

  describe('plan upgrade completion (#1610)', () => {
    it('ignores an unpaid session before the metadata check and never refunds it', async () => {
      const harness = createHarness();

      const result = await sign(
        harness,
        makeEvent(
          'checkout.session.completed',
          planChangeSession({
            payment_status: 'unpaid',
            metadata: { ...PLAN_CHANGE_METADATA, studiq_plan_from_price_id: '' },
          }),
        ),
      );

      // A delayed payment is not money taken: no refund may be attempted for it.
      expect(result).toMatchObject({ success: true, data: { received: true, ignored: true } });
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.repository.insertPayment).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('moves the price with no proration and no anchor, then applies the plan', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      // The difference was paid by the Checkout Session; a proration here would
      // charge it a second time, and an anchor would start a new period.
      expect(harness.client.subscriptions.update).toHaveBeenCalledWith(
        'sub_1',
        { items: [{ id: 'si_1', price: 'price_pro', quantity: 1 }], proration_behavior: 'none' },
        { idempotencyKey: 'plan-change-apply:cs_1' },
      );
      const [updateParams] = firstCall(vi.mocked(harness.client.subscriptions.update));
      expect(updateParams).not.toHaveProperty('billing_cycle_anchor');

      // The same idempotent sync the checkout completion uses applies the plan.
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'pro',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ planKey: 'pro', priceId: 'price_pro' }),
      );
      // The one-off payment is history, and the applied marker is the last write.
      expect(harness.repository.insertPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u-1',
          organizationId: null,
          planKey: 'pro',
          amount: 1000,
          currency: 'PLN',
          stripeCheckoutSessionId: 'cs_1',
          stripeSubscriptionId: 'sub_1',
        }),
      );
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
      expect(
        firstRecorded(vi.mocked(harness.repository.markPlanChangeApplied).mock.invocationCallOrder),
      ).toBeGreaterThan(
        firstRecorded(vi.mocked(harness.repository.upsertSubscription).mock.invocationCallOrder),
      );
    });

    it('applies one paid session exactly once across reconcile and webhook', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      const session = asJson<Stripe.Checkout.Session>(planChangeSession());

      const webhook = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );
      const reconcile = await harness.service.reconcileCheckout(session);

      expect(webhook).toMatchObject({ success: true, data: { received: true } });
      expect(reconcile).toEqual(success({ activated: true, kind: 'plan_change' }));
      // The second delivery finds the target live and this session applied, so
      // it only re-runs the local write.
      expect(harness.client.subscriptions.update).toHaveBeenCalledTimes(1);
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.markPaymentRefunded).not.toHaveBeenCalled();
    });

    it('refunds a paid session whose subscription left the fence, and writes nothing', async () => {
      const harness = createHarness();
      arrangePlanChange(harness, { livePriceId: 'price_other' });
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.client.refunds.create).toHaveBeenCalledWith(
        { payment_intent: 'pi_plan_1' },
        { idempotencyKey: 'seat-quantity-refund:cs_1' },
      );
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.repository.markPaymentRefunded).toHaveBeenCalledWith('cs_1');
      expect(harness.repository.markPlanChangeApplied).not.toHaveBeenCalled();
    });

    it('does not refund a session it already applied after a later change', async () => {
      const harness = createHarness();
      arrangePlanChange(harness, { livePriceId: 'price_other' });
      harness.repository.applied.set('sub_1', new Set(['cs_1']));

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      // This session's change landed earlier; a later change moved the price
      // on. Refunding it would give away a plan the customer paid for.
      expect(result).toEqual(success({ activated: true, kind: 'plan_change' }));
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.repository.markPaymentRefunded).not.toHaveBeenCalled();
    });

    it('does not refund or re-apply a session whose change already applied when the from price is live again', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      harness.repository.applied.set('sub_1', new Set(['cs_1']));
      // The upgrade applied, then a decrease moved the subscription back to the
      // from price in a later period. Reloading the success page must neither
      // refund the spent charge nor buy the change again.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_plus', {
          items: {
            data: [
              {
                id: 'si_1',
                current_period_start: 1_705_000_000,
                current_period_end: 1_707_592_000,
                price: { id: 'price_plus' },
              },
            ],
          },
        }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: true, kind: 'plan_change' }));
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('does not refund a session that applied itself when another session also applied', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      harness.repository.applied.set('sub_1', new Set(['cs_1', 'cs_2']));
      // The target is live and a second session applied too. The first session
      // bought a real change, so only the second one is a duplicate.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_pro'),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: true, kind: 'plan_change' }));
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('does not update again or refund a session whose change already applied', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      harness.repository.applied.set('sub_1', new Set(['cs_1']));
      // The from price and the same period are live; only the applied marker
      // says this session already bought the change.
      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: true, kind: 'plan_change' }));
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('refunds a second paid session whose change another session applied', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      harness.repository.applied.set('sub_1', new Set(['cs_other']));
      // The provider already bills the target: another session applied it.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_pro'),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('does not refund when the local write fails after the paid update', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        failure('INTERNAL_SERVER'),
      );

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );

      // The provider is at the target; a refund would give the plan away.
      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.client.subscriptions.update).toHaveBeenCalled();
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).not.toHaveBeenCalled();
    });

    it('releases a pending schedule only after the payment, then clears its marker', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(planSubscription('price_plus', { schedule: 'sub_sched_old' }))
        .mockResolvedValue(planSubscription('price_pro'));

      await sign(harness, makeEvent('checkout.session.completed', planChangeSession()));

      expect(harness.client.subscriptionSchedules.release).toHaveBeenCalledWith('sub_sched_old');
      expect(
        firstRecorded(
          vi.mocked(harness.client.subscriptionSchedules.release).mock.invocationCallOrder,
        ),
      ).toBeLessThan(
        firstRecorded(vi.mocked(harness.client.subscriptions.update).mock.invocationCallOrder),
      );
      expect(harness.repository.clearPendingPlan).toHaveBeenCalledWith('sub_1');
    });

    it('clears the marker it released when the provider update then fails and refunds', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      // Both reads bill the from price: the failed update never committed, so
      // the charge goes back and the released schedule marker is cleared.
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_plus', { schedule: 'sub_sched_old' }),
      );
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      // The release took the schedule away; leaving the marker would promise a
      // change whose schedule is gone.
      expect(harness.repository.clearPendingPlan).toHaveBeenCalledWith('sub_1');
      expect(harness.repository.markPlanChangeApplied).not.toHaveBeenCalled();
    });

    it('does not refund when the provider committed the update but returned an error', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('timeout after write'),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      // The re-read finds the target price: the plan was bought, so the local
      // write must finish and the payment stays.
      expect(result).toEqual(success({ activated: true, kind: 'plan_change' }));
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
    });

    it('logs a failed plan refund under the plan-change keys, not the seat ones', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      // The update never committed, so the re-read still bills the from price
      // and the charge must go back — but the refund itself is declined.
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_plus'),
      );
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.refunds.create).mockRejectedValueOnce(new Error('refund declined'));

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(
        success({ activated: false, kind: 'plan_change', refundFailed: true }),
      );
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('billing.plan_change_refund_failed'),
      );
      expect(consoleError).not.toHaveBeenCalledWith(
        expect.stringContaining('billing.pool_quantity_refund_failed'),
      );
    });

    it('refunds a session whose period rolled before it was paid', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      // The session was priced against the old period; the live item now bills
      // a later one, so its delta no longer describes the remaining days.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_plus', {
          items: {
            data: [
              {
                id: 'si_1',
                current_period_start: 1_705_000_000,
                current_period_end: 1_707_592_000,
                price: { id: 'price_plus' },
              },
            ],
          },
        }),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('"reason":"period_moved"'));
    });

    it('refunds a session whose target a newer update overwrote', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      // The update lands, but a concurrent session for another target wins the
      // fresh read: this session bought nothing and its charge goes back.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(planSubscription('price_plus'))
        .mockResolvedValue(planSubscription('price_other'));
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.client.subscriptions.update).toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('"reason":"target_overwritten"'),
      );
    });

    it('refunds a paid session whose subscription mirror is missing', async () => {
      const harness = createHarness();
      // No mirror: the charge cannot be attributed to a local subscription.
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.client.refunds.create).toHaveBeenCalledWith(
        { payment_intent: 'pi_plan_1' },
        { idempotencyKey: 'seat-quantity-refund:cs_1' },
      );
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
    });

    it('refunds a paid session whose metadata cannot be attributed', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(
          planChangeSession({
            metadata: { ...PLAN_CHANGE_METADATA, studiq_plan_from_price_id: '' },
          }),
        ),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.client.subscriptions.retrieve).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).not.toHaveBeenCalled();
    });

    it('refunds a paid session whose owner metadata cannot be resolved', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );
      const unattributed = Object.fromEntries(
        Object.entries(PLAN_CHANGE_METADATA).filter(([key]) => key !== 'studiq_owner_type'),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession({ metadata: unattributed })),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.client.refunds.create).toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
    });

    it('ignores a paid session whose mirror belongs to another owner', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ userId: 'u-other' })),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      // Fraud: keep the charge for review and touch nothing.
      expect(result).toEqual(success({ activated: false, kind: 'plan_change' }));
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('billing.plan_change_owner_mismatch'),
      );
    });

    it('fails retryably without refunding when the apply marker cannot be written', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.repository.markPlanChangeApplied).mockResolvedValueOnce(
        failure('INTERNAL_SERVER'),
      );

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );

      // The provider already bills the target; a refund would give the plan
      // away, so the delivery must retry instead.
      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).toHaveBeenCalled();
    });

    it('reports not-activated when the mirror write is ignored after the update', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      // The duplicate guard refuses the mirror write; the plan did not land, so
      // reconcile must not report it as activated.
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(failure('CONFLICT'));

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change' }));
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
    });

    it('keeps the mirror checkout session id through the price update', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);

      await sign(harness, makeEvent('checkout.session.completed', planChangeSession()));

      // The plan completion must not erase the session that created the
      // subscription; the mirror already recorded it.
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ checkoutSessionId: 'cs_1' }),
      );
    });

    it('completes an async_payment_succeeded delivery through the same path', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);

      const result = await sign(
        harness,
        makeEvent('checkout.session.async_payment_succeeded', planChangeSession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.client.subscriptions.update).toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
    });

    it('finishes the local write when the live price is already the target across a rolled period', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      // A delivery that updated the provider crashed before writing applied_at.
      // The period has since rolled, but the target is live, so the retry must
      // finish the local write instead of refunding a change that landed.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_pro', {
          items: {
            data: [
              {
                id: 'si_1',
                current_period_start: 1_705_000_000,
                current_period_end: 1_707_592_000,
                price: { id: 'price_pro' },
              },
            ],
          },
        }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: true, kind: 'plan_change' }));
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
    });

    it('refunds a paid session whose claim another delivery holds', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.repository.claimPlanChange).mockResolvedValueOnce(success(false));
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      // The claim turns stale 10 minutes before this delivery's clock.
      expect(harness.repository.claimPlanChange).toHaveBeenCalledWith(
        'sub_1',
        'cs_1',
        '2026-11-01T09:50:00.000Z',
      );
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
      // This session never held the claim, so it must not clear another's.
      expect(harness.repository.releasePlanChangeClaim).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('"reason":"claim_held"'));
    });

    it('retries instead of refunding when the claim is held but this target is live', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      // A slow holder already moved the provider to this session's target and
      // has not written the marker yet. The charge bought a live plan, so the
      // delivery retries and the holder finishes the write.
      vi.mocked(harness.repository.claimPlanChange).mockResolvedValueOnce(success(false));
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_pro'),
      );

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).not.toHaveBeenCalled();
      expect(harness.repository.releasePlanChangeClaim).not.toHaveBeenCalled();
    });

    it('releases the claim after a provider failure so a retry can claim', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      // Both reads bill the from price: the update did not commit, the charge
      // goes back, and the claim must be free for the retry.
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_plus'),
      );
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('provider down'),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );

      expect(result).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.repository.claimPlanChange).toHaveBeenCalledTimes(1);
      expect(harness.repository.releasePlanChangeClaim).toHaveBeenCalledWith('sub_1', 'cs_1');
    });

    it('refunds a second paid session after the first one applied', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);

      const first = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(planChangeSession()),
      );
      expect(first).toEqual(success({ activated: true, kind: 'plan_change' }));

      // The provider now bills the target and the first session is marked
      // applied; a second paid session bought the same change again.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_pro'),
      );
      vi.mocked(harness.client.refunds.create).mockResolvedValueOnce(
        asJson<Stripe.Refund>({ id: 're_2' }),
      );

      const second = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(
          planChangeSession({ id: 'cs_2', payment_intent: 'pi_plan_2' }),
        ),
      );

      expect(second).toEqual(success({ activated: false, kind: 'plan_change', refunded: true }));
      expect(harness.client.subscriptions.update).toHaveBeenCalledTimes(1);
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledTimes(1);
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
      expect(harness.repository.releasePlanChangeClaim).toHaveBeenCalledWith('sub_1', 'cs_2');
    });

    it('fails retryably without refunding when the price after a failed update is neither', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      vi.mocked(harness.client.subscriptions.update).mockReset();
      vi.mocked(harness.client.subscriptions.update).mockRejectedValueOnce(
        new Error('timeout after write'),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      // The re-read bills neither the fence price nor the target, so the state
      // cannot be classified: the delivery retries and the money stays put.
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(planSubscription('price_plus'))
        .mockResolvedValue(planSubscription('price_other'));

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.repository.markPlanChangeApplied).not.toHaveBeenCalled();
      expect(harness.repository.releasePlanChangeClaim).toHaveBeenCalledWith('sub_1', 'cs_1');
    });

    it('does not mark applied when the claim was taken over and the target is not live', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      // The update landed, then a takeover past the stale window moved the
      // price away from this session's target. This delivery must not record a
      // change it no longer owns; the paid session goes back.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve)
        .mockResolvedValueOnce(planSubscription('price_plus'))
        .mockResolvedValueOnce(planSubscription('price_pro'))
        .mockResolvedValueOnce(planSubscription('price_other'))
        .mockResolvedValueOnce(planSubscription('price_plus'))
        .mockResolvedValueOnce(planSubscription('price_pro'))
        .mockResolvedValue(planSubscription('price_other'));
      vi.mocked(harness.repository.markPlanChangeApplied).mockResolvedValue(success(false));
      vi.mocked(harness.client.refunds.create).mockResolvedValue(
        asJson<Stripe.Refund>({ id: 're_1' }),
      );
      // The second delivery reads the intent back: the charge is already
      // refunded, so the replay must not refund again.
      vi.mocked(harness.client.paymentIntents.retrieve)
        .mockResolvedValueOnce(asJson<Stripe.PaymentIntent>({ latest_charge: null }))
        .mockResolvedValue(
          asJson<Stripe.PaymentIntent>({
            latest_charge: asJson<Stripe.Charge>({ amount_refunded: 1000 }),
          }),
        );

      const first = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );
      const replay = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );

      expect(first).toMatchObject({ success: true, data: { received: true } });
      expect(replay).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.applied.get('sub_1')?.has('cs_1') ?? false).toBe(false);
      expect(harness.client.refunds.create).toHaveBeenCalledTimes(1);
      expect(harness.client.refunds.create).toHaveBeenCalledWith(
        { payment_intent: 'pi_plan_1' },
        { idempotencyKey: 'seat-quantity-refund:cs_1' },
      );
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('"reason":"claim_lost"'));
    });

    it('retries instead of refunding when the claim was taken over but this target is live', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);
      // The takeover applied this session's target and will write the marker
      // itself; only the claim is missing here. A refund would pay back a
      // change that is live, so the delivery retries.
      vi.mocked(harness.client.subscriptions.retrieve).mockReset();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValue(
        planSubscription('price_pro'),
      );
      vi.mocked(harness.repository.markPlanChangeApplied).mockResolvedValue(success(false));

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );

      expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
      expect(harness.client.subscriptions.update).not.toHaveBeenCalled();
      expect(harness.client.refunds.create).not.toHaveBeenCalled();
      expect(harness.repository.applied.get('sub_1')?.has('cs_1') ?? false).toBe(false);
    });

    it('marks applied while it holds the claim', async () => {
      const harness = createHarness();
      arrangePlanChange(harness);

      const result = await sign(
        harness,
        makeEvent('checkout.session.completed', planChangeSession()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.markPlanChangeApplied).toHaveBeenCalledWith('sub_1', 'cs_1');
      expect(harness.repository.applied.get('sub_1')?.has('cs_1')).toBe(true);
    });
  });

  describe('seat pool purchases (#1511)', () => {
    it('writes the pool and its mirror, and never applies the plan to the org', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());

      const result = await sign(
        harness,
        makeEvent(
          'checkout.session.completed',
          makeSession({ metadata: POOL_METADATA, client_reference_id: 'org-1' }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSeatPool).toHaveBeenCalledWith({
        organizationId: 'org-1',
        planKey: 'ai_lite',
        total: 3,
      });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({
          licencePoolId: 'pool-1',
          quantity: 3,
          planKey: 'ai_lite',
          organizationId: 'org-1',
          priceId: 'price_ai_lite',
        }),
      );
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
    });

    it('ignores an unpaid pool session without creating the pool', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());

      const result = await sign(
        harness,
        makeEvent(
          'checkout.session.completed',
          makeSession({
            metadata: POOL_METADATA,
            client_reference_id: 'org-1',
            payment_status: 'unpaid',
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('ignores a pool session whose owner is not an organization', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());

      const result = await sign(
        harness,
        makeEvent(
          'checkout.session.completed',
          makeSession({
            metadata: {
              ...POOL_METADATA,
              studiq_owner_type: 'user',
              studiq_user_id: 'u-1',
              studiq_org_id: '',
            },
            client_reference_id: 'u-1',
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { ignored: true } });
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('updates a pool subscription mirror without applying a plan', async () => {
      const harness = createHarness();
      const mirror = makeMirror({
        planKey: 'ai_lite',
        licencePoolId: 'pool-1',
        quantity: 3,
        organizationId: 'org-1',
        userId: null,
      });
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(mirror),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());

      const result = await sign(
        harness,
        makeEvent('customer.subscription.updated', poolSubscription()),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSeatPool).toHaveBeenCalledWith({
        organizationId: 'org-1',
        planKey: 'ai_lite',
        total: 3,
      });
      expect(harness.repository.revokeSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ licencePoolId: 'pool-1', quantity: 3 }),
      );
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('completes when the provider bills fewer seats than are assigned', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(
          makeMirror({
            planKey: 'ai_lite',
            licencePoolId: 'pool-1',
            quantity: 3,
            organizationId: 'org-1',
            userId: null,
          }),
        ),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());
      // The CHECK refused the write: the pool keeps its total and the mirror
      // already carries the provider truth, so the event is done, not retryable.
      vi.mocked(harness.repository.upsertSeatPool).mockResolvedValueOnce(
        success({ id: 'pool-1', overAssigned: { assigned: 3 } }),
      );
      const event = makeEvent('customer.subscription.updated', poolSubscription());

      const result = await sign(harness, event);

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSeatPool).toHaveBeenCalledTimes(1);
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(
        event.id,
        CLAIM_TOKEN,
        'processed',
      );
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('billing.pool_over_assigned'),
      );
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('ends the licence when a pool subscription is deleted', async () => {
      const harness = createHarness();
      const mirror = makeMirror({
        planKey: 'ai_lite',
        licencePoolId: 'pool-1',
        quantity: 3,
        organizationId: 'org-1',
        userId: null,
      });
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(mirror),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        poolSubscription({ status: 'canceled' }),
      );

      const result = await sign(
        harness,
        makeEvent('customer.subscription.deleted', poolSubscription({ status: 'canceled' })),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      // The seats must stop resolving: the pool row and the mirror stay as
      // history, but every assignment goes and `total` drops to zero.
      expect(harness.repository.revokeSeatPool).toHaveBeenCalledWith('pool-1', 'sub_1', false);
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ licencePoolId: 'pool-1', status: 'canceled' }),
      );
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
    });

    it.each(['unpaid', 'incomplete_expired'])(
      'ends the licence when a pool subscription becomes %s',
      async (status) => {
        const harness = createHarness();
        vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
          success(
            makeMirror({
              planKey: 'ai_lite',
              licencePoolId: 'pool-1',
              quantity: 3,
              organizationId: 'org-1',
              userId: null,
            }),
          ),
        );
        vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
          poolSubscription({ status }),
        );

        await sign(
          harness,
          makeEvent('customer.subscription.updated', poolSubscription({ status })),
        );

        expect(harness.repository.revokeSeatPool).toHaveBeenCalledWith('pool-1', 'sub_1', false);
        expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      },
    );

    it('leaves the pool untouched when a cancelled snapshot loses the mirror', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(
          makeMirror({
            planKey: 'ai_lite',
            licencePoolId: 'pool-1',
            quantity: 3,
            organizationId: 'org-1',
            userId: null,
          }),
        ),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        poolSubscription({ status: 'canceled' }),
      );
      // The mirror already carries a newer active snapshot, so this older
      // cancellation does not own it.
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'stale', generation: null }),
      );

      const result = await sign(
        harness,
        makeEvent('customer.subscription.updated', poolSubscription({ status: 'canceled' })),
      );

      expect(result).toMatchObject({ success: true, data: { received: true, ignored: true } });
      // The revoke is fenced by the mirror CAS: a stale snapshot must not empty
      // a pool that the newer active snapshot wrote.
      expect(harness.repository.revokeSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
    });

    it('keeps the seats when a late cancel arrives after a replacement took the pool', async () => {
      // `sub_1` was cancelled, then `sub_2` became the active subscription on
      // the same pool. A redelivery of `sub_1`'s cancellation owns its own
      // mirror row, so the CAS fences nothing; the pool must stay paid.
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(
          makeMirror({
            planKey: 'ai_lite',
            licencePoolId: 'pool-1',
            quantity: 3,
            organizationId: 'org-1',
            userId: null,
          }),
        ),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        poolSubscription({ status: 'canceled' }),
      );
      // The atomic revoke answers `replacement`: another subscription owns the
      // pool, so the function deleted nothing.
      vi.mocked(harness.repository.revokeSeatPool).mockResolvedValueOnce(success('replacement'));

      const result = await sign(
        harness,
        makeEvent('customer.subscription.updated', poolSubscription({ status: 'canceled' })),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.revokeSeatPool).toHaveBeenCalledWith('pool-1', 'sub_1', false);
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
    });

    it('records a pool invoice and never grants a plan', async () => {
      const harness = createHarness();
      const mirror = makeMirror({
        planKey: 'ai_lite',
        licencePoolId: 'pool-1',
        quantity: 3,
        organizationId: 'org-1',
        userId: null,
        purchaserUserId: 'u-admin',
      });
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(mirror),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());

      const result = await sign(
        harness,
        makeEvent('invoice.paid', makeInvoice({ amount_paid: 5997 })),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSeatPool).toHaveBeenCalledWith({
        organizationId: 'org-1',
        planKey: 'ai_lite',
        total: 3,
      });
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.payments[0]).toMatchObject({
        planKey: 'ai_lite',
        amount: 5997,
        organizationId: 'org-1',
        userId: 'u-admin',
      });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('records a pool invoice payment when the mirror write is stale', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(
          makeMirror({
            planKey: 'ai_lite',
            licencePoolId: 'pool-1',
            quantity: 3,
            organizationId: 'org-1',
            userId: null,
            purchaserUserId: 'u-admin',
          }),
        ),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'stale', generation: null }),
      );

      const result = await sign(
        harness,
        makeEvent('invoice.paid', makeInvoice({ id: 'in_pool_stale', amount_paid: 5997 })),
      );

      // A newer snapshot owns the mirror, but the money was taken, so the
      // history row must still land.
      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.payments[0]?.stripeInvoiceId).toBe('in_pool_stale');
    });

    it('records the first pool invoice payment when the mirror write is stale', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'stale', generation: null }),
      );

      const result = await sign(
        harness,
        makeEvent(
          'invoice.paid',
          makeInvoice({
            id: 'in_first_pool_stale',
            amount_paid: 5997,
            parent: { subscription_details: { subscription: 'sub_1', metadata: POOL_METADATA } },
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.payments[0]?.stripeInvoiceId).toBe('in_first_pool_stale');
    });

    it('syncs the pool and records the payment for a first invoice with no mirror yet', async () => {
      const harness = createHarness();
      // The completion event has not written the mirror; only the subscription
      // carries the pool marker.
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());

      const result = await sign(
        harness,
        makeEvent(
          'invoice.paid',
          makeInvoice({
            amount_paid: 5997,
            parent: { subscription_details: { subscription: 'sub_1', metadata: POOL_METADATA } },
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSeatPool).toHaveBeenCalledWith({
        organizationId: 'org-1',
        planKey: 'ai_lite',
        total: 3,
      });
      expect(harness.repository.upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ licencePoolId: 'pool-1', quantity: 3, planKey: 'ai_lite' }),
      );
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.payments[0]).toMatchObject({
        planKey: 'ai_lite',
        amount: 5997,
        organizationId: 'org-1',
        stripeInvoiceId: 'in_1',
      });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('records the payment of an inactive catalogue plan and leaves the pool untouched', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        success(
          makeMirror({
            planKey: 'ai_lite',
            licencePoolId: 'pool-1',
            quantity: 3,
            organizationId: 'org-1',
            userId: null,
            purchaserUserId: 'u-admin',
          }),
        ),
      );
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());
      // The plan was retired after the purchase; the catalogue gate refuses it,
      // but the money was still taken and the history row must land.
      vi.mocked(harness.repository.getPlan).mockResolvedValueOnce(
        success({ ...CATALOG.ai_lite, isActive: false }),
      );

      const result = await sign(
        harness,
        makeEvent('invoice.paid', makeInvoice({ amount_paid: 5997 })),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.revokeSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.payments[0]).toMatchObject({
        planKey: 'ai_lite',
        stripeInvoiceId: 'in_1',
        organizationId: 'org-1',
      });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('records the first invoice of an inactive catalogue plan and creates no pool', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(poolSubscription());
      vi.mocked(harness.repository.getPlan).mockResolvedValueOnce(
        success({ ...CATALOG.ai_lite, isActive: false }),
      );

      const result = await sign(
        harness,
        makeEvent(
          'invoice.paid',
          makeInvoice({
            amount_paid: 5997,
            parent: { subscription_details: { subscription: 'sub_1', metadata: POOL_METADATA } },
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { received: true } });
      expect(harness.repository.ensureSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
      expect(harness.repository.payments).toHaveLength(1);
      expect(harness.repository.payments[0]).toMatchObject({
        planKey: 'ai_lite',
        stripeInvoiceId: 'in_1',
      });
    });

    it('ignores a pool invoice that lost its pool marker instead of retrying forever', async () => {
      const harness = createHarness();
      // A licence plan is personal-scope, so it never resolves for an
      // organization owner: without the marker the event cannot be applied or
      // recorded, and a retry would fail the same way.
      const staleMetadata = { ...ORG_METADATA, studiq_plan_key: 'ai_lite' };
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        makeSubscription({ metadata: staleMetadata }),
      );

      const result = await sign(
        harness,
        makeEvent(
          'invoice.paid',
          makeInvoice({
            parent: { subscription_details: { subscription: 'sub_1', metadata: staleMetadata } },
          }),
        ),
      );

      expect(result).toMatchObject({ success: true, data: { ignored: true } });
      expect(harness.repository.payments).toHaveLength(0);
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
    });
  });

  describe('unhandled events', () => {
    it('acknowledges checkout.session.expired without writes', async () => {
      const harness = createHarness();
      const event = makeEvent('checkout.session.expired', { id: 'cs_1' });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.finishEvent).toHaveBeenCalledWith(event.id, CLAIM_TOKEN, 'ignored');
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('acknowledges an unknown event type', async () => {
      const harness = createHarness();
      const event = makeEvent('charge.refunded', { id: 'ch_1' });

      const result = await sign(harness, event);

      expect(result).toEqual({ success: true, data: { received: true, ignored: true } });
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
    });
  });

  describe('reconcileCheckout', () => {
    it('never downgrades a canceled subscription from a historical session', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        makeSubscription({ status: 'canceled' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(makeSession()),
      );

      expect(result).toEqual({ success: true, data: { activated: false } });
      expect(harness.entitlements.downgradeToFreeFenced).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('does not report a canceled pool session as activated', async () => {
      // Reconcile is activate-only: a cancelled pool subscription must not run
      // the revoke and answer "activated". The webhook path still revokes.
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(
        poolSubscription({ status: 'canceled' }),
      );

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(
          makeSession({ metadata: POOL_METADATA, client_reference_id: 'org-1' }),
        ),
      );

      expect(result).toEqual({ success: true, data: { activated: false } });
      expect(harness.repository.revokeSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.upsertSeatPool).not.toHaveBeenCalled();
      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
    });

    it('reports activated:false when the duplicate-subscription guard refuses it', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(makeSubscription());
      vi.mocked(harness.repository.findActiveSubscription).mockResolvedValueOnce(
        success({ stripeSubscriptionId: 'sub_other', planKey: 'pro' }),
      );

      await expect(
        harness.service.reconcileCheckout(asJson<Stripe.Checkout.Session>(makeSession())),
      ).resolves.toEqual({ success: true, data: { activated: false } });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('never consults or completes the event claim', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(makeSubscription());

      await harness.service.reconcileCheckout(asJson<Stripe.Checkout.Session>(makeSession()));

      expect(harness.repository.isClaimOwner).not.toHaveBeenCalled();
      expect(harness.repository.finishEvent).not.toHaveBeenCalled();
    });

    it('maps a mirror read failure to SERVICE_UNAVAILABLE', async () => {
      const harness = createHarness();
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValueOnce(
        failure('INTERNAL_SERVER'),
      );

      await expect(
        harness.service.reconcileCheckout(asJson<Stripe.Checkout.Session>(makeSession())),
      ).resolves.toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
    });
    it('activates a paid personal session without claiming an event row', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(makeSubscription());

      const result = await harness.service.reconcileCheckout(
        asJson<Stripe.Checkout.Session>(makeSession()),
      );

      expect(result).toEqual({ success: true, data: { activated: true } });
      expect(harness.repository.claimEvent).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).toHaveBeenCalledWith(
        { type: 'user', userId: 'u-1' },
        'plus',
        expect.objectContaining({ stripeSubscriptionId: 'sub_1' }),
      );
      const upsert = firstCall(vi.mocked(harness.repository.upsertSubscription))[0];
      expect(upsert.eventCreated).toBe(0);
      expect(upsert.lastEventCreated).toBe(0);
      expect(harness.repository.insertPayment).not.toHaveBeenCalled();
    });

    it('reuses the mirror freshness instead of advancing it', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(makeSubscription());
      vi.mocked(harness.repository.getSubscriptionByStripeId).mockResolvedValue(
        success(makeMirror({ lastEventCreated: 1_650_000_000 })),
      );

      await harness.service.reconcileCheckout(asJson<Stripe.Checkout.Session>(makeSession()));

      const upsert = firstCall(vi.mocked(harness.repository.upsertSubscription))[0];
      expect(upsert.eventCreated).toBe(1_650_000_000);
      expect(upsert.lastEventCreated).toBe(1_650_000_000);
    });

    it('reports activated when a newer webhook already won the mirror', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(makeSubscription());
      vi.mocked(harness.repository.upsertSubscription).mockResolvedValueOnce(
        success({ outcome: 'stale', generation: null }),
      );

      await expect(
        harness.service.reconcileCheckout(asJson<Stripe.Checkout.Session>(makeSession())),
      ).resolves.toEqual({ success: true, data: { activated: true } });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('never activates an unpaid session', async () => {
      const harness = createHarness();

      await expect(
        harness.service.reconcileCheckout(
          asJson<Stripe.Checkout.Session>(makeSession({ payment_status: 'unpaid' })),
        ),
      ).resolves.toEqual({ success: true, data: { activated: false } });
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('maps an activation failure to SERVICE_UNAVAILABLE', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(makeSubscription());
      harness.entitlements.applyPlanFenced.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      await expect(
        harness.service.reconcileCheckout(asJson<Stripe.Checkout.Session>(makeSession())),
      ).resolves.toEqual({ success: false, error: 'SERVICE_UNAVAILABLE' });
    });
  });

  describe('webhook refactor regression guards', () => {
    it('still fences checkout.session.completed on the event claim', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(makeSubscription());
      vi.mocked(harness.repository.isClaimOwner).mockResolvedValueOnce(success(false));

      await sign(harness, makeEvent('checkout.session.completed', makeSession()));

      expect(harness.repository.upsertSubscription).not.toHaveBeenCalled();
      expect(harness.entitlements.applyPlanFenced).not.toHaveBeenCalled();
    });

    it('writes the event timestamp as the subscription mirror freshness', async () => {
      const harness = createHarness();
      vi.mocked(harness.client.subscriptions.retrieve).mockResolvedValueOnce(makeSubscription());
      const event = makeEvent('customer.subscription.updated', makeSubscription(), {
        created: 1_700_000_123,
      });

      await sign(harness, event);

      const upsert = firstCall(vi.mocked(harness.repository.upsertSubscription))[0];
      expect(upsert.eventCreated).toBe(1_700_000_123);
      expect(upsert.lastEventCreated).toBe(1_700_000_123);
    });
  });
});
