// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { error as logError, warn as logWarn } from '@studiq/server/lib/log';
import { isRecord, readString } from '@studiq/server/lib/record';
import { wrapService } from '@studiq/server/lib/observability';
import { billingPath, personalBillingPath } from '@studiq/server/lib/payment/billing-paths';
import { checkoutExpiresAt } from '@studiq/server/lib/payment/checkout-timing';
import {
  checkoutSessionResult,
  createDeltaCheckoutSession,
  type DeltaKind,
  ensureDeltaPrice,
} from '@studiq/server/lib/payment/stripe-delta';
import type {
  BillingLocale,
  CancelAtPeriodEndInput,
  ChangePlanInput,
  ChangePlanPreview,
  ChangePlanResult,
  ChangePoolTierInput,
  ChangePoolTierSelection,
  ChangeQuantityInput,
  ChangeQuantityResult,
  CreateCheckoutSessionInput,
  CreatePortalSessionInput,
  PaymentGateway,
  PaymentOwner,
  PaymentWebhookEnvelope,
  PortalSessionResult,
  PreviewChangeInput,
  PreviewPoolTierInput,
  PreviewQuantityInput,
  ReconcileCheckoutInput,
  ReconcileCheckoutResult,
  ReleaseQuantityScheduleInput,
  ReleaseQuantityScheduleResult,
  ReleaseScheduledPlanInput,
  ReleaseScheduledPlanResult,
  WebhookOutcome,
} from '@studiq/server/lib/payment/payment-gateway';
import type { StripeConfig } from '@studiq/server/lib/payment/payment-gateway.factory';
import type { StripeClient } from '@studiq/server/lib/payment/stripe-client';
import {
  type CustomerDetails,
  type CustomerMapping,
  type ListedPrice,
  type StripeBillingRepository,
  stripeBillingRepository,
  SupabaseStripeBillingRepository,
  validateListedPrice,
} from '@studiq/server/lib/payment/stripe-repository';
import { failure, isFailure, success, type ServiceResult } from '@studiq/server/lib/service-result';
import { getSiteUrl } from '@studiq/server/lib/site-url';
import { StripeWebhookService } from '@studiq/server/services/stripe-webhook.service';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface StripePaymentGatewayOptions {
  client: StripeClient;
  config: StripeConfig;
  /** Test seam; production resolves the service-role repository singleton. */
  repository?: StripeBillingRepository;
  /** Test seam; production lazily builds the webhook service from `client`. */
  webhooks?: StripeWebhookService;
  createAdminClient?: () => SupabaseClient;
  siteUrl?: () => string;
  now?: () => Date;
}

const METADATA_PREFIX = 'studiq';

/**
 * The smallest difference Stripe Checkout can charge in this catalog. The
 * catalog is PLN-only and Stripe's minimum one-off charge for PLN is 2.00; a
 * smaller difference rides on the next invoice instead (`create_prorations`),
 * because Checkout cannot collect it.
 */
const MIN_PLAN_DELTA_CHARGE_MINOR = 200;

function ownerId(owner: PaymentOwner): string {
  return owner.type === 'user' ? owner.userId : owner.orgId;
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

/**
 * The start of the line that charges the target price. `invoice.period_start`
 * is the earliest line start, which includes the unused-time credit back to the
 * old period; the target line names when the new plan actually starts.
 */
function targetLineStart(invoice: Stripe.Invoice, priceId: string): string | null {
  for (const line of invoice.lines.data) {
    const price = line.pricing?.price_details?.price;
    const id = typeof price === 'string' ? price : price?.id;
    if (id === priceId) return new Date(line.period.start * 1000).toISOString();
  }
  return null;
}

function ownerMetadata(owner: PaymentOwner): Record<string, string> {
  return {
    [`${METADATA_PREFIX}_owner_type`]: owner.type,
    [`${METADATA_PREFIX}_user_id`]: owner.userId,
    [`${METADATA_PREFIX}_org_id`]: owner.type === 'org' ? owner.orgId : '',
  };
}

/**
 * The two phases of a change scheduled at the period boundary: the current
 * state runs to `end`, the target starts there. Phases replace the whole phase
 * object, so the owner metadata is carried into both.
 */
function schedulePhases(input: {
  start: number;
  end: number;
  current: { priceId: string; quantity: number };
  target: { priceId: string; quantity: number };
  metadata: Stripe.Metadata;
  /** `none` suppresses proration lines, so a decrease charges nothing. */
  prorationBehavior?: 'none';
}): Stripe.SubscriptionScheduleUpdateParams.Phase[] {
  const phase = (
    startDate: number,
    endDate: number | null,
    item: { priceId: string; quantity: number },
  ): Stripe.SubscriptionScheduleUpdateParams.Phase => ({
    start_date: startDate,
    ...(endDate === null ? {} : { end_date: endDate }),
    items: [{ price: item.priceId, quantity: item.quantity }],
    ...(input.prorationBehavior === undefined
      ? {}
      : { proration_behavior: input.prorationBehavior }),
    metadata: input.metadata,
  });

  return [phase(input.start, input.end, input.current), phase(input.end, null, input.target)];
}

function scheduleIdOf(subscription: Stripe.Subscription): string | null {
  const schedule = subscription.schedule;
  if (!schedule) return null;
  return typeof schedule === 'string' ? schedule : schedule.id;
}

/**
 * The one preview shape both pool changes return, so the seats page reads one
 * answer. A pool change never resumes a cancellation and never replaces a
 * scheduled plan.
 */
function poolPreview(input: {
  direction: 'upgrade' | 'downgrade';
  currentPlanKey: string;
  targetPlanKey: string;
  amountDue: number;
  currency: string;
  effectiveAt: string;
  targetQuantity: number;
}): ServiceResult<ChangePlanPreview> {
  return success({
    ...input,
    resumesAtPeriodEnd: false,
    replacesPendingPlanKey: null,
    blockedBySchedule: false,
  });
}

/** The paid delta session both pool changes start. */
function paymentRequired(created: {
  url: string;
  sessionId: string;
}): ServiceResult<ChangePlanResult> {
  return success({
    status: 'payment_required',
    checkoutUrl: created.url,
    sessionId: created.sessionId,
  });
}

/**
 * Stripe forbids `cancel_at_period_end` on a subscription a schedule manages.
 * The preview omits the flag when a schedule exists; this recognises the
 * refusal if Stripe still rejects the call, so the dialog can offer the release
 * action instead of a generic retry.
 */
function isScheduleCancellationRefusal(error: unknown): boolean {
  if (!isRecord(error) || readString(error, 'type') !== 'StripeInvalidRequestError') return false;
  const message = (readString(error, 'message') ?? '').toLowerCase();
  return message.includes('subscription schedule') && message.includes('cancel');
}

/**
 * Map provider failures onto the domain's error vocabulary. Never log request
 * parameters: they contain the customer email/name.
 */
function stripeFailure(error: unknown): ServiceResult<never> {
  const type = isRecord(error) ? readString(error, 'type') : undefined;
  const code = isRecord(error) ? readString(error, 'code') : undefined;

  if (code === 'resource_missing') {
    // A Stripe-side deletion (customer/configuration/price) leaves a stale
    // local id; the caller should see "not found", not a generic 400.
    logError('billing.stripe_resource_missing', { type: type ?? 'unknown' });
    return failure('NOT_FOUND');
  }

  if (type === 'StripeRateLimitError') return failure('RATE_LIMITED');

  // A Managed Payments / product-tax-code configuration problem is global
  // infrastructure, not "this plan is unavailable to this account". Surface it
  // as retryable so the checkout UI does not blame the customer.
  if (type === 'StripeInvalidRequestError') {
    const message = isRecord(error) ? readString(error, 'message') : undefined;
    const param = isRecord(error) ? readString(error, 'param') : undefined;
    const configIssue = `${message ?? ''} ${param ?? ''} ${code ?? ''}`.toLowerCase();
    if (
      configIssue.includes('managed_payments') ||
      configIssue.includes('managed payments') ||
      configIssue.includes('tax_code')
    ) {
      logError('billing.managed_payments_unavailable', { code: code ?? 'unknown' });
      return failure('SERVICE_UNAVAILABLE');
    }
  }

  if (type === 'StripeInvalidRequestError' || type === 'StripeCardError') {
    // Log the shape, never the request parameters (customer email/name).
    logError('billing.stripe_invalid_request', {
      type,
      code: code ?? 'unknown',
    });
    return failure('BAD_REQUEST');
  }

  logError('billing.stripe_error', {
    type: type ?? 'unknown',
    message: error instanceof Error ? error.message : 'Stripe request failed',
  });
  return failure('SERVICE_UNAVAILABLE');
}

/**
 * Real Stripe adapter (#662 phase 2A, portal in phase 4).
 *
 * Owns provider I/O for checkout and the Billing Portal: customer
 * create/reuse, Price validation, the hosted Checkout Session and the hosted
 * portal session, plan changes and cancellation. Webhooks are delegated to
 * `StripeWebhookService`; the entitlement is never written here.
 */
export class StripePaymentGateway implements PaymentGateway {
  readonly driver = 'stripe' as const;
  readonly livemode: boolean;

  private readonly client: StripeClient;
  private readonly repository: StripeBillingRepository;
  private readonly siteUrl: () => string;
  private readonly now: () => Date;
  private readonly webhookSecret: string;
  private readonly portalConfigurationId: string;
  private webhooks: StripeWebhookService | undefined;

  constructor(options: StripePaymentGatewayOptions) {
    this.client = options.client;
    this.livemode = options.config.livemode;
    this.webhookSecret = options.config.webhookSecret;
    this.portalConfigurationId = options.config.portalConfigurationId;
    this.webhooks = options.webhooks;
    this.repository =
      options.repository ??
      (options.createAdminClient
        ? new SupabaseStripeBillingRepository(options.createAdminClient)
        : stripeBillingRepository);
    this.siteUrl = options.siteUrl ?? getSiteUrl;
    this.now = options.now ?? (() => new Date());
  }

  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<ServiceResult<{ url: string; sessionId: string }>> {
    if (!input.priceId) {
      logError('billing.price_mismatch', { planKey: input.planKey, reason: 'missing' });
      return failure('SERVICE_UNAVAILABLE');
    }

    // Defense in depth: `BillingService` already validated the mapping, but the
    // gateway must never charge an amount the catalog does not know about.
    const [planResult, priced] = await Promise.all([
      this.repository.getPlan(input.planKey),
      this.repository.findPriceById(input.priceId, this.livemode),
    ]);
    if (isFailure(planResult)) return planResult;
    if (isFailure(priced)) return priced;

    const plan = planResult.data;
    if (
      !plan ||
      !plan.isActive ||
      plan.priceMonthly !== input.amount ||
      plan.currency.toUpperCase() !== input.currency.toUpperCase()
    ) {
      logError('billing.price_mismatch', {
        planKey: input.planKey,
        priceId: input.priceId,
        reason: 'catalog',
      });
      return failure('SERVICE_UNAVAILABLE');
    }

    const mismatch = validateListedPrice(plan, priced.data);
    if (mismatch) {
      logError('billing.price_mismatch', {
        planKey: input.planKey,
        priceId: input.priceId,
        reason: mismatch,
      });
      return failure('SERVICE_UNAVAILABLE');
    }

    const customer = await this.ensureCustomer(input.owner);
    if (isFailure(customer)) return customer;

    const metadata = {
      ...ownerMetadata(input.owner),
      [`${METADATA_PREFIX}_plan_key`]: input.planKey,
      [`${METADATA_PREFIX}_billing_cycle`]: input.billingCycle,
      [`${METADATA_PREFIX}_livemode`]: String(this.livemode),
      ...(input.purpose === 'seat_pool' ? { [`${METADATA_PREFIX}_seat_pool`]: 'new' } : {}),
    };

    const isSeatPool = input.purpose === 'seat_pool';
    const orgParam = input.owner.type === 'org' ? `&org_id=${input.owner.orgId}` : '';

    try {
      const session = await this.client.checkout.sessions.create(
        {
          mode: 'subscription',
          customer: customer.data.stripeCustomerId,
          line_items: [{ price: input.priceId, quantity: input.quantity ?? 1 }],
          client_reference_id: ownerId(input.owner),
          metadata,
          subscription_data: {
            metadata,
            // #662 X1: classic mode keeps the billing-cycle anchor resettable,
            // which the phase-4 upgrade (reset + unused-time credit) requires.
            billing_mode: { type: 'classic' },
          },
          success_url: isSeatPool
            ? `${this.siteUrl()}/manage/seats?session_id={CHECKOUT_SESSION_ID}${orgParam}`
            : `${this.siteUrl()}/billing/success?session_id={CHECKOUT_SESSION_ID}&plan_id=${encodeURIComponent(
                input.planKey,
              )}${orgParam}`,
          cancel_url: isSeatPool
            ? `${this.siteUrl()}/manage/seats?checkout=canceled`
            : `${this.siteUrl()}/checkout?plan_id=${input.planKey}&canceled=1${orgParam}`,
          locale: input.locale === 'en' ? 'en' : 'pl',
          // BillingService derives this from the same snapshot as the
          // idempotency key, so a retry sends identical parameters.
          expires_at: input.expiresAt ?? checkoutExpiresAt(this.now().getTime()),
          allow_promotion_codes: false,
          // Managed Payments is Stripe's merchant-of-record solution: it
          // calculates/withholds/remits indirect tax itself (operator decision
          // #662). Stripe therefore forbids `automatic_tax` and
          // `tax_id_collection` on a Managed Payments session — they must be
          // absent, not `false`. Tax-inclusive display comes from
          // `Price.tax_behavior = 'inclusive'` (bootstrap), not from the
          // session. See docs/deployment.md and design §5.4.
          managed_payments: { enabled: true },
        },
        { idempotencyKey: input.idempotencyKey },
      );

      return checkoutSessionResult(session);
    } catch (error) {
      return stripeFailure(error);
    }
  }

  async createPortalSession(
    input: CreatePortalSessionInput,
  ): Promise<ServiceResult<PortalSessionResult>> {
    if (!input.customerId) {
      // No `billing_customers` row: a mock purchase or a user who never bought
      // through Stripe. The UI shows "buy a plan" instead of a broken portal.
      return failure('NOT_FOUND');
    }

    try {
      const session = await this.client.billingPortal.sessions.create({
        customer: input.customerId,
        return_url: input.returnUrl,
        configuration: this.portalConfigurationId,
        locale: input.locale === 'en' ? 'en' : 'pl',
      });

      return success({ url: session.url });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /**
   * Apply an upgrade, schedule a downgrade (#1610).
   *
   * An upgrade pays the prorated difference for the remaining days through a
   * one-off Checkout Session and keeps the billing period: the target price is
   * applied by the completion path with `proration_behavior: 'none'`, so the
   * renewal date does not move and the difference is never billed twice. The
   * preview amount is the single source of that charge.
   *
   * A downgrade creates a schedule at `current_period_end` and charges nothing.
   * Abandoning the upgrade Checkout changes nothing.
   */
  async changePlan(input: ChangePlanInput): Promise<ServiceResult<ChangePlanResult>> {
    try {
      const live = await this.resolveLivePlanItem(
        input.subscriptionId,
        input.customerId,
        input.currentPlanKey,
        input.targetPriceId,
      );
      if (isFailure(live)) return live;
      const { subscription, item, livePriceId, alreadyTarget } = live.data;

      // A retry after the webhook already applied the target (or a stale
      // mirror) must not create a second charge.
      if (alreadyTarget) return success({ status: 'applied' });

      if (input.direction === 'upgrade') {
        return await this.applyPlanUpgrade(input, subscription, item);
      }

      const start = item.current_period_start;
      const end = item.current_period_end;
      if (typeof start !== 'number' || typeof end !== 'number' || !livePriceId) {
        logError('billing.change_plan_missing_period', { subscriptionId: input.subscriptionId });
        return failure('SERVICE_UNAVAILABLE');
      }

      // A pending schedule would otherwise override this change at its next
      // phase boundary. Only a downgrade releases it here: an upgrade must leave
      // a scheduled reduction in place until its payment lands.
      await this.releaseSchedule(subscription);

      // The confirmed downgrade also resumes a scheduled cancellation. Clear
      // it before the new schedule so a schedule failure leaves a live
      // subscription the caller can retry, not one that still cancels.
      if (input.resume) {
        await this.client.subscriptions.update(input.subscriptionId, {
          cancel_at_period_end: false,
        });
      }

      const schedule = await this.createSchedule(input);

      await this.client.subscriptionSchedules.update(
        schedule.id,
        {
          phases: schedulePhases({
            start,
            end,
            current: { priceId: livePriceId, quantity: 1 },
            target: { priceId: input.targetPriceId, quantity: 1 },
            // Phases replace the whole phase object, so the owner metadata is
            // carried into both instead of letting Stripe unset it.
            metadata: subscription.metadata,
          }),
        },
        { idempotencyKey: `${input.idempotencyKey}:phases:${schedule.id}` },
      );

      return success({
        status: 'scheduled',
        effectiveAt: new Date(end * 1000).toISOString(),
      });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /**
   * The upgrade half of `changePlan`.
   *
   * The difference is what `invoices.createPreview` reports for the target
   * price with `proration_behavior: 'always_invoice'` and **no**
   * `billing_cycle_anchor`: a reset would also invoice a full new period, which
   * the probe proved double-charges.
   *
   * - At or above Stripe's minimum one-off charge, hosted Checkout collects it
   *   and nothing moves yet.
   * - A credit balance covering the difference (`amountDue <= 0`) is consumed
   *   by applying with `always_invoice`.
   * - A positive difference below the minimum cannot be collected by Checkout,
   *   so `create_prorations` rides it on the next invoice. Trade-off: Stripe
   *   cannot charge under PLN 2.00 in a one-off session, so the residual is an
   *   unpaid line until that invoice — a cancellation before it drops the
   *   residual, and the change is then applied for free.
   */
  private async applyPlanUpgrade(
    input: ChangePlanInput,
    subscription: Stripe.Subscription,
    item: Stripe.SubscriptionItem,
  ): Promise<ServiceResult<ChangePlanResult>> {
    const amountDue = (await this.createDifferencePreview(input, subscription, item)).amount_due;

    if (amountDue >= MIN_PLAN_DELTA_CHARGE_MINOR) {
      const created = await this.createPlanCheckoutSession(input, item, amountDue);
      if (isFailure(created)) return created;
      return success({
        status: 'payment_required',
        checkoutUrl: created.data.url,
        sessionId: created.data.sessionId,
      });
    }

    const releasedSchedule = await this.releaseSchedule(subscription);
    await this.client.subscriptions.update(
      input.subscriptionId,
      {
        items: [{ id: item.id, price: input.targetPriceId }],
        proration_behavior: amountDue <= 0 ? 'always_invoice' : 'create_prorations',
        // A confirmed change resumes a subscription that was scheduled to
        // cancel; clearing an already-clear flag is a no-op.
        ...(input.resume ? { cancel_at_period_end: false } : {}),
      },
      { idempotencyKey: `${input.idempotencyKey}:apply` },
    );

    return success({ status: 'applied', releasedSchedule });
  }

  /**
   * The invoice preview behind the difference. No `billing_cycle_anchor`: the
   * period is kept, and a reset would also invoice a full new period (the
   * sandbox probe showed 29.99 today plus 39.99 for the new period). One place,
   * so the preview a customer confirms and the Checkout Session they pay cannot
   * describe different amounts.
   */
  private async createDifferencePreview(
    input: PreviewChangeInput,
    subscription: Stripe.Subscription,
    item: Stripe.SubscriptionItem,
  ): Promise<Stripe.Invoice> {
    return this.client.invoices.createPreview({
      customer: input.customerId,
      subscription: input.subscriptionId,
      subscription_details: {
        // The quantity keeps the preview's per-seat price: an omitted quantity
        // previews one seat, not the pool's paid count.
        items: [{ id: item.id, price: input.targetPriceId, quantity: item.quantity ?? 1 }],
        proration_behavior: 'always_invoice',
        // A schedule owns the cancellation behaviour; sending the flag makes
        // Stripe reject the whole preview. The completion releases the schedule
        // first, so the amount is unchanged.
        ...(scheduleIdOf(subscription) ? {} : { cancel_at_period_end: false }),
      },
    });
  }

  /**
   * The one-off Checkout Session that pays a plan upgrade's prorated
   * difference. It carries the fence the completion verifies (the live price
   * and plan the difference was computed against) and nothing here moves the
   * subscription.
   */
  private async createPlanCheckoutSession(
    input: ChangePlanInput,
    item: Stripe.SubscriptionItem,
    amountDue: number,
  ): Promise<ServiceResult<{ url: string; sessionId: string }>> {
    const periodEnd = item.current_period_end;
    if (typeof periodEnd !== 'number') {
      logError('billing.change_plan_missing_period', { subscriptionId: input.subscriptionId });
      return failure('SERVICE_UNAVAILABLE');
    }

    const priced = await ensureDeltaPrice({
      client: this.client,
      repository: this.repository,
      livemode: this.livemode,
      planKey: input.targetPlanKey,
      planName: input.planName,
      currency: input.currency,
      amount: amountDue,
      kind: 'plan',
    });
    if (isFailure(priced)) return priced;

    const orgParam = input.owner.type === 'org' ? `&org_id=${input.owner.orgId}` : '';
    // A personal change by a manager reads `/app/billing`, not the organization
    // dashboard; the scope also tells the reconciler to resolve the own row.
    const personalPath =
      input.owner.type === 'user' ? personalBillingPath(input.owner.accountType) : null;
    const scopeParam = personalPath ? '&scope=personal' : '';
    const metadata = {
      ...ownerMetadata(input.owner),
      // The target key, so the completion and the success page agree on what
      // was bought.
      [`${METADATA_PREFIX}_plan_key`]: input.targetPlanKey,
      [`${METADATA_PREFIX}_livemode`]: String(this.livemode),
      [`${METADATA_PREFIX}_plan_change`]: 'upgrade',
      [`${METADATA_PREFIX}_plan_from_key`]: input.currentPlanKey,
      [`${METADATA_PREFIX}_plan_subscription_id`]: input.subscriptionId,
      [`${METADATA_PREFIX}_plan_from_price_id`]: item.price.id,
      [`${METADATA_PREFIX}_plan_target_price_id`]: input.targetPriceId,
      [`${METADATA_PREFIX}_plan_period_end`]: new Date(periodEnd * 1000).toISOString(),
    };

    return createDeltaCheckoutSession({
      client: this.client,
      customerId: input.customerId,
      clientReferenceId: ownerId(input.owner),
      priceId: priced.data,
      metadata,
      successUrl: `${this.siteUrl()}/billing/success?session_id={CHECKOUT_SESSION_ID}&kind=plan_change&plan_id=${encodeURIComponent(
        input.targetPlanKey,
      )}${orgParam}${scopeParam}`,
      cancelUrl: `${this.siteUrl()}${personalPath ?? billingPath(input.owner.accountType)}?checkout=canceled`,
      // The change-plan request carries no locale; the app's default is Polish,
      // as it is for every provider call that does not receive one.
      locale: 'pl',
      idempotencyKey: input.idempotencyKey,
      // The key is deterministic (subscription, target, period end), so the
      // Session needs no 30-minute expiry: Stripe's 24-hour default keeps a
      // replay of that key sending identical parameters.
      expiresAt: null,
    });
  }

  /**
   * The live subscription and its single item. The MVP bills one item per
   * subscription (D4); a second item, or a subscription that belongs to another
   * customer, is a shape the local model cannot represent, so every caller
   * fails closed before any provider write.
   */
  private async resolveSingleItemSubscription(
    subscriptionId: string,
    customerId: string,
    multiItemEvent: 'billing.change_plan_multi_item' | 'billing.change_quantity_multi_item',
  ): Promise<ServiceResult<{ subscription: Stripe.Subscription; item: Stripe.SubscriptionItem }>> {
    const owned = await this.subscriptionOwnedBy(subscriptionId, customerId);
    if (isFailure(owned)) return owned;
    const subscription = owned.data;

    const item = subscription.items.data.at(0);
    if (!item || subscription.items.data.length !== 1) {
      logError(multiItemEvent, {
        subscriptionId,
        itemCount: subscription.items.data.length,
      });
      return failure('SERVICE_UNAVAILABLE');
    }

    return success({ subscription, item });
  }

  /**
   * The live subscription, its single plan item and the plan Stripe actually
   * bills. The preview and the confirmed change validate the same three
   * things: ownership, one item, and the current plan matching the caller's
   * expectation. `alreadyTarget` says Stripe bills the target already.
   */
  private async resolveLivePlanItem(
    subscriptionId: string,
    customerId: string,
    currentPlanKey: string,
    targetPriceId: string,
  ): Promise<
    ServiceResult<{
      subscription: Stripe.Subscription;
      item: Stripe.SubscriptionItem;
      livePriceId: string;
      alreadyTarget: boolean;
    }>
  > {
    const single = await this.resolveSingleItemSubscription(
      subscriptionId,
      customerId,
      'billing.change_plan_multi_item',
    );
    if (isFailure(single)) return single;
    const { subscription, item } = single.data;

    const livePriceId = item.price.id;
    if (livePriceId === targetPriceId) {
      return success({ subscription, item, livePriceId, alreadyTarget: true });
    }

    // The live price must still be the plan the caller thinks it is.
    const currentPrice = await this.repository.findPriceById(livePriceId, this.livemode);
    if (isFailure(currentPrice)) return currentPrice;
    const livePlanKey = await this.planKeyForLivePrice(
      livePriceId,
      currentPrice.data,
      subscription,
    );
    if (livePlanKey !== currentPlanKey) {
      logError('billing.subscription_plan_mismatch', {
        subscriptionId,
        expected: currentPlanKey,
        actual: livePlanKey,
      });
      return failure('CONFLICT');
    }

    return success({ subscription, item, livePriceId, alreadyTarget: false });
  }

  /**
   * Read-only preview of the change `changePlan` would apply (#662 Q7).
   *
   * An upgrade previews the same item and `always_invoice` proration through
   * `invoices.createPreview` — with **no** `billing_cycle_anchor`, so the period
   * is kept and only the remaining days' difference is due — so Stripe computes
   * the amount due today. A downgrade schedules at the period end and charges
   * nothing today, so it makes no invoice call. Nothing is written here.
   */
  async previewChange(input: PreviewChangeInput): Promise<ServiceResult<ChangePlanPreview>> {
    try {
      const live = await this.resolveLivePlanItem(
        input.subscriptionId,
        input.customerId,
        input.currentPlanKey,
        input.targetPriceId,
      );
      if (isFailure(live)) return live;
      const { subscription, item, alreadyTarget } = live.data;

      const currency = subscription.currency.toUpperCase();
      const scheduleId = scheduleIdOf(subscription);
      const replacesPendingPlanKey = scheduleId ? input.pendingPlanKey : null;

      // A stale mirror may still name the plan Stripe already bills; that
      // change is already effective and costs nothing.
      if (alreadyTarget) {
        return success({
          direction: input.direction,
          currentPlanKey: input.currentPlanKey,
          targetPlanKey: input.targetPlanKey,
          amountDue: 0,
          currency,
          effectiveAt: this.now().toISOString(),
          resumesAtPeriodEnd: input.resume,
          replacesPendingPlanKey: null,
          blockedBySchedule: false,
        });
      }

      if (input.direction === 'downgrade') {
        const end = item.current_period_end;
        if (typeof end !== 'number') {
          logError('billing.change_plan_missing_period', {
            subscriptionId: input.subscriptionId,
          });
          return failure('SERVICE_UNAVAILABLE');
        }

        return success({
          direction: 'downgrade',
          currentPlanKey: input.currentPlanKey,
          targetPlanKey: input.targetPlanKey,
          amountDue: 0,
          currency,
          effectiveAt: new Date(end * 1000).toISOString(),
          resumesAtPeriodEnd: input.resume,
          replacesPendingPlanKey,
          blockedBySchedule: false,
        });
      }

      let invoice: Stripe.Invoice;
      try {
        invoice = await this.createDifferencePreview(input, subscription, item);
      } catch (error) {
        if (scheduleId && isScheduleCancellationRefusal(error)) {
          const end = typeof item.current_period_end === 'number' ? item.current_period_end : null;
          logWarn('billing.preview_blocked_by_schedule', {
            subscriptionId: input.subscriptionId,
            scheduleId,
          });
          return success({
            direction: 'upgrade',
            currentPlanKey: input.currentPlanKey,
            targetPlanKey: input.targetPlanKey,
            amountDue: 0,
            currency,
            effectiveAt:
              end === null ? this.now().toISOString() : new Date(end * 1000).toISOString(),
            resumesAtPeriodEnd: input.resume,
            replacesPendingPlanKey,
            blockedBySchedule: true,
          });
        }
        return stripeFailure(error);
      }

      const effectiveAt = targetLineStart(invoice, input.targetPriceId);
      if (!effectiveAt) {
        logError('billing.preview_effective_date_missing', {
          subscriptionId: input.subscriptionId,
        });
        return failure('SERVICE_UNAVAILABLE');
      }

      return success({
        direction: 'upgrade',
        currentPlanKey: input.currentPlanKey,
        targetPlanKey: input.targetPlanKey,
        amountDue: invoice.amount_due,
        currency: invoice.currency.toUpperCase(),
        effectiveAt,
        resumesAtPeriodEnd: input.resume,
        replacesPendingPlanKey,
        blockedBySchedule: false,
      });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /**
   * Read-only preview of a paid seat-count change (#1511 PR4). An increase
   * answers the provider's prorated amount due today (`always_invoice`); a
   * decrease answers `0` and the item's `current_period_end`, because the
   * higher count stays until the renewal and nothing is refunded or credited.
   * Nothing is written here.
   */
  async previewQuantity(input: PreviewQuantityInput): Promise<ServiceResult<ChangePlanPreview>> {
    try {
      const live = await this.resolveLivePoolItem(input);
      if (isFailure(live)) return live;
      const { subscription, item, quantity } = live.data;
      const currency = subscription.currency.toUpperCase();
      const now = this.now().toISOString();

      if (quantity === input.targetQuantity) {
        return poolPreview({
          direction: 'upgrade',
          currentPlanKey: input.planKey,
          targetPlanKey: input.planKey,
          amountDue: 0,
          currency,
          effectiveAt: now,
          targetQuantity: input.targetQuantity,
        });
      }

      if (input.targetQuantity < quantity) {
        const end = item.current_period_end;
        if (typeof end !== 'number') {
          logError('billing.change_quantity_missing_period', {
            subscriptionId: input.subscriptionId,
          });
          return failure('SERVICE_UNAVAILABLE');
        }
        return poolPreview({
          direction: 'downgrade',
          currentPlanKey: input.planKey,
          targetPlanKey: input.planKey,
          amountDue: 0,
          currency,
          effectiveAt: new Date(end * 1000).toISOString(),
          targetQuantity: input.targetQuantity,
        });
      }

      const amountDue = await this.previewTargetInvoice({
        customerId: input.customerId,
        subscriptionId: input.subscriptionId,
        itemId: item.id,
        quantity: input.targetQuantity,
      });
      return poolPreview({
        direction: 'upgrade',
        currentPlanKey: input.planKey,
        targetPlanKey: input.planKey,
        amountDue,
        currency,
        effectiveAt: now,
        targetQuantity: input.targetQuantity,
      });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /**
   * The prorated amount of an increase as the provider computes it today. One
   * place, so the preview a manager confirms and the Checkout Session they pay
   * cannot describe different amounts.
   */
  private async previewTargetInvoice(input: {
    customerId: string;
    subscriptionId: string;
    itemId: string;
    quantity: number;
    /** A tier move changes the price; a count change keeps it. */
    priceId?: string;
  }): Promise<number> {
    const invoice = await this.client.invoices.createPreview({
      customer: input.customerId,
      subscription: input.subscriptionId,
      subscription_details: {
        items: [
          {
            id: input.itemId,
            ...(input.priceId === undefined ? {} : { price: input.priceId }),
            quantity: input.quantity,
          },
        ],
        proration_behavior: 'always_invoice',
      },
    });
    return invoice.amount_due;
  }

  /**
   * Start a paid seat-count change (#1511 PR4).
   *
   * An increase charges the prorated delta through hosted Checkout in
   * `mode: 'payment'` and changes nothing at the provider yet; the completion
   * path moves the item to the target with `proration_behavior: 'none'` after
   * the payment lands, so the delta is never billed twice. A pending schedule
   * stays in place until that completion, so abandoning the checkout leaves the
   * scheduled reduction exactly as it was. A decrease creates a subscription
   * schedule: the current quantity runs to `current_period_end`, the next
   * quantity starts there, and no proration is created.
   */
  async changeQuantity(input: ChangeQuantityInput): Promise<ServiceResult<ChangeQuantityResult>> {
    try {
      const live = await this.resolveLivePoolItem(input);
      if (isFailure(live)) return live;
      const { subscription, item, quantity } = live.data;

      if (input.targetQuantity === quantity) {
        // An explicit "keep this count" releases a pending reduction and lets
        // the caller clear the marker; without a schedule nothing moved, so the
        // marker is left alone (#1511 PR4 review).
        const released = await this.releaseSchedule(subscription);
        return success({ status: 'applied', releasedSchedule: released });
      }

      if (input.targetQuantity < quantity) {
        // The new reduction replaces any pending one at its next phase.
        return this.scheduleQuantityDecrease(input, subscription, item);
      }

      const amountDue = await this.previewTargetInvoice({
        customerId: input.customerId,
        subscriptionId: input.subscriptionId,
        itemId: item.id,
        quantity: input.targetQuantity,
      });

      if (amountDue < 1) {
        // A customer credit balance can cover the whole delta. Applying with
        // `always_invoice` consumes that credit; `none` would add the seats
        // without taking the money the credit was for.
        const released = await this.releaseSchedule(subscription);
        await this.client.subscriptions.update(
          input.subscriptionId,
          {
            items: [{ id: item.id, quantity: input.targetQuantity }],
            proration_behavior: 'always_invoice',
          },
          { idempotencyKey: `${input.idempotencyKey}:apply` },
        );
        return success({ status: 'applied', releasedSchedule: released });
      }

      const created = await this.createQuantityCheckoutSession(input, amountDue);
      if (isFailure(created)) return created;
      return paymentRequired(created.data);
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /**
   * Read-only preview of a licence-tier move (#1511 PR5). An upgrade answers
   * the prorated difference for the pool's seats at the target price
   * (`always_invoice`, no `billing_cycle_anchor`, so the period is kept). A
   * decrease answers `0` and the item's `current_period_end`, because the
   * current tier stays until the renewal and nothing is refunded or credited.
   * Nothing is written here.
   */
  async previewPoolTier(input: PreviewPoolTierInput): Promise<ServiceResult<ChangePlanPreview>> {
    try {
      const live = await this.resolvePoolTier(input);
      if (isFailure(live)) return live;
      const { subscription, item, quantity, alreadyTarget } = live.data;
      const currency = subscription.currency.toUpperCase();
      const now = this.now().toISOString();

      // A stale mirror may still name the tier Stripe already bills; that move
      // is already effective and costs nothing.
      if (alreadyTarget) {
        return poolPreview({
          direction: input.direction,
          currentPlanKey: input.fromPlanKey,
          targetPlanKey: input.targetPlanKey,
          amountDue: 0,
          currency,
          effectiveAt: now,
          targetQuantity: quantity,
        });
      }

      if (input.direction === 'downgrade') {
        const end = item.current_period_end;
        if (typeof end !== 'number') {
          logError('billing.change_tier_missing_period', {
            subscriptionId: input.subscriptionId,
          });
          return failure('SERVICE_UNAVAILABLE');
        }
        return poolPreview({
          direction: 'downgrade',
          currentPlanKey: input.fromPlanKey,
          targetPlanKey: input.targetPlanKey,
          amountDue: 0,
          currency,
          effectiveAt: new Date(end * 1000).toISOString(),
          targetQuantity: quantity,
        });
      }

      const invoice = await this.client.invoices.createPreview({
        customer: input.customerId,
        subscription: input.subscriptionId,
        subscription_details: {
          items: [{ id: item.id, price: input.targetPriceId, quantity }],
          proration_behavior: 'always_invoice',
        },
      });
      return poolPreview({
        direction: 'upgrade',
        currentPlanKey: input.fromPlanKey,
        targetPlanKey: input.targetPlanKey,
        amountDue: invoice.amount_due,
        currency,
        effectiveAt: targetLineStart(invoice, input.targetPriceId) ?? now,
        targetQuantity: quantity,
      });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /**
   * Start a licence-tier move of a seat pool (#1511 PR5).
   *
   * An increase charges the prorated difference for the pool's seats through
   * hosted Checkout in `mode: 'payment'` and changes nothing at the provider
   * yet; the completion path moves the item to the target price with
   * `proration_behavior: 'none'` after the payment lands. A difference below
   * Stripe's one-off minimum is applied with `always_invoice`, so a credit
   * balance can cover it.
   *
   * A decrease creates a subscription schedule: phase 1 keeps the current price
   * and quantity to `current_period_end`, phase 2 bills the target price at the
   * same quantity. No credit, no refund, no proration.
   */
  async changePoolTier(input: ChangePoolTierInput): Promise<ServiceResult<ChangePlanResult>> {
    try {
      const live = await this.resolvePoolTier(input);
      if (isFailure(live)) return live;
      const { subscription, item, quantity, alreadyTarget } = live.data;

      // A retry after the webhook already applied the target (or a stale
      // mirror) must not create a second charge.
      if (alreadyTarget) return success({ status: 'applied' });

      if (input.direction === 'downgrade') {
        return this.scheduleTierDecrease(input, subscription, item, quantity);
      }

      const amountDue = await this.previewTargetInvoice({
        customerId: input.customerId,
        subscriptionId: input.subscriptionId,
        itemId: item.id,
        quantity,
        priceId: input.targetPriceId,
      });

      if (amountDue < MIN_PLAN_DELTA_CHARGE_MINOR) {
        const released = await this.releaseSchedule(subscription);
        await this.client.subscriptions.update(
          input.subscriptionId,
          {
            items: [{ id: item.id, price: input.targetPriceId, quantity }],
            proration_behavior: 'always_invoice',
          },
          { idempotencyKey: `${input.idempotencyKey}:apply` },
        );
        return success({ status: 'applied', releasedSchedule: released });
      }

      const created = await this.createTierCheckoutSession(input, amountDue);
      if (isFailure(created)) return created;
      return paymentRequired(created.data);
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /** The live pool item and the target price a tier move fences on. */
  private async resolvePoolTier(input: ChangePoolTierSelection) {
    return this.resolveLivePoolItem({
      subscriptionId: input.subscriptionId,
      customerId: input.customerId,
      planKey: input.fromPlanKey,
      currentPriceId: input.currentPriceId,
      targetPriceId: input.targetPriceId,
    });
  }

  /**
   * The one-off Checkout Session that pays a tier move's prorated difference.
   * It carries the fence the completion verifies: the live source price and
   * plan, the target price and plan, the period end and the mirror generation.
   * It deliberately sets no `_plan_change` marker, so the completion routes to
   * the pool tier path and never to the organization plan path.
   */
  private async createTierCheckoutSession(
    input: ChangePoolTierInput,
    amountDue: number,
  ): Promise<ServiceResult<{ url: string; sessionId: string }>> {
    return this.payPoolDelta({
      owner: input.owner,
      customerId: input.customerId,
      planKey: input.targetPlanKey,
      planName: input.targetPlanName,
      currency: input.currency,
      amount: amountDue,
      kind: 'tier',
      locale: input.locale,
      idempotencyKey: input.idempotencyKey,
      metadata: {
        ...ownerMetadata(input.owner),
        [`${METADATA_PREFIX}_plan_key`]: input.targetPlanKey,
        [`${METADATA_PREFIX}_livemode`]: String(this.livemode),
        [`${METADATA_PREFIX}_seat_pool_tier`]: 'increase',
        [`${METADATA_PREFIX}_seat_pool_id`]: input.poolId,
        [`${METADATA_PREFIX}_seat_pool_subscription_id`]: input.subscriptionId,
        [`${METADATA_PREFIX}_seat_pool_from_plan_key`]: input.fromPlanKey,
        [`${METADATA_PREFIX}_seat_pool_target_plan_key`]: input.targetPlanKey,
        [`${METADATA_PREFIX}_seat_pool_from_price_id`]: input.currentPriceId,
        [`${METADATA_PREFIX}_seat_pool_target_price_id`]: input.targetPriceId,
        [`${METADATA_PREFIX}_seat_pool_period_end`]: input.currentPeriodEnd ?? '',
        [`${METADATA_PREFIX}_seat_pool_generation`]: String(input.snapshotGeneration),
      },
    });
  }

  /**
   * The tier decrease: phase 1 keeps the current price and quantity until the
   * item's period end, phase 2 bills the target price at the same quantity. The
   * quantity never changes, so this is a price schedule, not a count change.
   */
  private async scheduleTierDecrease(
    input: ChangePoolTierInput,
    subscription: Stripe.Subscription,
    item: Stripe.SubscriptionItem,
    quantity: number,
  ): Promise<ServiceResult<ChangePlanResult>> {
    return this.schedulePoolChange({
      scope: 'tier',
      subscriptionId: input.subscriptionId,
      idempotencyKey: input.idempotencyKey,
      subscription,
      item,
      currentQuantity: quantity,
      targetQuantity: quantity,
      targetPriceId: input.targetPriceId,
    });
  }

  /**
   * The one-off Checkout Session that pays a pool delta: a seat-count increase
   * and a tier increase share the Price machinery, the seats return URLs and the
   * expiry. Only the metadata, the plan and the kind differ.
   */
  private async payPoolDelta(input: {
    owner: PaymentOwner;
    customerId: string;
    planKey: string;
    planName: string;
    currency: string;
    amount: number;
    kind: DeltaKind;
    locale: BillingLocale | undefined;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<ServiceResult<{ url: string; sessionId: string }>> {
    const priced = await ensureDeltaPrice({
      client: this.client,
      repository: this.repository,
      livemode: this.livemode,
      planKey: input.planKey,
      planName: input.planName,
      currency: input.currency,
      amount: input.amount,
      kind: input.kind,
    });
    if (isFailure(priced)) return priced;

    const orgParam = input.owner.type === 'org' ? `&org_id=${input.owner.orgId}` : '';
    return createDeltaCheckoutSession({
      client: this.client,
      customerId: input.customerId,
      clientReferenceId: ownerId(input.owner),
      priceId: priced.data,
      metadata: input.metadata,
      successUrl: `${this.siteUrl()}/manage/seats?session_id={CHECKOUT_SESSION_ID}${orgParam}`,
      cancelUrl: `${this.siteUrl()}/manage/seats?checkout=canceled${orgParam}`,
      locale: input.locale === 'en' ? 'en' : 'pl',
      idempotencyKey: input.idempotencyKey,
      expiresAt: checkoutExpiresAt(this.now().getTime()),
    });
  }

  /**
   * The phase schedule a pool decrease creates: the current state runs to the
   * item's period end, then the target starts there. A count change keeps the
   * price, a tier change keeps the count; both charge no proration.
   */
  private async schedulePoolChange(input: {
    scope: 'quantity' | 'tier';
    subscriptionId: string;
    idempotencyKey: string;
    subscription: Stripe.Subscription;
    item: Stripe.SubscriptionItem;
    currentQuantity: number;
    targetQuantity: number;
    targetPriceId: string;
  }): Promise<ServiceResult<ChangePlanResult>> {
    const start = input.item.current_period_start;
    const end = input.item.current_period_end;
    if (typeof start !== 'number' || typeof end !== 'number') {
      logError(`billing.change_${input.scope}_missing_period`, {
        subscriptionId: input.subscriptionId,
      });
      return failure('SERVICE_UNAVAILABLE');
    }

    // The new schedule replaces any pending one at its next phase.
    await this.releaseSchedule(input.subscription);

    const schedule = await this.createSchedule({
      subscriptionId: input.subscriptionId,
      idempotencyKey: input.idempotencyKey,
    });

    await this.client.subscriptionSchedules.update(
      schedule.id,
      {
        end_behavior: 'release',
        phases: schedulePhases({
          start,
          end,
          current: { priceId: input.item.price.id, quantity: input.currentQuantity },
          target: { priceId: input.targetPriceId, quantity: input.targetQuantity },
          // Phases replace the phase object, so the owner metadata is carried
          // into both instead of letting Stripe unset it on the active one.
          metadata: input.subscription.metadata,
          prorationBehavior: 'none',
        }),
      },
      { idempotencyKey: `${input.idempotencyKey}:phases:${schedule.id}` },
    );

    return success({
      status: 'scheduled',
      effectiveAt: new Date(end * 1000).toISOString(),
    });
  }

  /**
   * The one-off Checkout Session that pays the prorated delta of an increase.
   * One Price per (kind, plan, amount) is reused through a deterministic lookup
   * key; the shared machinery in `stripe-delta` owns the Price and the Session,
   * and nothing here moves the subscription quantity.
   */
  private async createQuantityCheckoutSession(
    input: ChangeQuantityInput,
    amountDue: number,
  ): Promise<ServiceResult<{ url: string; sessionId: string }>> {
    const delta = input.targetQuantity - input.currentQuantity;
    return this.payPoolDelta({
      owner: input.owner,
      customerId: input.customerId,
      planKey: input.planKey,
      planName: input.planName,
      currency: input.currency,
      amount: amountDue,
      kind: 'seat',
      locale: input.locale,
      idempotencyKey: input.idempotencyKey,
      metadata: {
        ...ownerMetadata(input.owner),
        [`${METADATA_PREFIX}_plan_key`]: input.planKey,
        [`${METADATA_PREFIX}_livemode`]: String(this.livemode),
        [`${METADATA_PREFIX}_seat_pool_quantity`]: 'increase',
        [`${METADATA_PREFIX}_seat_pool_id`]: input.poolId,
        [`${METADATA_PREFIX}_seat_pool_subscription_id`]: input.subscriptionId,
        [`${METADATA_PREFIX}_seat_pool_target_quantity`]: String(input.targetQuantity),
        [`${METADATA_PREFIX}_seat_pool_generation`]: String(input.snapshotGeneration),
        [`${METADATA_PREFIX}_seat_pool_delta`]: String(delta),
      },
    });
  }

  /**
   * The reduction: a schedule keeps the current quantity until the item's
   * period end, then bills the target. Phases replace the subscription's
   * metadata too, so the owner markers are carried into both of them.
   */
  private async scheduleQuantityDecrease(
    input: ChangeQuantityInput,
    subscription: Stripe.Subscription,
    item: Stripe.SubscriptionItem,
  ): Promise<ServiceResult<ChangeQuantityResult>> {
    // Phase 1 bills the count the provider bills now, not the mirror's copy: a
    // webhook may already have moved the item before this schedule is built.
    const currentQuantity =
      typeof item.quantity === 'number' ? item.quantity : input.currentQuantity;

    return this.schedulePoolChange({
      scope: 'quantity',
      subscriptionId: input.subscriptionId,
      idempotencyKey: input.idempotencyKey,
      subscription,
      item,
      currentQuantity,
      targetQuantity: input.targetQuantity,
      targetPriceId: item.price.id,
    });
  }

  /**
   * The live subscription and the one item a seat-count change may move. The
   * price and the plan must still be the pool's own: a provider-side price
   * change, or a schedule that would overwrite the quantity at its next phase,
   * means the local model cannot describe this subscription.
   */
  private async resolveLivePoolItem(input: {
    subscriptionId: string;
    customerId: string;
    planKey: string;
    currentPriceId: string;
    /** A tier move also reaches the price the pool should move to. */
    targetPriceId?: string;
  }): Promise<
    ServiceResult<{
      subscription: Stripe.Subscription;
      item: Stripe.SubscriptionItem;
      quantity: number;
      alreadyTarget: boolean;
    }>
  > {
    const { subscriptionId, customerId, planKey, currentPriceId, targetPriceId } = input;
    const single = await this.resolveSingleItemSubscription(
      subscriptionId,
      customerId,
      'billing.change_quantity_multi_item',
    );
    if (isFailure(single)) return single;
    const { subscription, item } = single.data;

    // A licensed seat item always carries a quantity; a metered price has none
    // and is not a seat pool.
    const quantity = item.quantity;
    if (quantity === undefined) {
      logError('billing.pool_quantity_missing', { subscriptionId });
      return failure('SERVICE_UNAVAILABLE');
    }

    // A pending reduction is a schedule this change releases (or replaces), so
    // a scheduled pool is a valid starting point; only a cancelling one is not.

    // An increase bills seats that vanish at the period end; refuse the change
    // and let the manager reactivate first (#1511 PR4).
    if (subscription.cancel_at_period_end) {
      logError('billing.pool_quantity_cancelling', { subscriptionId });
      return failure('CONFLICT');
    }

    // A tier move that the provider already applied is a settled change, not a
    // second charge.
    if (targetPriceId !== undefined && item.price.id === targetPriceId) {
      return success({ subscription, item, quantity, alreadyTarget: true });
    }

    if (item.price.id !== currentPriceId) {
      logError('billing.pool_price_mismatch', {
        subscriptionId,
        expected: currentPriceId,
        actual: item.price.id,
      });
      return failure('CONFLICT');
    }

    const mapped = await this.repository.findPriceById(item.price.id, this.livemode);
    if (isFailure(mapped)) return mapped;
    const livePlanKey = await this.planKeyForLivePrice(item.price.id, mapped.data, subscription);
    if (livePlanKey !== planKey) {
      logError('billing.subscription_plan_mismatch', {
        subscriptionId,
        expected: planKey,
        actual: livePlanKey,
      });
      return failure('CONFLICT');
    }

    return success({ subscription, item, quantity, alreadyTarget: false });
  }

  /**
   * Create a schedule, reusing the deterministic idempotency key. A replay
   * inside Stripe's 24 h window can return a schedule that was subsequently
   * released (e.g. a downgrade followed by cancel); that snapshot cannot be
   * updated. Every replacement is retrieved and validated too, and the loop
   * continues under a key that includes the stale id until an active schedule
   * is confirmed.
   */
  private async createSchedule(input: {
    subscriptionId: string;
    idempotencyKey: string;
  }): Promise<Stripe.SubscriptionSchedule> {
    let created = await this.client.subscriptionSchedules.create(
      { from_subscription: input.subscriptionId },
      { idempotencyKey: `${input.idempotencyKey}:schedule` },
    );

    for (;;) {
      const live = await this.client.subscriptionSchedules.retrieve(created.id);
      if (live.status !== 'released' && live.status !== 'canceled') return live;

      created = await this.client.subscriptionSchedules.create(
        { from_subscription: input.subscriptionId },
        { idempotencyKey: `${input.idempotencyKey}:schedule:${created.id}` },
      );
    }
  }

  /**
   * Re-fetch the live subscription and assert it belongs to the customer the
   * service resolved from the authenticated owner. The item ids, customer and
   * period boundaries must come from Stripe, because the mirror may lag a
   * webhook by a few seconds.
   */
  private async subscriptionOwnedBy(
    subscriptionId: string,
    customerId: string,
  ): Promise<ServiceResult<Stripe.Subscription>> {
    const subscription = await this.client.subscriptions.retrieve(subscriptionId);
    const liveCustomerId = idOf(subscription.customer);
    if (!liveCustomerId || liveCustomerId !== customerId) {
      logError('billing.subscription_owner_mismatch', { subscriptionId });
      return failure('FORBIDDEN');
    }
    return success(subscription);
  }

  async cancelAtPeriodEnd(
    input: CancelAtPeriodEndInput,
  ): Promise<ServiceResult<{ cancelAtPeriodEnd: boolean; releasedSchedule: boolean }>> {
    try {
      const owned = await this.subscriptionOwnedBy(input.subscriptionId, input.customerId);
      if (isFailure(owned)) return owned;

      // A scheduled downgrade must not keep its own phase-level cancel flag;
      // release it first so cancel/reactivate has one authoritative source.
      const releasedSchedule = await this.releaseSchedule(owned.data);

      const updated = await this.client.subscriptions.update(input.subscriptionId, {
        cancel_at_period_end: input.cancel,
      });

      // Return Stripe's authoritative value, not the requested one.
      return success({
        cancelAtPeriodEnd: updated.cancel_at_period_end,
        releasedSchedule,
      });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  async releaseScheduledPlan(
    input: ReleaseScheduledPlanInput,
  ): Promise<ServiceResult<ReleaseScheduledPlanResult>> {
    try {
      const owned = await this.subscriptionOwnedBy(input.subscriptionId, input.customerId);
      if (isFailure(owned)) return owned;
      const subscription = owned.data;

      // The mirror may lag a webhook. If a scheduled phase already applied,
      // releasing the remaining schedule would tell the user they kept the old
      // plan while Stripe charges the new one; fail closed instead.
      const livePriceId = subscription.items.data.at(0)?.price.id;
      if (!livePriceId) {
        logError('billing.release_scheduled_plan_missing_price', {
          subscriptionId: input.subscriptionId,
        });
        return failure('SERVICE_UNAVAILABLE');
      }

      const livePrice = await this.repository.findPriceById(livePriceId, this.livemode);
      if (isFailure(livePrice)) return livePrice;
      const livePlanKey = await this.planKeyForLivePrice(livePriceId, livePrice.data, subscription);
      if (livePlanKey !== input.currentPlanKey) {
        logError('billing.subscription_plan_mismatch', {
          subscriptionId: input.subscriptionId,
          expected: input.currentPlanKey,
          actual: livePlanKey,
        });
        return failure('CONFLICT');
      }

      const released = await this.releaseSchedule(subscription);
      return success({ released });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /**
   * Release a pending seat reduction. Unlike `releaseScheduledPlan` this is not
   * a "keep my current plan" action, so it does not re-read the live price: the
   * caller only ever undoes the schedule it created for the same pool item.
   */
  async releaseQuantitySchedule(
    input: ReleaseQuantityScheduleInput,
  ): Promise<ServiceResult<ReleaseQuantityScheduleResult>> {
    try {
      const owned = await this.subscriptionOwnedBy(input.subscriptionId, input.customerId);
      if (isFailure(owned)) return owned;
      return success({ released: await this.releaseSchedule(owned.data) });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /**
   * The plan a live Price represents. The current `stripe_prices` mapping wins.
   * A Price rotated by a catalog change (amount or the tax-inclusive migration)
   * is no longer in the map, but the Price itself carries the
   * `studiq_plan_key` metadata written at creation — authoritative and immune to
   * a subscription's stale Checkout metadata after a plan change. A different
   * mapped/Price-metadata plan stays a hard mismatch.
   */
  private async planKeyForLivePrice(
    livePriceId: string,
    mapped: ListedPrice | null,
    subscription: Stripe.Subscription,
  ): Promise<string | null> {
    if (mapped) return mapped.planKey;

    // A transient provider error must reach `stripeFailure` (retryable), not be
    // reported as a plan conflict. A retrieved Price with missing/different
    // metadata stays a hard mismatch.
    const price = await this.client.prices.retrieve(livePriceId);
    const planKey = price.metadata[`${METADATA_PREFIX}_plan_key`] ?? null;
    if (planKey) {
      logWarn('billing.subscription_price_unmapped', {
        subscriptionId: subscription.id,
        priceId: livePriceId,
        planKey,
      });
    }
    return planKey;
  }

  /** Detach a pending schedule created by an earlier downgrade, if any. */
  private async releaseSchedule(subscription: Stripe.Subscription): Promise<boolean> {
    const schedule = subscription.schedule;
    const scheduleId = typeof schedule === 'string' ? schedule : schedule?.id;
    if (!scheduleId) return false;

    try {
      await this.client.subscriptionSchedules.release(scheduleId);
      return true;
    } catch (error) {
      // Two concurrent changes can both observe the same schedule; the loser
      // sees "already released". That is benign, not a failed change.
      const message =
        error instanceof Error
          ? error.message
          : isRecord(error)
            ? (readString(error, 'message') ?? '')
            : '';
      const type = isRecord(error) ? readString(error, 'type') : undefined;
      if (type === 'StripeInvalidRequestError' && /already (?:been )?released/i.test(message)) {
        logWarn('billing.schedule_already_released', { scheduleId });
        return true;
      }
      throw error;
    }
  }

  async handleWebhook(envelope: PaymentWebhookEnvelope): Promise<ServiceResult<WebhookOutcome>> {
    // A mock envelope on the Stripe driver is a wiring bug: the route only
    // builds it behind `withAuth`.
    if (envelope.kind !== 'stripe') return failure('BAD_REQUEST');

    return this.webhookService().handle(envelope.rawBody, envelope.signature);
  }

  async reconcileCheckout(
    input: ReconcileCheckoutInput,
  ): Promise<ServiceResult<ReconcileCheckoutResult>> {
    try {
      const session = await this.client.checkout.sessions.retrieve(input.sessionId);

      if (session.livemode !== this.livemode) {
        logError('billing.reconcile_livemode_mismatch', {
          sessionId: session.id,
          sessionLivemode: session.livemode,
          expectedLivemode: this.livemode,
        });
        return failure('BAD_REQUEST');
      }

      // Session ids are unguessable, but ownership is still mandatory (#662
      // §9.2): a leaked/forwarded success URL must not activate a plan.
      if (!this.checkoutBelongsTo(session, input.owner)) {
        // A user replaying a foreign/expired success URL is expected noise, not
        // an infrastructure error.
        logWarn('billing.reconcile_owner_mismatch', { sessionId: session.id });
        return failure('FORBIDDEN');
      }

      // A delayed/3DS payment is not an entitlement yet; the success page keeps
      // showing "processing" and the webhook activates it when paid.
      if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
        return success({ activated: false });
      }

      const result = await this.webhookService().reconcileCheckout(session);
      if (isFailure(result)) return result;

      return success({
        activated: result.data.activated,
        ...(result.data.kind ? { kind: result.data.kind } : {}),
        ...(result.data.refunded ? { refunded: true } : {}),
        ...(result.data.refundFailed ? { refundFailed: true } : {}),
      });
    } catch (error) {
      return stripeFailure(error);
    }
  }

  /** A Checkout Session belongs to the owner that created it server-side. */
  private checkoutBelongsTo(session: Stripe.Checkout.Session, owner: PaymentOwner): boolean {
    const metadata = session.metadata ?? {};

    if (owner.type === 'user') {
      return (
        session.client_reference_id === owner.userId &&
        metadata[`${METADATA_PREFIX}_owner_type`] === 'user' &&
        metadata[`${METADATA_PREFIX}_user_id`] === owner.userId
      );
    }

    return (
      session.client_reference_id === owner.orgId &&
      metadata[`${METADATA_PREFIX}_owner_type`] === 'org' &&
      metadata[`${METADATA_PREFIX}_org_id`] === owner.orgId
    );
  }

  /** Lazily built so the process does not need the webhook repository until needed. */
  private webhookService(): StripeWebhookService {
    this.webhooks ??= wrapService(
      new StripeWebhookService({
        client: this.client,
        webhookSecret: this.webhookSecret,
        livemode: this.livemode,
        now: this.now,
      }),
      'stripe-webhook.service',
    );

    return this.webhooks;
  }

  /** Reuse the owner's customer mapping or create one in Stripe. */
  private async ensureCustomer(owner: PaymentOwner): Promise<ServiceResult<CustomerMapping>> {
    const existing = await this.repository.findCustomer(owner, this.livemode);
    if (isFailure(existing)) return existing;
    if (existing.data) return success(existing.data);

    const details = await this.repository.getCustomerDetails(owner);
    if (isFailure(details)) return details;

    try {
      // No persistent idempotency key here: Stripe replays a key for at least
      // 24 h *even if the customer was deleted*, which would break a re-checkout
      // after a stale mapping is removed. `insertCustomer` already resolves
      // concurrent creates through its unique index; the loser may leave an
      // orphan customer, which is preferable to a poisoned key.
      const customer = await this.client.customers.create(this.customerParams(owner, details.data));
      return this.repository.insertCustomer(owner, customer.id, this.livemode);
    } catch (error) {
      return stripeFailure(error);
    }
  }

  private customerParams(
    owner: PaymentOwner,
    details: CustomerDetails,
  ): Stripe.CustomerCreateParams {
    return {
      email: details.email,
      name: details.name,
      metadata: ownerMetadata(owner),
    };
  }
}
