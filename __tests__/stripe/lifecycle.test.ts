import { AccountType } from '@studiq/authz';
import { StripePaymentGateway } from '@studiq/server/lib/payment/stripe-payment.gateway';
import { createStripeClient, type StripeClient } from '@studiq/server/lib/payment/stripe-client';
import { SupabaseStripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { SupabaseStripeWebhookRepository } from '@studiq/server/lib/payment/stripe-webhook.repository';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { EntitlementService } from '@studiq/server/services/entitlement.service';
import { StripeWebhookService } from '@studiq/server/services/stripe-webhook.service';
// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import { requiredAt } from '#test/integration/test-utils';
import {
  createSandboxService,
  createSandboxStripe,
  ensureSandboxCatalog,
  paidPersonalPlans,
  resetSandboxBilling,
  SANDBOX_SKIP_REASON,
  sandboxEnabled,
  sandboxPaymentRows,
  sandboxProfilePlan,
  sandboxSecretKey,
} from '#test/stripe/sandbox';

/**
 * The money paths against real test-mode subscriptions (#1636).
 *
 * Each case owns a test clock, a customer and one subscription. The first
 * invoice is paid by the customer's default test card, so "purchase" is a real
 * charge. The upgrade path is completed through `reconcileCheckout`, because the
 * hosted Checkout page cannot be completed through the API: the test confirms a
 * real PaymentIntent and supplies the session's paid marker and one-off invoice.
 * That completion is a local-path test, not proof of Stripe's session state; the
 * browser canary pays the hosted page itself. Every case replays the resulting
 * Stripe events through the real signed webhook service.
 *
 * Cleanup is part of the contract: an open Checkout Session is expired, the
 * subscription is cancelled and the test-clock customer is deleted, so the
 * dedicated account stays bounded.
 */

const WEBHOOK_SECRET = 'whsec_stripe_sandbox_lifecycle';
const SANDBOX_PASSWORD = 'StripeSandbox1636!';

const LIFECYCLE_EVENTS = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
]);

type LifecyclePlan = { key: string; priceId: string; amount: number };

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function eventSubscriptionId(event: Stripe.Event): string | null {
  if (event.type.startsWith('customer.subscription.')) {
    return asJson<Stripe.Subscription>(event.data.object).id;
  }
  if (event.type.startsWith('invoice.')) {
    const invoice = asJson<Stripe.Invoice>(event.data.object);
    const parent = invoice.parent?.subscription_details?.subscription;
    if (typeof parent === 'string') return parent;
    if (parent) return parent.id;

    // The sandbox account may still emit the pre-2025 payload shape.
    const legacy = asJson<{ subscription?: string | { id: string } | null }>(invoice).subscription;
    if (typeof legacy === 'string') return legacy;
    if (legacy) return legacy.id;

    for (const line of dbRows(invoice.lines.data)) {
      const subscription = line.parent?.subscription_item_details?.subscription;
      if (typeof subscription === 'string') return subscription;
      const lineLegacy = asJson<{ subscription?: string | null }>(line).subscription;
      if (typeof lineLegacy === 'string') return lineLegacy;
    }
  }
  return null;
}

function objectId(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

describe.skipIf(!sandboxEnabled)(
  sandboxEnabled
    ? 'Stripe subscription lifecycle against the sandbox account'
    : `Stripe subscription lifecycle against the sandbox account (${SANDBOX_SKIP_REASON})`,
  () => {
    let stripe: Stripe;
    let service: ReturnType<typeof createSandboxService>;
    let gateway: StripePaymentGateway;
    let webhookService: StripeWebhookService;
    let user: TestUserFixture;
    let plans: LifecyclePlan[];
    let firstPlan: LifecyclePlan;
    let lastPlan: LifecyclePlan;
    const updateCalls: Array<{ id: string; params: Stripe.SubscriptionUpdateParams }> = [];
    // Unique per run: customer emails, clock names and idempotency keys stay
    // replay-safe even after a leaked run.
    const tag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    beforeAll(async () => {
      stripe = createSandboxStripe(sandboxSecretKey!);
      service = createSandboxService();

      const catalog = await ensureSandboxCatalog({
        stripe,
        service,
        taxCode: process.env.STRIPE_PRODUCT_TAX_CODE?.trim() || null,
      });
      plans = paidPersonalPlans(catalog.plans).flatMap((plan) => {
        const priceId = catalog.priceByPlan.get(plan.key);
        return priceId ? [{ key: plan.key, priceId, amount: plan.priceMonthly ?? 0 }] : [];
      });
      if (plans.length < 2) {
        throw new Error('the sandbox lifecycle suite needs at least two mapped personal plans');
      }
      firstPlan = requiredAt(plans, 0, 'cheapest personal plan');
      lastPlan = requiredAt(plans, plans.length - 1, 'most expensive personal plan');
      if (firstPlan.amount === lastPlan.amount) {
        throw new Error(
          'the sandbox lifecycle suite needs two personal plans with different amounts',
        );
      }

      user = await createTestUser({ role: 'student', password: SANDBOX_PASSWORD });

      webhookService = new StripeWebhookService({
        client: createInstrumentedClient(sandboxSecretKey!, updateCalls),
        webhookSecret: WEBHOOK_SECRET,
        livemode: false,
        repository: new SupabaseStripeWebhookRepository(() => service),
        entitlements: new EntitlementService(() => service),
      });
      gateway = new StripePaymentGateway({
        client: createInstrumentedClient(sandboxSecretKey!, updateCalls),
        config: {
          secretKey: sandboxSecretKey!,
          webhookSecret: WEBHOOK_SECRET,
          // A live portal id is never used here; the prefix satisfies the
          // gateway's boot-shaped config without creating a portal.
          portalConfigurationId:
            process.env.STRIPE_PORTAL_CONFIGURATION_ID?.trim() || 'bpc_sandbox_lifecycle',
          livemode: false,
        },
        repository: new SupabaseStripeBillingRepository(() => service),
        siteUrl: () => 'https://studiq.test',
      });
    }, 120_000);

    afterAll(async () => {
      // `beforeAll` creates both. A failure before that leaves nothing to clean
      // up, and the original failure is the one that matters. A reset failure
      // must not skip the user delete, so each step is independent.
      try {
        await resetBilling();
      } catch {
        // The user delete below still runs.
      }
      try {
        await service.auth.admin.deleteUser(user.id);
      } catch {
        // The suite already failed before it owned a user.
      }
    });

    function owner() {
      return { type: 'user' as const, userId: user.id, accountType: AccountType.STUDENT };
    }

    function metadata(planKey: string) {
      return {
        studiq_owner_type: 'user',
        studiq_user_id: user.id,
        studiq_org_id: '',
        studiq_plan_key: planKey,
        studiq_billing_cycle: 'monthly',
        studiq_livemode: 'false',
      };
    }

    async function resetBilling() {
      await resetSandboxBilling(service, user.id);
    }

    async function profilePlan(): Promise<string | null> {
      return sandboxProfilePlan(service, user.id);
    }

    async function mirrorRow(stripeSubscriptionId: string) {
      const { data, error } = await service
        .from('billing_subscriptions')
        .select('plan_key, status, pending_plan_key, current_period_end')
        .eq('stripe_subscription_id', stripeSubscriptionId)
        .single();
      if (error) throw new Error(error.message);
      return data;
    }

    async function paymentRows() {
      return sandboxPaymentRows(service, user.id);
    }

    async function subscriptionInvoices(subscriptionId: string): Promise<Stripe.Invoice[]> {
      const invoices = await stripe.invoices.list({ subscription: subscriptionId, limit: 100 });
      return invoices.data;
    }

    async function createFixture(plan: LifecyclePlan) {
      const frozenTime = Math.floor(Date.now() / 1000);
      const since = frozenTime - 60;
      const clock = await stripe.testHelpers.testClocks.create({
        frozen_time: frozenTime,
        name: `studiq-sandbox-${plan.key}-${tag}`,
      });

      try {
        const customer = await stripe.customers.create({
          email: `stripe-sandbox-${tag}@example.test`,
          test_clock: clock.id,
          payment_method: 'pm_card_visa',
          invoice_settings: { default_payment_method: 'pm_card_visa' },
          metadata: { studiq_owner_type: 'user', studiq_user_id: user.id },
        });

        const subscription = await stripe.subscriptions.create({
          customer: customer.id,
          items: [{ price: plan.priceId, quantity: 1 }],
          metadata: metadata(plan.key),
          // Mirror what Checkout creates: classic billing mode.
          billing_mode: { type: 'classic' },
        });

        return { clock, customer, subscription, since };
      } catch (error) {
        // Never leak a clock when the fixture cannot be completed.
        await stripe.testHelpers.testClocks.del(clock.id).catch(() => {});
        throw error;
      }
    }

    async function advanceClock(clockId: string, frozenTime: number) {
      await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: frozenTime });

      for (let attempt = 0; attempt < 90; attempt += 1) {
        const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
        if (clock.status === 'ready') return;
        await sleep(1_000);
      }
      throw new Error(`test clock ${clockId} did not become ready`);
    }

    /**
     * Query one Stripe `type` at a time: `events.list` is account-wide and
     * newest-first, so paging a single 1 000-event window on a busy account can
     * drop the oldest events that create the mirror.
     */
    async function eventsFor(
      subscriptionId: string,
      since: number,
      types: readonly string[] = [...LIFECYCLE_EVENTS],
    ) {
      const lists = await Promise.all(
        types.map((type) =>
          stripe.events
            .list({ created: { gte: since }, type, limit: 100 })
            .autoPagingToArray({ limit: 500 }),
        ),
      );

      return lists
        .flat()
        .filter((event) => eventSubscriptionId(event) === subscriptionId)
        .toSorted((left, right) => left.created - right.created);
    }

    async function waitForPaidInvoices(subscriptionId: string, since: number, count: number) {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const paid = new Set(
          (await eventsFor(subscriptionId, since, ['invoice.paid'])).map(
            (event) => asJson<Stripe.Invoice>(event.data.object).id,
          ),
        );
        if (paid.size >= count) return;
        await sleep(1_000);
      }
      throw new Error(`expected ${count} paid invoices for ${subscriptionId}`);
    }

    async function waitForSubscriptionPriceEvent(
      subscriptionId: string,
      since: number,
      priceId: string,
    ) {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const events = await eventsFor(subscriptionId, since, ['customer.subscription.updated']);
        const found = events.some((event) =>
          asJson<Stripe.Subscription>(event.data.object).items.data.some(
            (item) => item.price.id === priceId,
          ),
        );
        if (found) return;
        await sleep(1_000);
      }
      throw new Error(`expected a subscription update to ${priceId} for ${subscriptionId}`);
    }

    async function replay(subscriptionId: string, since: number) {
      const events = await eventsFor(subscriptionId, since);
      expect(events.length, `no lifecycle events for ${subscriptionId}`).toBeGreaterThan(0);

      for (const event of events) {
        const payload = JSON.stringify(event);
        const header = Stripe.webhooks.generateTestHeaderString({
          payload,
          secret: WEBHOOK_SECRET,
        });
        const result = await webhookService.handle(payload, header);
        expect(result.success, `${event.type} ${event.id}`).toBe(true);
      }
    }

    /**
     * A paid `mode: 'payment'` Checkout Session cannot be completed through the
     * API, so only the hosted page can make Stripe mark one paid.
     *
     * This helper does not do that, and does not prove Stripe's session state.
     * It confirms a real test-mode PaymentIntent for the session's amount and
     * returns a copy of the session whose `payment_status: 'paid'` and
     * `payment_intent` are supplied by the test. When `withInvoice` is true it
     * also creates a real one-off invoice for the same amount and marks it paid
     * out of band, then names it on the copy, because Stripe creates the
     * session's own invoice only when the hosted page completes it. The browser
     * canary covers the session Stripe completes itself.
     */
    async function payDeltaSession(
      session: Stripe.Checkout.Session,
      customerId: string,
      withInvoice = false,
    ): Promise<Stripe.Checkout.Session> {
      if (typeof session.amount_total !== 'number' || session.amount_total <= 0) {
        throw new Error(`session ${session.id} has no payable amount`);
      }

      const intent = await stripe.paymentIntents.create({
        amount: session.amount_total,
        currency: session.currency ?? 'pln',
        customer: customerId,
        payment_method: 'pm_card_visa',
        confirm: true,
        off_session: true,
        metadata: { studiq_sandbox_session: session.id },
      });

      const invoice = withInvoice ? await supplyPaidInvoice(session, customerId) : null;

      return asJson<Stripe.Checkout.Session>({
        ...session,
        payment_status: 'paid',
        payment_intent: intent.id,
        ...(invoice ? { invoice: invoice.id } : {}),
      });
    }

    /**
     * A real one-off invoice for the delta amount, paid out of band. Stripe
     * creates the session's invoice at hosted completion, which the API cannot
     * drive; this stands in for that document so the history row's
     * `stripe_invoice_id` names a retrievable paid invoice.
     */
    async function supplyPaidInvoice(
      session: Stripe.Checkout.Session,
      customerId: string,
    ): Promise<Stripe.Invoice> {
      const amount = session.amount_total;
      if (typeof amount !== 'number' || amount <= 0) {
        throw new Error(`session ${session.id} has no invoice amount`);
      }
      const draft = await stripe.invoices.create({
        customer: customerId,
        auto_advance: false,
        metadata: { studiq_sandbox_session: session.id },
      });
      await stripe.invoiceItems.create({
        customer: customerId,
        invoice: draft.id,
        amount,
        currency: session.currency ?? 'pln',
        description: 'Sandbox plan upgrade delta',
      });
      await stripe.invoices.finalizeInvoice(draft.id);
      return stripe.invoices.pay(draft.id, { paid_out_of_band: true });
    }

    async function cleanupFixture(fixture: {
      clock: Stripe.TestHelpers.TestClock;
      customer: Stripe.Customer;
      subscription: Stripe.Subscription;
    }) {
      await resetBilling();
      await stripe.subscriptions.cancel(fixture.subscription.id).catch(() => {});
      await stripe.customers.del(fixture.customer.id).catch(() => {});
      await stripe.testHelpers.testClocks.del(fixture.clock.id).catch(() => {});
    }

    async function expireSession(sessionId: string | undefined) {
      if (!sessionId) return;
      await stripe.checkout.sessions.expire(sessionId).catch(() => {});
    }

    it('purchase: the first invoice is paid and the plan is mirrored', async () => {
      await resetBilling();
      const fixture = await createFixture(firstPlan);

      try {
        await waitForPaidInvoices(fixture.subscription.id, fixture.since, 1);
        await replay(fixture.subscription.id, fixture.since);

        expect(await profilePlan()).toBe(firstPlan.key);
        const payments = await paymentRows();
        expect(payments).toHaveLength(1);
        expect(payments[0]).toMatchObject({
          amount: firstPlan.amount,
          provider: 'stripe',
          status: 'paid',
        });
        expect(await subscriptionInvoices(fixture.subscription.id)).toHaveLength(1);
      } finally {
        await cleanupFixture(fixture);
      }
    }, 240_000);

    it('upgrade completion keeps the period and creates no second subscription invoice', async () => {
      await resetBilling();
      updateCalls.length = 0;
      const fixture = await createFixture(firstPlan);
      let sessionId: string | undefined;

      try {
        await waitForPaidInvoices(fixture.subscription.id, fixture.since, 1);
        await replay(fixture.subscription.id, fixture.since);
        expect(await profilePlan()).toBe(firstPlan.key);

        const before = await stripe.subscriptions.retrieve(fixture.subscription.id);
        const beforeItem = before.items.data[0];
        if (!beforeItem) throw new Error('fixture subscription has no item');
        const beforeStart = beforeItem.current_period_start;
        const beforeEnd = beforeItem.current_period_end;
        const invoicesBefore = await subscriptionInvoices(fixture.subscription.id);
        expect(invoicesBefore).toHaveLength(1);

        await advanceClock(fixture.clock.id, fixture.since + 5 * 86_400);

        const preview = await gateway.previewChange({
          owner: owner(),
          customerId: fixture.customer.id,
          subscriptionId: fixture.subscription.id,
          currentPlanKey: firstPlan.key,
          targetPlanKey: lastPlan.key,
          targetPriceId: lastPlan.priceId,
          planName: lastPlan.key,
          currency: 'PLN',
          currentAmount: firstPlan.amount,
          targetAmount: lastPlan.amount,
          direction: 'upgrade',
          resume: false,
          pendingPlanKey: null,
        });
        expect(preview.success, JSON.stringify(preview)).toBe(true);
        if (!preview.success) throw new Error('upgrade preview failed');
        expect(preview.data.amountDue).toBeGreaterThan(0);

        const result = await gateway.changePlan({
          owner: owner(),
          customerId: fixture.customer.id,
          subscriptionId: fixture.subscription.id,
          currentPlanKey: firstPlan.key,
          targetPlanKey: lastPlan.key,
          targetPriceId: lastPlan.priceId,
          planName: lastPlan.key,
          currency: 'PLN',
          currentAmount: firstPlan.amount,
          targetAmount: lastPlan.amount,
          direction: 'upgrade',
          resume: false,
          pendingPlanKey: null,
          idempotencyKey: `sandbox-upgrade-${tag}-${Date.now()}`,
        });
        expect(result.success, JSON.stringify(result)).toBe(true);
        if (!result.success) throw new Error('upgrade did not start a payment');
        expect(result.data.status).toBe('payment_required');
        sessionId = result.data.sessionId;
        if (!sessionId) throw new Error('upgrade created no Checkout Session');

        const session = await stripe.checkout.sessions.retrieve(sessionId);
        expect(session.amount_total).toBe(preview.data.amountDue);
        const paidSession = await payDeltaSession(session, fixture.customer.id, true);

        const completion = await webhookService.reconcileCheckout(paidSession);
        expect(completion.success, JSON.stringify(completion)).toBe(true);
        if (!completion.success) throw new Error('upgrade completion failed');
        expect(completion.data).toMatchObject({ activated: true, kind: 'plan_change' });

        const after = await stripe.subscriptions.retrieve(fixture.subscription.id);
        const afterItem = after.items.data[0];
        expect(afterItem?.price.id).toBe(lastPlan.priceId);
        // The difference was paid through the session: a proration or an anchor
        // would move the renewal date or bill the same days again.
        expect(afterItem?.current_period_start).toBe(beforeStart);
        expect(afterItem?.current_period_end).toBe(beforeEnd);
        expect(await subscriptionInvoices(fixture.subscription.id)).toHaveLength(
          invoicesBefore.length,
        );

        expect(await profilePlan()).toBe(lastPlan.key);
        expect((await mirrorRow(fixture.subscription.id)).plan_key).toBe(lastPlan.key);

        // One history row for the delta, keyed by the session, naming the paid
        // one-off invoice for the same amount the preview quoted.
        const deltaRows = (await paymentRows()).filter(
          (row) => row.stripe_checkout_session_id === sessionId,
        );
        expect(deltaRows).toHaveLength(1);
        expect(deltaRows[0]).toMatchObject({
          amount: preview.data.amountDue,
          provider: 'stripe',
          status: 'paid',
        });
        const deltaInvoiceId = deltaRows[0]?.stripe_invoice_id;
        expect(deltaInvoiceId, 'the delta payment names a one-off invoice').toBeTruthy();
        const deltaInvoice = await stripe.invoices.retrieve(deltaInvoiceId!);
        expect(deltaInvoice.status).toBe('paid');
        expect(deltaInvoice.amount_paid).toBe(preview.data.amountDue);

        const applyCalls = updateCalls.filter(
          (call) =>
            call.id === fixture.subscription.id &&
            call.params.items?.some((item) => item.price === lastPlan.priceId),
        );
        expect(applyCalls).toHaveLength(1);
        expect(applyCalls[0]?.params.proration_behavior).toBe('none');
        expect(applyCalls[0]?.params).not.toHaveProperty('billing_cycle_anchor');
      } finally {
        await expireSession(sessionId);
        await cleanupFixture(fixture);
      }
    }, 240_000);

    it('downgrade applies at the period boundary, not immediately', async () => {
      await resetBilling();
      const fixture = await createFixture(lastPlan);

      try {
        await waitForPaidInvoices(fixture.subscription.id, fixture.since, 1);
        await replay(fixture.subscription.id, fixture.since);
        expect(await profilePlan()).toBe(lastPlan.key);

        const result = await gateway.changePlan({
          owner: owner(),
          customerId: fixture.customer.id,
          subscriptionId: fixture.subscription.id,
          currentPlanKey: lastPlan.key,
          targetPlanKey: firstPlan.key,
          targetPriceId: firstPlan.priceId,
          planName: firstPlan.key,
          currency: 'PLN',
          currentAmount: lastPlan.amount,
          targetAmount: firstPlan.amount,
          direction: 'downgrade',
          resume: false,
          pendingPlanKey: null,
          idempotencyKey: `sandbox-downgrade-${tag}-${Date.now()}`,
        });
        expect(result.success, JSON.stringify(result)).toBe(true);
        if (!result.success) throw new Error('downgrade was not scheduled');
        expect(result.data.status).toBe('scheduled');

        // The plan must not move before the phase boundary, on either side.
        expect(await profilePlan()).toBe(lastPlan.key);
        const scheduled = await stripe.subscriptions.retrieve(fixture.subscription.id);
        expect(scheduled.schedule).toBeTruthy();
        expect(scheduled.items.data[0]?.price.id).toBe(lastPlan.priceId);
        expect(scheduled.pending_update ?? null).toBeNull();
        const periodEnd = scheduled.items.data[0]?.current_period_end;
        if (typeof periodEnd !== 'number') throw new Error('missing downgrade period end');

        await advanceClock(fixture.clock.id, periodEnd + 60);

        // The phase boundary changes the live price; an invoice for the new
        // period may lag by a few seconds, so assert the plan transition first
        // and replay whatever events Stripe has produced.
        let livePriceId = scheduled.items.data[0]?.price.id;
        for (let attempt = 0; attempt < 60; attempt += 1) {
          const live = await stripe.subscriptions.retrieve(fixture.subscription.id);
          livePriceId = live.items.data[0]?.price.id;
          if (livePriceId === firstPlan.priceId) break;
          await sleep(1_000);
        }
        expect(livePriceId).toBe(firstPlan.priceId);

        await waitForSubscriptionPriceEvent(
          fixture.subscription.id,
          fixture.since,
          firstPlan.priceId,
        );
        await replay(fixture.subscription.id, fixture.since);

        expect(await profilePlan()).toBe(firstPlan.key);
        expect((await mirrorRow(fixture.subscription.id)).plan_key).toBe(firstPlan.key);
      } finally {
        await cleanupFixture(fixture);
      }
    }, 240_000);

    it('refunds a paid upgrade whose fence no longer holds', async () => {
      await resetBilling();
      const fixture = await createFixture(firstPlan);
      let sessionId: string | undefined;
      let fencePriceId: string | undefined;

      try {
        await waitForPaidInvoices(fixture.subscription.id, fixture.since, 1);
        await replay(fixture.subscription.id, fixture.since);
        expect(await profilePlan()).toBe(firstPlan.key);

        const item = fixture.subscription.items.data[0];
        if (!item) throw new Error('fixture subscription has no item');
        const targetPrice = await stripe.prices.retrieve(lastPlan.priceId);
        const productId = objectId(targetPrice.product);
        if (!productId) throw new Error('target price has no product');

        await advanceClock(fixture.clock.id, fixture.since + 5 * 86_400);

        const result = await gateway.changePlan({
          owner: owner(),
          customerId: fixture.customer.id,
          subscriptionId: fixture.subscription.id,
          currentPlanKey: firstPlan.key,
          targetPlanKey: lastPlan.key,
          targetPriceId: lastPlan.priceId,
          planName: lastPlan.key,
          currency: 'PLN',
          currentAmount: firstPlan.amount,
          targetAmount: lastPlan.amount,
          direction: 'upgrade',
          resume: false,
          pendingPlanKey: null,
          idempotencyKey: `sandbox-fence-${tag}-${Date.now()}`,
        });
        expect(result.success, JSON.stringify(result)).toBe(true);
        if (!result.success) throw new Error('upgrade did not start a payment');
        sessionId = result.data.sessionId;
        if (!sessionId) throw new Error('upgrade created no Checkout Session');

        const session = await stripe.checkout.sessions.retrieve(sessionId);
        const paidSession = await payDeltaSession(session, fixture.customer.id);

        // Move the live subscription off both fence prices. The completion must
        // give the money back, not apply a change it cannot prove.
        const fencePrice = await stripe.prices.create({
          product: productId,
          currency: 'pln',
          unit_amount: lastPlan.amount + 100,
          recurring: { interval: 'month' },
          tax_behavior: 'inclusive',
          metadata: { studiq_plan_key: `fence_${tag}` },
        });
        fencePriceId = fencePrice.id;
        await stripe.subscriptions.update(fixture.subscription.id, {
          items: [{ id: item.id, price: fencePrice.id }],
          proration_behavior: 'none',
        });

        const completion = await webhookService.reconcileCheckout(paidSession);
        expect(completion.success, JSON.stringify(completion)).toBe(true);
        if (!completion.success) throw new Error('fence completion failed');
        expect(completion.data).toMatchObject({
          activated: false,
          kind: 'plan_change',
          refunded: true,
        });

        const intentId = objectId(paidSession.payment_intent);
        if (!intentId) throw new Error('paid session has no PaymentIntent');
        const intent = await stripe.paymentIntents.retrieve(intentId);
        expect(intent.amount_refunded).toBe(intent.amount);
        // A retry must not refund the same payment twice.
        const refunds = await stripe.refunds.list({ payment_intent: intentId, limit: 10 });
        expect(refunds.data).toHaveLength(1);
        expect(refunds.data[0]?.amount).toBe(intent.amount);

        const live = await stripe.subscriptions.retrieve(fixture.subscription.id);
        expect(live.items.data[0]?.price.id).toBe(fencePrice.id);
        expect(await profilePlan()).toBe(firstPlan.key);
        const deltaRow = (await paymentRows()).find(
          (row) => row.stripe_checkout_session_id === sessionId,
        );
        expect(deltaRow?.status).toBe('refunded');
      } finally {
        await expireSession(sessionId);
        if (fencePriceId)
          await stripe.prices.update(fencePriceId, { active: false }).catch(() => {});
        await cleanupFixture(fixture);
      }
    }, 240_000);
  },
);

function createInstrumentedClient(
  secretKey: string,
  updateCalls: Array<{ id: string; params: Stripe.SubscriptionUpdateParams }>,
): StripeClient {
  const client = createStripeClient(secretKey);
  return {
    ...client,
    subscriptions: {
      ...client.subscriptions,
      update: async (id, params, options) => {
        updateCalls.push({ id, params });
        return client.subscriptions.update(id, params, options);
      },
    },
  };
}
