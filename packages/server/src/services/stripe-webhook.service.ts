// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { SALES_CHANNEL_SEAT_POOL } from '@studiq/authz';
import { AppError } from '@studiq/server/lib/errors';
import { error as logError, log, warn as logWarn } from '@studiq/server/lib/log';
import { isRecord, readString } from '@studiq/server/lib/record';
import type { WebhookOutcome } from '@studiq/server/lib/payment/payment-gateway';
import { STRIPE_API_VERSION, type StripeClient } from '@studiq/server/lib/payment/stripe-client';
import {
  planChangeApplyIdempotencyKey,
  poolTierApplyIdempotencyKey,
  quantityApplyIdempotencyKey,
} from '@studiq/server/lib/payment/checkout-timing';
import { refundDeltaPayment } from '@studiq/server/lib/payment/stripe-delta';
import {
  type SeatPoolQuantityRepository,
  seatPoolQuantityRepository,
} from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import type { CatalogPlan } from '@studiq/server/lib/payment/stripe-repository';
import {
  type CustomerRow,
  type StripeWebhookRepository,
  type SubscriptionMirror,
  type SubscriptionSyncResult,
  type SubscriptionUpsert,
  stripeWebhookRepository,
} from '@studiq/server/lib/payment/stripe-webhook.repository';
import { failure, isFailure, success, type ServiceResult } from '@studiq/server/lib/service-result';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import {
  type EntitlementApplyOutcome,
  type EntitlementFence,
  type EntitlementOwner,
  type EntitlementService,
  entitlementService,
} from '@studiq/server/services/entitlement.service';

/**
 * Stripe webhook handling (#662 §6).
 *
 * Contract:
 *
 * 1. verify the raw body against `stripe-signature` — never `req.json()` first;
 * 2. reject a `livemode` that disagrees with the configured key;
 * 3. claim `event.id` in `stripe_webhook_events` before any side effect;
 * 4. re-fetch the subscription and apply its **current** snapshot, so an
 *    out-of-order delivery can never regress a plan;
 * 5. `invoice.paid` is the only writer of Stripe `payments` rows.
 *
 * Everything the handler writes is absolute (`plan = X`, `status = Y`) and the
 * invoice id is unique, so even a retry that slips past the event table cannot
 * double-write.
 */

const METADATA_OWNER_TYPE = 'studiq_owner_type';
const METADATA_USER_ID = 'studiq_user_id';
const METADATA_ORG_ID = 'studiq_org_id';
const METADATA_PLAN_KEY = 'studiq_plan_key';
const METADATA_SEAT_POOL = 'studiq_seat_pool';
const METADATA_SEAT_POOL_QUANTITY = 'studiq_seat_pool_quantity';
const METADATA_SEAT_POOL_ID = 'studiq_seat_pool_id';
const METADATA_SEAT_POOL_SUBSCRIPTION = 'studiq_seat_pool_subscription_id';
const METADATA_SEAT_POOL_TARGET = 'studiq_seat_pool_target_quantity';
const METADATA_SEAT_POOL_GENERATION = 'studiq_seat_pool_generation';
const METADATA_SEAT_POOL_TIER = 'studiq_seat_pool_tier';
const METADATA_SEAT_POOL_FROM_PLAN = 'studiq_seat_pool_from_plan_key';
const METADATA_SEAT_POOL_TARGET_PLAN = 'studiq_seat_pool_target_plan_key';
const METADATA_SEAT_POOL_FROM_PRICE = 'studiq_seat_pool_from_price_id';
const METADATA_SEAT_POOL_TARGET_PRICE = 'studiq_seat_pool_target_price_id';
const METADATA_SEAT_POOL_PERIOD_END = 'studiq_seat_pool_period_end';
const METADATA_PLAN_CHANGE = 'studiq_plan_change';
const METADATA_PLAN_FROM_KEY = 'studiq_plan_from_key';
const METADATA_PLAN_SUBSCRIPTION = 'studiq_plan_subscription_id';
const METADATA_PLAN_FROM_PRICE = 'studiq_plan_from_price_id';
const METADATA_PLAN_TARGET_PRICE = 'studiq_plan_target_price_id';
const METADATA_PLAN_PERIOD_END = 'studiq_plan_period_end';

const ENTITLED_STATUSES = new Set(['active', 'trialing', 'past_due']);
const DOWNGRADE_STATUSES = new Set(['unpaid', 'canceled', 'incomplete_expired', 'paused']);
const DUPLICATE_GUARD_STATUSES = new Set(['active', 'trialing', 'past_due']);

/**
 * A plan-change claim older than this is abandoned: its delivery crashed
 * between taking the claim and releasing it in its `finally`. The stale window
 * is the only recovery path, so it must outlast the longest provider call in
 * the claimed section (a subscription update and one fresh read).
 */
const PLAN_CHANGE_CLAIM_STALE_MS = 10 * 60 * 1000;

/**
 * Bounded mirror CAS attempts for one delivery. A three-way Stripe delivery
 * race moves the generation twice in the same second; three attempts let the
 * latest snapshot land without a 500, while a longer race still hands off to
 * Stripe's retry.
 */
const MIRROR_WRITE_ATTEMPTS = ['first', 'second', 'last'] as const;

export interface StripeWebhookServiceOptions {
  client: StripeClient;
  webhookSecret: string;
  livemode: boolean;
  repository?: StripeWebhookRepository;
  entitlements?: Pick<EntitlementService, 'applyPlanFenced' | 'downgradeToFreeFenced'>;
  /** The fenced pool write a paid seat increase applies (#1511 PR4). */
  quantities?: Pick<
    SeatPoolQuantityRepository,
    | 'applyQuantity'
    | 'clearPendingQuantityIfApplied'
    | 'setPendingQuantity'
    | 'applySeatPoolTier'
    | 'setPendingPlanKey'
    | 'clearPendingPlanKeyIfApplied'
  >;
  now?: () => Date;
}

interface ResolvedOwner {
  owner: EntitlementOwner;
  purchaserUserId: string | null;
}

interface ResolvedPlan {
  plan: CatalogPlan;
  priceId: string;
}

/** One delivery's mirror write, shared by checkout, subscription and invoice. */
interface SubscriptionSyncInput {
  /** `null` for the authenticated reconcile path (no event row). */
  eventId: string | null;
  /** Event timestamp, or the mirror's freshness value for reconcile. */
  eventCreated: number;
  claimToken: string | null;
  subscription: Stripe.Subscription;
  owner: ResolvedOwner;
  resolved: ResolvedPlan;
  mirror?: SubscriptionMirror | null;
  /** Generation read before the provider snapshot was retrieved. */
  expectedGeneration: number;
  checkoutSessionId: string | null;
  applyEntitlement: boolean;
  forceDowngrade?: boolean;
}

/** The snapshot and fence one delivery writes to the subscription mirror. */
interface MirrorWriteInput {
  eventId: string | null;
  subscription: Stripe.Subscription;
  owner: ResolvedOwner;
  billingCustomerId: string;
  planKey: string;
  priceId: string;
  checkoutSessionId: string | null;
  mirror: SubscriptionMirror | null;
  expectedGeneration: number;
  eventCreated: number;
  licencePoolId: string | null;
  quantity: number;
  duplicate: { event: string; context: Record<string, string> };
}

/** The two paid changes that share one completion (#1610, #1511 PR5). */
type PaidChangeScope = 'plan_change' | 'pool_tier';

/** The fence and target a paid change session carries. */
interface PaidChangeMetadata {
  subscriptionId: string;
  fromPriceId: string;
  targetPriceId: string;
  fromKey: string;
  targetKey: string;
  /** ISO period end the difference was computed against. */
  periodEnd: string | undefined;
}

/** The delivery fields every paid change completion reads. */
interface PaidChangeInput {
  eventId: string | null;
  eventCreated: number | null;
  claimToken: string | null;
  owner: ResolvedOwner;
}

/**
 * What `completePaidChange` needs from each caller: the fence it verifies and
 * the local write that runs once the provider bills the target. The shared body
 * owns the money order, so the two flows cannot drift apart.
 */
interface PaidChangeCompletion {
  scope: PaidChangeScope;
  session: Stripe.Checkout.Session;
  input: PaidChangeInput;
  metadata: PaidChangeMetadata;
  /** The purchase-history row: its plan key and owner rule. */
  payment: { planKey: string; ownerType: 'org' | 'either' };
  applyLocal: (input: {
    subscription: Stripe.Subscription;
    mirror: SubscriptionMirror;
    eventCreated: number;
    releasedSchedule: boolean;
  }) => Promise<DispatchResult>;
}

interface DispatchResult {
  ignored: boolean;
  /**
   * A newer event already owns the subscription mirror. The mirror/entitlement
   * writes were skipped, but non-mirror side effects (e.g. the `payments` row
   * for `invoice.paid`) must still happen.
   */
  stale?: boolean;
  /** True only when this call actually applied a plan entitlement. */
  entitlementApplied?: boolean;
  /** True when this call wrote the seat pool and its mirror (or found both current). */
  poolApplied?: boolean;
  /** True when this call moved the subscription to the paid plan target. */
  planApplied?: boolean;
  /**
   * The catalog gate refused the pool (inactive plan, not a licence), so the
   * pool was not touched. A paid invoice must still record its payment.
   */
  poolRefused?: boolean;
  /**
   * A paid seat increase could not be applied and its payment was refunded.
   * The caller surfaces a clear failure instead of a completed change.
   */
  refunded?: boolean;
  /**
   * A paid seat increase could not be applied, and the refund did not go
   * through either: the customer holds a charge for seats that were not added.
   */
  refundFailed?: boolean;
}

function objectId(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

function secondsToIso(value: number | null | undefined): string | null {
  return typeof value === 'number' ? new Date(value * 1000).toISOString() : null;
}

/** Period dates live on `subscription.items.data[]` since API 2025-03-31.basil. */
function periodDates(subscription: Stripe.Subscription): {
  start: string | null;
  end: string | null;
} {
  const items = dbRows(subscription.items.data);
  const starts = items
    .map((item) => item.current_period_start)
    .filter((value): value is number => typeof value === 'number');
  const ends = items
    .map((item) => item.current_period_end)
    .filter((value): value is number => typeof value === 'number');

  return {
    start: secondsToIso(starts.length > 0 ? Math.min(...starts) : null),
    end: secondsToIso(ends.length > 0 ? Math.max(...ends) : null),
  };
}

function firstPriceId(subscription: Stripe.Subscription): string | null {
  return dbRows(subscription.items.data).at(0)?.price.id ?? null;
}

/** The single line item's paid seat count; a plan subscription is one. */
function firstQuantity(subscription: Stripe.Subscription): number {
  const quantity = dbRows(subscription.items.data).at(0)?.quantity;
  return typeof quantity === 'number' && quantity > 0 ? quantity : 1;
}

/**
 * The provider fields one mirror write carries. A conflict retries only while
 * this key still matches a fresh provider read, so a snapshot taken before a
 * cancellation or price change can never overwrite the newer state.
 */
function mirrorSnapshotKey(subscription: Stripe.Subscription): string {
  const period = periodDates(subscription);
  return JSON.stringify({
    status: subscription.status,
    customer: objectId(subscription.customer),
    priceId: firstPriceId(subscription),
    quantity: firstQuantity(subscription),
    periodStart: period.start,
    periodEnd: period.end,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    cancelAt: subscription.cancel_at,
    canceledAt: subscription.canceled_at,
  });
}

const MIRROR_SNAPSHOT_FIELDS = [
  'stripeSubscriptionId',
  'billingCustomerId',
  'userId',
  'organizationId',
  'purchaserUserId',
  'planKey',
  'priceId',
  'status',
  'currentPeriodStart',
  'currentPeriodEnd',
  'cancelAtPeriodEnd',
  'cancelAt',
  'canceledAt',
  'licencePoolId',
  'quantity',
  'livemode',
] as const;

/** Whether another delivery already persisted this exact snapshot and event time. */
function mirrorReflectsSnapshot(
  mirror: SubscriptionMirror,
  input: Omit<SubscriptionUpsert, 'expectedGeneration'>,
): boolean {
  return (
    MIRROR_SNAPSHOT_FIELDS.every((field) => mirror[field] === input[field]) &&
    mirror.lastEventCreated >= input.eventCreated
  );
}

/** A pool Checkout Session carries our marker; a plan session does not. */
function isSeatPoolMetadata(metadata: Stripe.Metadata | null | undefined): boolean {
  return metadata?.[METADATA_SEAT_POOL] === 'new';
}

/** `invoice.parent.subscription_details` replaced top-level `invoice.subscription`. */
function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const fromParent = invoice.parent?.subscription_details?.subscription;
  const parentId = objectId(fromParent);
  if (parentId) return parentId;

  for (const line of dbRows(invoice.lines.data)) {
    const subscriptionId = line.parent?.subscription_item_details?.subscription;
    if (subscriptionId) return subscriptionId;
  }

  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

/**
 * The mirror's freshness CAS lost to a concurrent writer, so this snapshot was
 * never applied. A typed signal keeps `onInvoicePaid` from absorbing an
 * unrelated throw: only this conflict is the invoice's to ignore (#1729).
 */
class MirrorSnapshotConflictError extends Error {
  constructor() {
    super('subscription snapshot conflict');
    this.name = 'MirrorSnapshotConflictError';
  }
}

function isResourceMissing(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = readString(error, 'code');
  const type = readString(error, 'type');
  return code === 'resource_missing' || type === 'StripeInvalidRequestError';
}

/*
 * Stripe types `Event.data.object` as an empty interface because the payload
 * shape depends on `event.type`. These helpers are the single boundary that
 * trusts the event type's discrimination.
 */
function checkoutSession(event: Stripe.Event): Stripe.Checkout.Session {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- stripe-node leaves data.object untyped; the event type discriminates it.
  return event.data.object as Stripe.Checkout.Session;
}

function subscriptionPayload(event: Stripe.Event): Stripe.Subscription {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- stripe-node leaves data.object untyped; the event type discriminates it.
  return event.data.object as Stripe.Subscription;
}

function invoicePayload(event: Stripe.Event): Stripe.Invoice {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- stripe-node leaves data.object untyped; the event type discriminates it.
  return event.data.object as Stripe.Invoice;
}

/**
 * Deliberately has no module-level singleton: it depends on boot-validated
 * options (Stripe client, webhook secret, livemode) and is constructed lazily
 * by `StripePaymentGateway.webhookService()`, which wraps it with `wrapService`
 * (`stripe-webhook.service`). Importing this module must not require Stripe
 * configuration; a singleton export would run that check at import time.
 */
export class StripeWebhookService {
  private readonly client: StripeClient;
  private readonly webhookSecret: string;
  private readonly livemode: boolean;
  private readonly repository: StripeWebhookRepository;
  private readonly entitlements: Pick<
    EntitlementService,
    'applyPlanFenced' | 'downgradeToFreeFenced'
  >;
  private readonly quantities: Pick<
    SeatPoolQuantityRepository,
    | 'applyQuantity'
    | 'clearPendingQuantityIfApplied'
    | 'setPendingQuantity'
    | 'applySeatPoolTier'
    | 'setPendingPlanKey'
    | 'clearPendingPlanKeyIfApplied'
  >;
  private readonly now: () => Date;

  constructor(options: StripeWebhookServiceOptions) {
    this.client = options.client;
    this.webhookSecret = options.webhookSecret;
    this.livemode = options.livemode;
    this.repository = options.repository ?? stripeWebhookRepository;
    this.entitlements = options.entitlements ?? entitlementService;
    this.quantities = options.quantities ?? seatPoolQuantityRepository;
    this.now = options.now ?? (() => new Date());
  }

  async handle(rawBody: string, signature: string | null): Promise<ServiceResult<WebhookOutcome>> {
    if (!signature) {
      logWarn('billing.webhook_signature_missing');
      return failure('BAD_REQUEST');
    }

    let event: Stripe.Event;
    try {
      // Default tolerance is 300 s on purpose (#662 §9.1): a tighter window
      // turns a slow delivery into a permanent failure.
      event = this.client.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch (error) {
      // Never log the payload or the signature: it contains customer data and a
      // replayable proof.
      logWarn('billing.webhook_signature_invalid', { message: errorMessage(error) });
      return failure('BAD_REQUEST');
    }

    if (event.livemode !== this.livemode) {
      logError('billing.webhook_livemode_mismatch', {
        eventId: event.id,
        type: event.type,
        eventLivemode: event.livemode,
        expectedLivemode: this.livemode,
      });
      return failure('BAD_REQUEST');
    }

    if (event.api_version && event.api_version !== STRIPE_API_VERSION) {
      logWarn('billing.webhook_api_version_mismatch', {
        eventId: event.id,
        type: event.type,
        apiVersion: event.api_version,
        expected: STRIPE_API_VERSION,
      });
    }

    const claim = await this.repository.claimEvent({
      id: event.id,
      type: event.type,
      livemode: event.livemode,
      apiVersion: event.api_version,
      eventCreated: event.created,
    });
    if (isFailure(claim)) return claim;

    if (claim.data.outcome === 'busy') {
      // Another delivery still owns a live processing lease. Returning 200 here
      // would let Stripe stop retrying while that worker may fail.
      logWarn('billing.webhook_processing_lease_active', {
        eventId: event.id,
        type: event.type,
      });
      return failure('SERVICE_UNAVAILABLE');
    }

    if (claim.data.outcome === 'duplicate') {
      log('billing.webhook_duplicate', { eventId: event.id, type: event.type });
      return success({ received: true, duplicate: true });
    }

    // The claim token fences completion: if another delivery reclaimed this row
    // (lease expired), the older attempt must not close it.
    const claimToken = claim.data.receivedAt ?? '';

    try {
      const result = await this.dispatch(event, claimToken);
      await this.finish(event, claimToken, result.ignored);
      return success({ received: true, ...(result.ignored ? { ignored: true } : {}) });
    } catch (error) {
      // A 5xx makes Stripe retry; `failed` lets the next attempt re-run.
      await this.markFailed(event, claimToken, errorMessage(error));
      logError('billing.webhook_failed', {
        eventId: event.id,
        type: event.type,
        message: errorMessage(error),
      });
      return failure('INTERNAL_SERVER');
    }
  }

  private async dispatch(event: Stripe.Event, claimToken: string): Promise<DispatchResult> {
    switch (event.type) {
      // A delayed payment method confirms after the session expires; the same
      // completion path applies the change once the money lands.
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        return this.onCheckoutCompleted(event, claimToken);
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        return this.onSubscriptionChanged(event, false, claimToken);
      case 'customer.subscription.deleted':
        return this.onSubscriptionChanged(event, true, claimToken);
      case 'invoice.paid':
        return this.onInvoicePaid(event, claimToken);
      case 'invoice.payment_failed':
        return this.onInvoicePaymentProblem(event, false, claimToken);
      case 'invoice.payment_action_required':
        return this.onInvoicePaymentProblem(event, true, claimToken);
      case 'checkout.session.expired': {
        const session = checkoutSession(event);
        log('billing.checkout_expired', { eventId: event.id, sessionId: session.id });
        return { ignored: true };
      }
      default:
        log('billing.webhook_ignored', { eventId: event.id, type: event.type });
        return { ignored: true };
    }
  }

  private async onCheckoutCompleted(
    event: Stripe.Event,
    claimToken: string,
  ): Promise<DispatchResult> {
    return this.activateCheckoutSession(checkoutSession(event), {
      eventId: event.id,
      eventCreated: event.created,
      claimToken,
    });
  }

  /**
   * Shared by `checkout.session.completed` and the authenticated reconcile
   * endpoint (#662 X6). It re-uses the exact same customer/subscription/plan
   * rules; only the freshness/fencing source differs.
   */
  private async activateCheckoutSession(
    session: Stripe.Checkout.Session,
    source: { eventId: string | null; eventCreated: number | null; claimToken: string | null },
  ): Promise<DispatchResult> {
    const metadataOwner = this.ownerFromMetadata(session.metadata);
    if (!metadataOwner) {
      logError('billing.owner_unresolved', {
        eventId: source.eventId,
        objectId: session.id,
        object: 'checkout.session',
      });
      // A paid plan upgrade or tier move whose owner metadata is unusable
      // bought nothing and cannot be attributed; give the money back instead of
      // dropping it.
      const paid =
        session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
      if (paid && session.metadata?.[METADATA_SEAT_POOL_TIER] === 'increase') {
        return this.refundPaidChange(session, {
          scope: 'pool_tier',
          eventId: source.eventId,
          subscriptionId: null,
          reason: 'owner_unresolved',
        });
      }
      if (paid && session.metadata?.[METADATA_PLAN_CHANGE] === 'upgrade') {
        return this.refundPaidChange(session, {
          scope: 'plan_change',
          eventId: source.eventId,
          subscriptionId: null,
          reason: 'owner_unresolved',
        });
      }
      return { ignored: true };
    }

    const customerId = objectId(session.customer);
    if (customerId) {
      const customer = await this.ensureCustomer(customerId, metadataOwner);
      if (isFailure(customer)) throw new Error('customer mapping failed');
    }

    // A seat tier move is a one-off `mode: 'payment'` session too: its money was
    // taken by the checkout, and the price update happens here, once. It is
    // dispatched before the count marker and the plan marker, because its
    // metadata carries neither `_plan_change` nor `_seat_pool_quantity`.
    if (session.metadata?.[METADATA_SEAT_POOL_TIER] === 'increase') {
      return this.completePoolTierIncrease(session, {
        eventId: source.eventId,
        eventCreated: source.eventCreated,
        claimToken: source.claimToken,
        owner: metadataOwner,
      });
    }

    // A seat increase is a one-off `mode: 'payment'` session: its money was
    // taken by the checkout, and the quantity update happens here, once.
    if (session.metadata?.[METADATA_SEAT_POOL_QUANTITY] === 'increase') {
      return this.completePoolQuantityIncrease(session, {
        eventId: source.eventId,
        owner: metadataOwner,
      });
    }

    // A plan upgrade is the same shape of one-off session and also carries no
    // `subscription`; its price update happens here, once, after the payment.
    if (session.metadata?.[METADATA_PLAN_CHANGE] === 'upgrade') {
      return this.completePlanChangeIncrease(session, {
        eventId: source.eventId,
        eventCreated: source.eventCreated,
        claimToken: source.claimToken,
        owner: metadataOwner,
      });
    }

    const subscriptionId = objectId(session.subscription);
    if (!subscriptionId) {
      log('billing.checkout_without_subscription', {
        eventId: source.eventId,
        sessionId: session.id,
      });
      return { ignored: true };
    }

    // Read the mirror *before* retrieving the subscription. Its generation is
    // the write-order tiebreaker for same-second events, and a webhook that
    // wins the race after this read makes the CAS below reject our older
    // snapshot, so reconcile can never rewind a newer plan.
    const existing = await this.repository.getSubscriptionByStripeId(subscriptionId);
    if (isFailure(existing)) throw new Error('subscription mirror read failed');
    const mirror = existing.data;
    let eventCreated = source.eventCreated;
    if (eventCreated === null) eventCreated = mirror?.lastEventCreated ?? 0;

    const subscription = await this.retrieveSubscription(subscriptionId, null);
    if (!subscription) {
      logError('billing.subscription_unresolved', {
        eventId: source.eventId,
        subscriptionId,
        object: 'checkout.session',
      });
      return { ignored: true };
    }

    const isSeatPool =
      isSeatPoolMetadata(session.metadata) || isSeatPoolMetadata(subscription.metadata);
    const paid =
      session.payment_status === 'paid' || session.payment_status === 'no_payment_required';

    if (isSeatPool) {
      // A pool is organization-owned by construction. An unpaid session must
      // not create a paid pool; the webhook retries it when Stripe reports the
      // payment, so this is an ignore, not a thrown retry.
      if (metadataOwner.owner.type !== 'org') {
        logError('billing.pool_owner_is_not_org', {
          eventId: source.eventId,
          subscriptionId,
        });
        return { ignored: true };
      }
      if (!paid) {
        log('billing.pool_checkout_unpaid', {
          eventId: source.eventId,
          sessionId: session.id,
        });
        return { ignored: true };
      }

      // Reconcile is activate-only. A cancelled subscription would revoke the
      // pool inside `syncSeatPool` and then answer "activated"; the webhook path
      // keeps that revoke, so a real cancellation still ends the licence
      // (#1511 PR3).
      if (source.eventId === null && !ENTITLED_STATUSES.has(subscription.status)) {
        log('billing.pool_reconcile_not_entitled', {
          sessionId: session.id,
          subscriptionId,
          status: subscription.status,
        });
        return { ignored: true };
      }

      return this.syncSeatPool({
        eventId: source.eventId,
        eventCreated,
        claimToken: source.claimToken,
        subscription,
        owner: metadataOwner,
        mirror,
        expectedGeneration: mirror?.snapshotGeneration ?? 0,
        checkoutSessionId: session.id,
        writePool: true,
      });
    }

    const resolved = await this.resolvePlan(subscription, session.metadata, metadataOwner);
    if (!resolved) {
      logError('billing.price_unmapped', { eventId: source.eventId, subscriptionId });
      return { ignored: true };
    }

    // A webhook may downgrade from a `canceled` checkout snapshot; reconcile is
    // **activate-only**, so a historical success URL can never wipe a newer or
    // manually comped entitlement.
    const applyEntitlement =
      paid && (source.eventId !== null || ENTITLED_STATUSES.has(subscription.status));

    const applied = await this.syncSubscription({
      eventId: source.eventId,
      eventCreated,
      claimToken: source.claimToken,
      subscription,
      owner: metadataOwner,
      resolved,
      mirror,
      expectedGeneration: mirror?.snapshotGeneration ?? 0,
      checkoutSessionId: session.id,
      applyEntitlement,
    });

    if (applied.ignored) return applied;

    // `checkout.session.completed` never writes a payments row: `invoice.paid`
    // owns the history, so the first charge is not duplicated (§6.3).
    return applied;
  }

  /**
   * The completion of a paid seat increase (#1511 PR4): the payment for the
   * prorated delta was taken by hosted Checkout, so move the subscription item
   * to the target with `proration_behavior: 'none'` (the delta is already paid;
   * a second proration would double-charge) and then write the pool and the
   * mirror in one fenced statement.
   *
   * The Checkout Session id is the mutation's identity: the return reconcile and
   * the Stripe webhook both send the same provider update and the same pool
   * write, so at most one lands. A provider update that fails after the payment
   * is refunded idempotently and the paid count is left alone.
   */
  private async completePoolQuantityIncrease(
    session: Stripe.Checkout.Session,
    input: { eventId: string | null; owner: ResolvedOwner },
  ): Promise<DispatchResult> {
    const paid =
      session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
    if (!paid) {
      log('billing.pool_quantity_checkout_unpaid', {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return { ignored: true };
    }
    if (input.owner.owner.type !== 'org') {
      logError('billing.pool_owner_is_not_org', {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return { ignored: true };
    }
    const orgId = input.owner.owner.orgId;

    const metadata = session.metadata ?? {};
    const poolId = metadata[METADATA_SEAT_POOL_ID] ?? '';
    const subscriptionId = metadata[METADATA_SEAT_POOL_SUBSCRIPTION] ?? '';
    const target = Number.parseInt(metadata[METADATA_SEAT_POOL_TARGET] ?? '', 10);
    const generation = Number.parseInt(metadata[METADATA_SEAT_POOL_GENERATION] ?? '', 10);
    if (
      !poolId ||
      !subscriptionId ||
      !Number.isInteger(target) ||
      target < 1 ||
      !Number.isInteger(generation) ||
      generation < 0
    ) {
      logError('billing.pool_quantity_metadata_invalid', {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return { ignored: true };
    }

    const mirror = await this.readMirror(subscriptionId);
    if (mirror?.organizationId !== orgId || mirror.licencePoolId !== poolId) {
      logError('billing.pool_quantity_target_mismatch', {
        eventId: input.eventId,
        sessionId: session.id,
        subscriptionId,
        poolId,
      });
      return { ignored: true };
    }

    // The payment must belong to this pool's organization customer: a session
    // that was paid by another customer cannot add this org's seats.
    const customerId = await this.verifiedSessionCustomer(session, mirror, {
      eventId: input.eventId,
      scope: 'pool_quantity',
      subscriptionId,
    });
    if (!customerId) return { ignored: true };

    // The money was taken before this handler ran, so the history row exists
    // even if the seats then fail to apply; a refund flips its status. A
    // `mode: 'payment'` session creates no subscription invoice, so
    // `invoice.paid` never records it — the completion does.
    await this.recordDeltaPayment(session, {
      eventId: input.eventId,
      owner: input.owner,
      subscriptionId,
      customerId,
      planKey: metadata[METADATA_PLAN_KEY] ?? mirror.planKey,
      ownerType: 'org',
      scope: 'pool_quantity',
    });

    let releasedSchedule = false;
    try {
      const subscription = await this.client.subscriptions.retrieve(subscriptionId);
      const item = dbRows(subscription.items.data).at(0);
      if (!item || subscription.items.data.length !== 1) {
        throw new Error('pool subscription shape changed');
      }
      // A retry that finds the target already applied only re-runs the pool
      // write below; the delta is never prorated twice.
      if (item.quantity !== target) {
        // A pending reduction must not overwrite this increase at its boundary.
        // It is released only now, after the money landed: releasing it when the
        // session was created would cancel a scheduled decrease even when the
        // manager abandons the checkout.
        releasedSchedule = await this.releaseSubscriptionSchedule(subscription);
        await this.client.subscriptions.update(
          subscriptionId,
          {
            items: [{ id: item.id, quantity: target }],
            proration_behavior: 'none',
          },
          { idempotencyKey: quantityApplyIdempotencyKey(session.id) },
        );
      }
    } catch (error) {
      // The money was taken and the seats cannot be added: refund the payment
      // instead of leaving a charge for nothing, and never write the pool. A
      // refund that fails is a different outcome — the charge stays.
      const refund = await this.refundPaidDelta(session, 'pool_quantity');
      if (refund.outcome === 'refunded') {
        if (releasedSchedule) {
          // The release took the schedule away and the update then failed, so
          // nothing will clear the marker at the renewal. A marker left behind
          // promises a reduction whose schedule is gone.
          const reset = await this.quantities.setPendingQuantity(subscriptionId, null, null);
          if (isFailure(reset)) {
            logWarn('billing.pool_pending_quantity_clear_failed', { subscriptionId });
          }
        }
        logError('billing.pool_quantity_refunded', {
          eventId: input.eventId,
          sessionId: session.id,
          subscriptionId,
          poolId,
          targetQuantity: target,
          message: errorMessage(error),
        });
        return { ignored: false, refunded: true };
      }
      logError('billing.pool_quantity_refund_failed', {
        eventId: input.eventId,
        sessionId: session.id,
        subscriptionId,
        poolId,
        paymentIntent: refund.paymentIntentId,
        message: errorMessage(error),
      });
      return { ignored: false, refundFailed: true };
    }

    let applied = await this.quantities.applyQuantity({
      poolId,
      subscriptionId,
      expectedGeneration: generation,
      quantity: target,
    });
    if (isFailure(applied)) throw new Error('seat pool quantity write failed');

    if (applied.data === 'stale') {
      applied = await this.retryQuantityAfterFenceLoss({
        eventId: input.eventId,
        sessionId: session.id,
        poolId,
        subscriptionId,
        target,
        attemptedGeneration: generation,
      });
    }

    if (applied.data === 'below_assigned') {
      logWarn('billing.pool_quantity_below_assigned', {
        eventId: input.eventId,
        sessionId: session.id,
        poolId,
        targetQuantity: target,
      });
    }

    const cleared = await this.quantities.clearPendingQuantityIfApplied(subscriptionId, target);
    if (isFailure(cleared)) {
      logWarn('billing.pool_pending_quantity_clear_failed', { subscriptionId });
    }

    if (releasedSchedule) {
      // The detached schedule was the only thing the marker described, so the
      // increase must not leave a "drops to N" notice on the page.
      const reset = await this.quantities.setPendingQuantity(subscriptionId, null, null);
      if (isFailure(reset)) {
        logWarn('billing.pool_pending_quantity_clear_failed', { subscriptionId });
      }
    }

    return { ignored: false, poolApplied: true };
  }

  /**
   * A lost generation fence at completion is not success. The provider item is
   * already at the target (this session moved it), so re-read the mirror and
   * retry once on its fresh generation. The routine doubled delivery (return
   * reconcile plus webhook) finds the mirror already at the target and needs no
   * warning; a retry that still does not land is a real failure and throws so
   * the delivery is retried.
   */
  private async retryQuantityAfterFenceLoss(input: {
    eventId: string | null;
    sessionId: string;
    poolId: string;
    subscriptionId: string;
    target: number;
    attemptedGeneration: number;
  }): Promise<{ data: 'applied' | 'stale' | 'below_assigned'; success: true }> {
    const fresh = await this.repository.getSubscriptionByStripeId(input.subscriptionId);
    if (isFailure(fresh)) throw new Error('subscription mirror read failed');

    // The other delivery already wrote the target: nothing to retry.
    if (fresh.data?.quantity === input.target) {
      return { success: true, data: 'applied' };
    }

    // A concurrent increase already landed above this session's target. Writing
    // the target down would take seats the customer now pays for, so the retry
    // reports the change as applied and leaves the higher count alone.
    if ((fresh.data?.quantity ?? 0) > input.target) {
      log('billing.pool_quantity_superseded', {
        eventId: input.eventId,
        sessionId: input.sessionId,
        subscriptionId: input.subscriptionId,
        poolId: input.poolId,
        targetQuantity: input.target,
        freshQuantity: fresh.data?.quantity,
      });
      return { success: true, data: 'applied' };
    }

    const generation = fresh.data?.snapshotGeneration;
    if (generation === undefined || generation === input.attemptedGeneration) {
      this.warnFenceLost(input, 'no_fresh_generation');
      throw new Error('seat pool quantity fence lost');
    }

    const retried = await this.quantities.applyQuantity({
      poolId: input.poolId,
      subscriptionId: input.subscriptionId,
      expectedGeneration: generation,
      quantity: input.target,
    });
    if (isFailure(retried)) throw new Error('seat pool quantity write failed');
    if (retried.data === 'stale') {
      this.warnFenceLost(input, 'retry_stale');
      throw new Error('seat pool quantity fence lost');
    }
    return { success: true, data: retried.data };
  }

  /**
   * The completion of a paid plan upgrade (#1610): the prorated difference was
   * taken by hosted Checkout, so move the subscription item to the target with
   * `proration_behavior: 'none'` (the difference is already paid; a proration
   * would double-charge) and keep the billing period, then apply the plan
   * through the same `syncSubscription` the checkout completion uses.
   *
   * The session metadata carries the fence the difference was computed
   * against: the live price and plan key at creation. A paid session whose
   * subscription no longer matches is refunded idempotently and writes nothing;
   * a session whose target is already live finishes the local write instead,
   * unless a different session applied it.
   */
  private async completePlanChangeIncrease(
    session: Stripe.Checkout.Session,
    input: PaidChangeInput,
  ): Promise<DispatchResult> {
    // The payment is checked before the metadata: a delayed-payment session that
    // is not paid bought nothing, and refunding it would report money that was
    // never taken as a failed refund.
    const paid =
      session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
    if (!paid) {
      log('billing.plan_change_checkout_unpaid', {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return { ignored: true };
    }

    const metadata = session.metadata ?? {};
    const subscriptionId = metadata[METADATA_PLAN_SUBSCRIPTION] ?? '';
    const fromPriceId = metadata[METADATA_PLAN_FROM_PRICE] ?? '';
    const targetPriceId = metadata[METADATA_PLAN_TARGET_PRICE] ?? '';
    const fromKey = metadata[METADATA_PLAN_FROM_KEY] ?? '';
    const targetKey = metadata[METADATA_PLAN_KEY] ?? '';
    if (!subscriptionId || !fromPriceId || !targetPriceId || !fromKey || !targetKey) {
      // The money is already taken, so a session whose metadata cannot name the
      // subscription, fence and target must give it back rather than vanish.
      logError('billing.plan_change_metadata_invalid', {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return this.refundPaidChange(session, {
        scope: 'plan_change',
        eventId: input.eventId,
        subscriptionId: subscriptionId || null,
        reason: 'invalid_metadata',
      });
    }

    return this.completePaidChange({
      scope: 'plan_change',
      session,
      input,
      metadata: {
        subscriptionId,
        fromPriceId,
        targetPriceId,
        fromKey,
        targetKey,
        periodEnd: metadata[METADATA_PLAN_PERIOD_END],
      },
      payment: { planKey: targetKey, ownerType: 'either' },
      applyLocal: async ({ subscription, eventCreated, releasedSchedule }) => {
        const resolved = await this.resolvePlan(subscription, subscription.metadata, input.owner);
        if (!resolved) throw new Error('plan change target unresolved');

        const freshMirrorResult = await this.repository.getSubscriptionByStripeId(subscriptionId);
        if (isFailure(freshMirrorResult)) throw new Error('subscription mirror read failed');
        const freshMirror = freshMirrorResult.data;

        const synced = await this.syncSubscription({
          eventId: input.eventId,
          eventCreated,
          claimToken: input.claimToken,
          subscription,
          owner: input.owner,
          resolved,
          mirror: freshMirror,
          expectedGeneration: freshMirror?.snapshotGeneration ?? 0,
          // The price update must not erase the session that started this
          // subscription; the mirror keeps the id it already recorded.
          checkoutSessionId: freshMirror?.checkoutSessionId ?? null,
          applyEntitlement: ENTITLED_STATUSES.has(subscription.status),
        });

        if (releasedSchedule) {
          // The detached schedule was the only thing the marker described, so
          // the upgrade must not leave a "changes to X" notice on the page.
          const cleared = await this.repository.clearPendingPlan(subscriptionId);
          if (isFailure(cleared)) {
            logWarn('billing.pending_plan_clear_failed', { subscriptionId });
          }
        }

        // A mirror write that was ignored (a duplicate guard or a newer
        // snapshot) applied no entitlement, so reconcile must not report it as
        // activated.
        return {
          ignored: false,
          planApplied: synced.entitlementApplied === true || synced.stale === true,
        };
      },
    });
  }

  /**
   * The completion of a paid seat-pool tier move (#1511 PR5): the prorated
   * difference was taken by hosted Checkout, so move the item to the target
   * price with `proration_behavior: 'none'` and rekey the pool through the
   * fenced local write. The quantity and the assignments never change.
   *
   * The session metadata carries the fence the difference was computed against:
   * the live source price and tier, the target price and tier, the period end
   * and the mirror generation. The session deliberately sets no `_plan_change`
   * marker, so it never reaches the organization plan completion.
   */
  private async completePoolTierIncrease(
    session: Stripe.Checkout.Session,
    input: PaidChangeInput,
  ): Promise<DispatchResult> {
    // The payment is checked before the metadata, exactly as the plan path does:
    // an unpaid session bought nothing, so it must not attempt a refund.
    const paid =
      session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
    if (!paid) {
      log('billing.pool_tier_checkout_unpaid', {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return { ignored: true };
    }

    const metadata = session.metadata ?? {};
    const poolId = metadata[METADATA_SEAT_POOL_ID] ?? '';
    const subscriptionId = metadata[METADATA_SEAT_POOL_SUBSCRIPTION] ?? '';
    const fromPlanKey = metadata[METADATA_SEAT_POOL_FROM_PLAN] ?? '';
    const targetPlanKey = metadata[METADATA_SEAT_POOL_TARGET_PLAN] ?? '';
    const fromPriceId = metadata[METADATA_SEAT_POOL_FROM_PRICE] ?? '';
    const targetPriceId = metadata[METADATA_SEAT_POOL_TARGET_PRICE] ?? '';
    const generation = Number.parseInt(metadata[METADATA_SEAT_POOL_GENERATION] ?? '', 10);
    if (
      !poolId ||
      !subscriptionId ||
      !fromPlanKey ||
      !targetPlanKey ||
      !fromPriceId ||
      !targetPriceId ||
      !Number.isInteger(generation) ||
      generation < 0
    ) {
      logError('billing.pool_tier_metadata_invalid', {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return this.refundPaidChange(session, {
        scope: 'pool_tier',
        eventId: input.eventId,
        subscriptionId: subscriptionId || null,
        reason: 'invalid_metadata',
      });
    }

    return this.completePaidChange({
      scope: 'pool_tier',
      session,
      input,
      metadata: {
        subscriptionId,
        fromPriceId,
        targetPriceId,
        fromKey: fromPlanKey,
        targetKey: targetPlanKey,
        periodEnd: metadata[METADATA_SEAT_POOL_PERIOD_END] || undefined,
      },
      payment: { planKey: targetPlanKey, ownerType: 'org' },
      applyLocal: async ({ subscription, mirror, releasedSchedule }) => {
        const total = firstQuantity(subscription);
        const write = (expectedGeneration: number) =>
          this.quantities.applySeatPoolTier({
            poolId,
            subscriptionId,
            expectedGeneration,
            targetPlanKey,
            targetPriceId,
            total,
          });

        let applied = await write(mirror.snapshotGeneration);
        if (isFailure(applied)) throw new Error('seat pool tier write failed');

        if (applied.data === 'stale') {
          // The provider is already at the target (this session moved it), so
          // retry once on the fresh mirror generation. A second stale is a real
          // failure and throws so the delivery is retried.
          const fresh = await this.repository.getSubscriptionByStripeId(subscriptionId);
          if (isFailure(fresh)) throw new Error('subscription mirror read failed');
          const freshGeneration = fresh.data?.snapshotGeneration;
          if (freshGeneration === undefined || freshGeneration === mirror.snapshotGeneration) {
            logWarn('billing.pool_tier_fence_lost', {
              eventId: input.eventId,
              sessionId: session.id,
              subscriptionId,
              poolId,
              phase: 'no_fresh_generation',
            });
            throw new Error('seat pool tier fence lost');
          }
          applied = await write(freshGeneration);
          if (isFailure(applied)) throw new Error('seat pool tier write failed');
          if (applied.data === 'stale') {
            logWarn('billing.pool_tier_fence_lost', {
              eventId: input.eventId,
              sessionId: session.id,
              subscriptionId,
              poolId,
              phase: 'retry_stale',
            });
            throw new Error('seat pool tier fence lost');
          }
        }

        if (applied.data === 'missing') throw new Error('seat pool tier write failed');
        if (applied.data === 'taken') {
          // The provider bills the target and the money is recorded, but
          // another pool already holds the key. Support resolves the two rows;
          // a refund would give away a live tier. This is a guarded race, not a
          // normal path.
          logError('billing.pool_tier_target_taken', {
            eventId: input.eventId,
            sessionId: session.id,
            subscriptionId,
            poolId,
            targetPlanKey,
          });
          return { ignored: false, poolApplied: true };
        }

        if (applied.data === 'quantity_mismatch') {
          // A tier move never changes the paid count, so the provider quantity
          // and the pool total must agree. They do not, and the write kept both
          // rows as they were. The provider is at the target and the money is
          // recorded, so support resolves the drift instead of a refund.
          logError('billing.pool_tier_quantity_mismatch', {
            eventId: input.eventId,
            sessionId: session.id,
            subscriptionId,
            poolId,
            targetPlanKey,
            providerQuantity: total,
          });
          return { ignored: false, poolApplied: true };
        }

        // A scheduled move ends here when the provider reports its target: the
        // marker is display-only and must not outlive the tier it named.
        const cleared = await this.quantities.clearPendingPlanKeyIfApplied(
          subscriptionId,
          targetPlanKey,
        );
        if (isFailure(cleared)) {
          logWarn('billing.pool_pending_tier_clear_failed', { subscriptionId });
        }
        if (releasedSchedule) {
          // The detached schedule was the only thing the marker described.
          const reset = await this.quantities.setPendingPlanKey(subscriptionId, null);
          if (isFailure(reset)) {
            logWarn('billing.pool_pending_tier_clear_failed', { subscriptionId });
          }
        }

        return { ignored: false, poolApplied: true };
      },
    });
  }

  /**
   * The proven completion order shared by a paid plan upgrade (#1610) and a
   * paid seat-pool tier increase (#1511 PR5): record the payment → verify the
   * owner, the mirror and the customer → take the per-subscription claim →
   * check the period fence → release the schedule → update the price with
   * `proration_behavior: 'none'` → re-read the live subscription → run the
   * descriptor's fenced local write → mark the session applied → release the
   * claim.
   *
   * A provider failure re-reads the live price: `from` refunds idempotently,
   * `target` continues the local write, and any other answer throws so the
   * delivery retries. Only one delivery may move the subscription at a time; a
   * delivery that cannot take the claim refunds its own session, unless the
   * target is already live.
   */
  private async completePaidChange(descriptor: PaidChangeCompletion): Promise<DispatchResult> {
    const { scope, session, input, metadata } = descriptor;
    const paid =
      session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
    if (!paid) {
      log(`billing.${scope}_checkout_unpaid`, {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return { ignored: true };
    }

    const subscriptionId = metadata.subscriptionId;
    const mirror = await this.readMirror(subscriptionId);
    if (!mirror) {
      // No mirror means no local subscription to move. The charge bought
      // nothing, so refund it; the row may appear later, but it cannot be
      // attributed to this session without risking a second application.
      logError(`billing.${scope}_mirror_missing`, {
        eventId: input.eventId,
        sessionId: session.id,
        subscriptionId,
      });
      return this.refundPaidChange(session, {
        scope,
        eventId: input.eventId,
        subscriptionId,
        reason: 'missing_mirror',
      });
    }

    const mirrorOwnerMatches =
      input.owner.owner.type === 'org'
        ? mirror.organizationId === input.owner.owner.orgId
        : mirror.userId === input.owner.owner.userId;
    if (!mirrorOwnerMatches) {
      // A paid session that names another owner's subscription is fraud, not a
      // retry: refuse to touch either side and keep the charge for review.
      logError(`billing.${scope}_owner_mismatch`, {
        eventId: input.eventId,
        sessionId: session.id,
        subscriptionId,
      });
      return { ignored: true };
    }

    // The payment must belong to this subscription's customer: a session paid
    // by another customer cannot move this subscription.
    const customerId = await this.verifiedSessionCustomer(session, mirror, {
      eventId: input.eventId,
      scope,
      subscriptionId,
    });
    if (!customerId) return { ignored: true };

    // The money was taken before this handler ran, so the history row exists
    // even if the change then fails; a refund flips its status. A
    // `mode: 'payment'` session creates no subscription invoice, so
    // `invoice.paid` never records it — the completion does.
    await this.recordDeltaPayment(session, {
      eventId: input.eventId,
      owner: input.owner,
      subscriptionId,
      customerId,
      planKey: descriptor.payment.planKey,
      ownerType: descriptor.payment.ownerType,
      scope,
    });

    const appliedBefore = await this.repository.findAppliedCheckoutSessions(subscriptionId);
    if (isFailure(appliedBefore)) throw new Error('applied session lookup failed');

    // Only one delivery may move this subscription's provider state at a time.
    // A session that already applied has no move left (`applied_at` is the last
    // write), so it skips the claim and only finishes its local write.
    let holdsClaim = false;
    if (!appliedBefore.data.includes(session.id)) {
      const claimed = await this.repository.claimPlanChange(
        subscriptionId,
        session.id,
        new Date(this.now().getTime() - PLAN_CHANGE_CLAIM_STALE_MS).toISOString(),
      );
      // A claim that cannot be written is retryable; refunding here would pay
      // the customer back for a change another delivery may still apply.
      if (isFailure(claimed)) throw new Error('plan change claim failed');
      holdsClaim = claimed.data;

      if (!holdsClaim) {
        // The holder may have applied this very session while we waited, so
        // re-read the marker before giving the money back.
        const appliedNow = await this.repository.findAppliedCheckoutSessions(subscriptionId);
        if (isFailure(appliedNow)) throw new Error('applied session lookup failed');
        if (!appliedNow.data.includes(session.id)) {
          // The holder may have moved the provider to this session's target
          // without writing the marker yet. Refunding a live change would give
          // away a change the customer uses, so retry and let the holder finish.
          if (await this.isTargetPriceLive(subscriptionId, metadata.targetPriceId)) {
            throw new Error('change claim held while the target is live');
          }
          log(`billing.${scope}_claim_held`, {
            eventId: input.eventId,
            sessionId: session.id,
            subscriptionId,
          });
          return this.refundPaidChange(session, {
            scope,
            eventId: input.eventId,
            subscriptionId,
            reason: 'claim_held',
          });
        }
      }
    }

    try {
      const appliedResult = await this.repository.findAppliedCheckoutSessions(subscriptionId);
      if (isFailure(appliedResult)) throw new Error('applied session lookup failed');
      const thisApplied = appliedResult.data.includes(session.id);
      const anotherApplied = appliedResult.data.some((sessionId) => sessionId !== session.id);

      const subscription = await this.client.subscriptions.retrieve(subscriptionId);
      const item = dbRows(subscription.items.data).at(0);
      if (!item || subscription.items.data.length !== 1) {
        throw new Error('subscription shape changed');
      }

      const livePriceId = item.price.id;
      const livePlanKey = await this.livePlanKey(livePriceId);
      const fromFence = livePriceId === metadata.fromPriceId && livePlanKey === metadata.fromKey;
      const atTarget = livePriceId === metadata.targetPriceId && livePlanKey === metadata.targetKey;

      if (!fromFence && !atTarget) {
        if (thisApplied) {
          // This session's change already applied and a later change moved the
          // price on. Never refund a change that landed; leave the newer state.
          return this.paidChangeAlreadyApplied(scope, input.eventId, session.id, subscriptionId);
        }
        return this.refundPaidChange(session, {
          scope,
          eventId: input.eventId,
          subscriptionId,
          reason: 'fence_mismatch',
        });
      }

      if (atTarget && anotherApplied && !thisApplied) {
        // A second paid session for a change another delivery already applied:
        // refund this charge instead of pretending it bought anything. A
        // session that applied itself is not a duplicate of the other one.
        return this.refundPaidChange(session, {
          scope,
          eventId: input.eventId,
          subscriptionId,
          reason: 'another_session_applied',
        });
      }

      let releasedSchedule = false;
      if (fromFence) {
        if (thisApplied) {
          // This session's change already landed and a later change moved the
          // subscription back to the from price. Updating would apply a
          // consumed session a second time; a refund would contradict the
          // decided model (a decrease refunds nothing).
          return this.paidChangeAlreadyApplied(scope, input.eventId, session.id, subscriptionId);
        }

        // The difference was computed for the period that was live when the
        // session was created, and only this branch buys a period. A session
        // that already landed (or finds its target live) is unaffected by a
        // later renewal, so the period fence must not refund it.
        if (this.planChangePeriodMoved(metadata.periodEnd, item.current_period_end)) {
          return this.refundPaidChange(session, {
            scope,
            eventId: input.eventId,
            subscriptionId,
            reason: 'period_moved',
          });
        }

        // A pending change must not overwrite this increase at its boundary. It
        // is released only now, after the money landed: releasing it when the
        // session was created would cancel a scheduled change even when the
        // customer abandons the checkout.
        releasedSchedule = await this.releaseSubscriptionSchedule(subscription);
        try {
          await this.client.subscriptions.update(
            subscriptionId,
            {
              // A price update without the quantity resets the item to one seat
              // (Stripe's default), which would shrink a paid pool. A plan item
              // carries one seat; a pool item carries the paid count.
              items: [
                {
                  id: item.id,
                  price: metadata.targetPriceId,
                  quantity: item.quantity ?? 1,
                },
              ],
              proration_behavior: 'none',
              // A paid change resumes a subscription that was scheduled to
              // cancel, exactly as the confirmed change would have.
              ...(subscription.cancel_at_period_end ? { cancel_at_period_end: false } : {}),
            },
            {
              idempotencyKey:
                scope === 'pool_tier'
                  ? poolTierApplyIdempotencyKey(session.id)
                  : planChangeApplyIdempotencyKey(session.id),
            },
          );
        } catch (error) {
          // A failed call may still have committed at the provider. Re-read it:
          // a target price means the change landed and only the local write is
          // missing, a from price means nothing moved and the charge goes back.
          // Any other answer cannot be classified, so the delivery retries.
          const priceAfterFailure = await this.priceAfterFailedUpdate(
            subscriptionId,
            metadata.fromPriceId,
            metadata.targetPriceId,
          );
          if (priceAfterFailure !== 'target') {
            if (priceAfterFailure === 'from') {
              return this.refundPaidChange(session, {
                scope,
                eventId: input.eventId,
                subscriptionId,
                reason: 'provider_update_failed',
                releasedSchedule,
                detail: errorMessage(error),
              });
            }
            throw new Error('change state unknown after a failed provider update', {
              cause: error,
            });
          }
        }
      }

      // From here the provider bills the target. A local failure throws so the
      // delivery retries; it must never refund a change that already landed.
      const fresh = await this.client.subscriptions.retrieve(subscriptionId);
      const freshItem = dbRows(fresh.items.data).at(0);
      const freshPriceId = freshItem?.price.id ?? null;
      const freshPlanKey = freshPriceId ? await this.livePlanKey(freshPriceId) : null;

      // The claim serialised the provider move, so no other completion updated
      // this subscription concurrently. The fresh read is the post-update
      // target check: a manual change or a change outside this path can still
      // land before it, and writing the local state for a price the provider no
      // longer bills would be wrong. A session whose target is gone refunds,
      // unless it already applied and something later moved the change on.
      //
      // Residual: a crash after the claim and before its release leaves the
      // subscription claimed. No delivery can move the provider until the
      // 10-minute stale window passes; the retry then takes the claim. A holder
      // that is slow rather than dead can outlive the window and update beside
      // its takeover. The marker write cannot inherit that holder's result: the
      // claim check and the marker write are one locked statement below, so a
      // takeover cannot interleave between them.
      if (freshPriceId !== metadata.targetPriceId || freshPlanKey !== metadata.targetKey) {
        const appliedAfter = await this.repository.findAppliedCheckoutSessions(subscriptionId);
        if (isFailure(appliedAfter)) throw new Error('applied session lookup failed');
        if (!appliedAfter.data.includes(session.id)) {
          return this.refundPaidChange(session, {
            scope,
            eventId: input.eventId,
            subscriptionId,
            reason: 'target_overwritten',
          });
        }
        return this.paidChangeAlreadyApplied(scope, input.eventId, session.id, subscriptionId);
      }

      const freshMirrorResult = await this.repository.getSubscriptionByStripeId(subscriptionId);
      if (isFailure(freshMirrorResult)) throw new Error('subscription mirror read failed');
      const freshMirror = freshMirrorResult.data;
      if (!freshMirror) throw new Error('subscription mirror missing after the provider update');

      // Never move the freshness marker backwards: a reconcile has no event,
      // and a webhook may arrive after a newer snapshot already wrote the
      // mirror.
      const eventCreated = Math.max(input.eventCreated ?? 0, freshMirror.lastEventCreated);

      const result = await descriptor.applyLocal({
        subscription: fresh,
        mirror: freshMirror,
        eventCreated,
        releasedSchedule,
      });

      // Last write: a retry can now tell this session's change from a second
      // paid session's. The marker write takes the subscription lock, checks the
      // claim and writes `applied_at` in one locked transaction, so a takeover
      // past the stale window cannot interleave between the check and the
      // write. A session that already applied has its marker, so re-writing it
      // adds nothing.
      if (!thisApplied) {
        const marked = await this.repository.markPlanChangeApplied(subscriptionId, session.id);
        if (isFailure(marked)) throw new Error('plan change apply marker failed');
        if (!marked.data) {
          // The takeover may have applied this very target and only the marker
          // is missing; a retry claims again and finishes the write. A refund
          // here would pay back a change that is live.
          if (await this.isTargetPriceLive(subscriptionId, metadata.targetPriceId)) {
            throw new Error('change claim lost after the target went live');
          }
          return this.refundPaidChange(session, {
            scope,
            eventId: input.eventId,
            subscriptionId,
            reason: 'claim_lost',
          });
        }
      }

      return result;
    } finally {
      if (holdsClaim) {
        const released = await this.repository.releasePlanChangeClaim(subscriptionId, session.id);
        if (isFailure(released)) {
          // The 10-minute stale window recovers the claim; a bookkeeping write
          // must not turn a completed change into a failed delivery.
          logWarn('billing.plan_change_claim_release_failed', { subscriptionId });
        }
      }
    }
  }

  /**
   * This session's change already landed; a later change or renewal moved the
   * subscription on. Never refund a change that applied, and leave the newer
   * state alone.
   */
  private paidChangeAlreadyApplied(
    scope: PaidChangeScope,
    eventId: string | null,
    sessionId: string,
    subscriptionId: string,
  ): DispatchResult {
    log(`billing.${scope}_already_applied`, { eventId, sessionId, subscriptionId });
    return { ignored: false, planApplied: true };
  }

  /**
   * Whether the paid session's residual belongs to a period that has already
   * rolled. Both sides are compared in whole seconds: the metadata is ISO and
   * the item is epoch seconds, and an unparseable or absent metadata value is
   * treated as a mismatch (money safety) rather than a pass.
   */
  private planChangePeriodMoved(
    sessionPeriodEnd: string | undefined,
    livePeriodEnd: number | undefined,
  ): boolean {
    if (!sessionPeriodEnd || typeof livePeriodEnd !== 'number') return true;
    const parsed = Date.parse(sessionPeriodEnd);
    if (Number.isNaN(parsed)) return true;
    return Math.floor(parsed / 1000) !== livePeriodEnd;
  }

  /**
   * Whether the provider currently bills this session's target price. A read
   * failure propagates so the delivery retries instead of refunding a change
   * that may already be live.
   */
  private async isTargetPriceLive(subscriptionId: string, targetPriceId: string): Promise<boolean> {
    const live = await this.client.subscriptions.retrieve(subscriptionId);
    return dbRows(live.items.data).at(0)?.price.id === targetPriceId;
  }

  /**
   * Classify the live price after `subscriptions.update` threw: the provider
   * may have committed before the error reached us. A read failure propagates
   * so the delivery retries instead of refunding a committed change.
   */
  private async priceAfterFailedUpdate(
    subscriptionId: string,
    fromPriceId: string,
    targetPriceId: string,
  ): Promise<'target' | 'from' | 'other'> {
    const live = await this.client.subscriptions.retrieve(subscriptionId);
    const priceId = dbRows(live.items.data).at(0)?.price.id;
    if (priceId === targetPriceId) return 'target';
    if (priceId === fromPriceId) return 'from';
    return 'other';
  }

  /**
   * Refund a paid plan change whose fence no longer holds. Idempotent through
   * `refundDeltaPayment` and the `payments` row; nothing else is written.
   * `subscriptionId` is null only for a session whose metadata cannot name it.
   */
  private async refundPaidChange(
    session: Stripe.Checkout.Session,
    input: {
      scope: PaidChangeScope;
      eventId: string | null;
      subscriptionId: string | null;
      reason: string;
      /** The provider update failed after this call released a schedule. */
      releasedSchedule?: boolean;
      /** The provider failure message, when there is one. */
      detail?: string;
    },
  ): Promise<DispatchResult> {
    const refund = await this.refundPaidDelta(session, input.scope);
    if (refund.outcome === 'refunded') {
      if (input.releasedSchedule && input.subscriptionId) {
        // The release took the schedule away; nothing will clear the marker at
        // the renewal, so leaving it would promise a change that is gone.
        const reset = await this.repository.clearPendingPlan(input.subscriptionId);
        if (isFailure(reset)) {
          logWarn('billing.pending_plan_clear_failed', {
            subscriptionId: input.subscriptionId,
          });
        }
      }
      logError(`billing.${input.scope}_refunded`, {
        eventId: input.eventId,
        sessionId: session.id,
        subscriptionId: input.subscriptionId,
        reason: input.reason,
        ...(input.detail === undefined ? {} : { message: input.detail }),
      });
      return { ignored: false, refunded: true };
    }

    logError(`billing.${input.scope}_refund_failed`, {
      eventId: input.eventId,
      sessionId: session.id,
      subscriptionId: input.subscriptionId,
      paymentIntent: refund.paymentIntentId,
      reason: input.reason,
      ...(input.detail === undefined ? {} : { message: input.detail }),
    });
    return { ignored: false, refundFailed: true };
  }

  /**
   * Refund the one-off payment of a delta session and mark its history row. The
   * refund is idempotent through the session id; a failed refund is returned so
   * the caller can report "charged but not applied".
   */
  private async refundPaidDelta(
    session: Stripe.Checkout.Session,
    scope: 'pool_quantity' | 'plan_change' | 'pool_tier',
  ): Promise<{ outcome: 'refunded' } | { outcome: 'failed'; paymentIntentId: string }> {
    const refund = await refundDeltaPayment({ client: this.client, session, scope });
    if (refund.outcome !== 'refunded') return refund;

    const marked = await this.repository.markPaymentRefunded(session.id);
    if (isFailure(marked)) {
      logWarn(`billing.${scope}_refund_history_failed`, { sessionId: session.id });
    }
    return refund;
  }

  /** The subscription mirror, or `null` when no event has written it yet. */
  private async readMirror(subscriptionId: string): Promise<SubscriptionMirror | null> {
    const result = await this.repository.getSubscriptionByStripeId(subscriptionId);
    if (isFailure(result)) throw new Error('subscription mirror read failed');
    return result.data;
  }

  /**
   * The paid session must belong to the subscription mirror's billing customer:
   * a session paid by another customer cannot move this subscription. Returns
   * the Stripe customer id, or `null` when the caller must ignore the session.
   */
  private async verifiedSessionCustomer(
    session: Stripe.Checkout.Session,
    mirror: SubscriptionMirror | null,
    input: {
      eventId: string | null;
      scope: 'pool_quantity' | 'plan_change' | 'pool_tier';
      subscriptionId: string;
    },
  ): Promise<string | null> {
    if (!mirror) return null;

    const customerId = objectId(session.customer);
    if (!customerId) {
      logError(`billing.${input.scope}_customer_missing`, {
        eventId: input.eventId,
        sessionId: session.id,
        subscriptionId: input.subscriptionId,
      });
      return null;
    }

    const customer = await this.repository.findCustomerByStripeId(customerId, this.livemode);
    if (isFailure(customer)) throw new Error('customer lookup failed');
    if (customer.data?.id !== mirror.billingCustomerId) {
      logError(`billing.${input.scope}_customer_mismatch`, {
        eventId: input.eventId,
        sessionId: session.id,
        subscriptionId: input.subscriptionId,
      });
      return null;
    }
    return customerId;
  }

  /**
   * The plan key a live Price represents: the sellable mapping first, then the
   * `studiq_plan_key` metadata written at Price creation (a rotated Price is no
   * longer mapped). A transient read failure throws so the delivery retries.
   */
  private async livePlanKey(priceId: string): Promise<string | null> {
    const listed = await this.repository.findPrice(priceId, this.livemode);
    if (isFailure(listed)) throw new Error('price lookup failed');
    if (listed.data?.active) return listed.data.planKey;
    return this.planKeyFromPriceMetadata(priceId);
  }

  /**
   * The tier a live pool Price represents (#1511 PR5). The sellable mapping
   * wins, then the Price metadata written at creation (a rotated Price is no
   * longer mapped), then the subscription metadata the checkout copied, then
   * the mirror. A scheduled tier move changes the provider price at its phase,
   * so this is what moves the pool at the boundary.
   */
  private async resolvePoolPlanKey(
    priceId: string,
    subscription: Stripe.Subscription,
    mirror: SubscriptionMirror | null,
  ): Promise<string | null> {
    const listed = await this.repository.findPrice(priceId, this.livemode);
    if (isFailure(listed)) throw new Error('price lookup failed');
    if (listed.data?.active) return listed.data.planKey;

    const priceKey = await this.planKeyFromPriceMetadata(priceId);
    if (priceKey) return priceKey;

    return subscription.metadata[METADATA_PLAN_KEY] ?? mirror?.planKey ?? null;
  }

  private warnFenceLost(
    input: { eventId: string | null; sessionId: string; subscriptionId: string; poolId: string },
    phase: string,
  ): void {
    logWarn('billing.pool_quantity_fence_lost', {
      eventId: input.eventId,
      sessionId: input.sessionId,
      subscriptionId: input.subscriptionId,
      poolId: input.poolId,
      phase,
    });
  }

  /**
   * The purchase-history row of a paid delta: a seat increase or a plan
   * upgrade. `payments` keyed by the Checkout Session id; the one-off invoice id
   * rides along when Stripe made one. A missing payer or amount loses only the
   * row, never the change.
   */
  private async recordDeltaPayment(
    session: Stripe.Checkout.Session,
    input: {
      eventId: string | null;
      owner: ResolvedOwner;
      subscriptionId: string;
      customerId: string;
      planKey: string;
      /** A pool is organization-only; a plan may belong to a user. */
      ownerType: 'org' | 'either';
      scope: 'pool_quantity' | 'plan_change' | 'pool_tier';
    },
  ): Promise<void> {
    const orgId = input.owner.owner.type === 'org' ? input.owner.owner.orgId : null;
    if (input.ownerType === 'org' && !orgId) return;

    const amount = session.amount_total;
    if (typeof amount !== 'number') {
      logError(`billing.${input.scope}_history_amount_missing`, {
        eventId: input.eventId,
        sessionId: session.id,
      });
      return;
    }

    let payerId = input.owner.purchaserUserId;
    if (!payerId && orgId) {
      const admin = await this.repository.findOldestOrgAdmin(orgId);
      if (isFailure(admin)) throw new Error('org admin lookup failed');
      payerId = admin.data;
    }
    if (!payerId) {
      logError(`billing.${input.scope}_history_no_payer`, {
        eventId: input.eventId,
        sessionId: session.id,
        organizationId: orgId,
      });
      return;
    }

    const plan = await this.repository.getPlan(input.planKey);
    const planName = !isFailure(plan) && plan.data ? plan.data.name : input.planKey;
    const invoice = await this.deltaInvoiceLinks(session, input.eventId, input.scope);

    const payment = await this.repository.insertPayment({
      userId: payerId,
      organizationId: orgId,
      planKey: input.planKey,
      planName,
      amount,
      currency: session.currency?.toUpperCase() ?? 'PLN',
      stripeCustomerId: input.customerId,
      stripeSubscriptionId: input.subscriptionId,
      stripeInvoiceId: objectId(session.invoice),
      stripeCheckoutSessionId: session.id,
      hostedInvoiceUrl: invoice.hostedInvoiceUrl,
      invoicePdfUrl: invoice.invoicePdfUrl,
      paidAt: this.now().toISOString(),
    });
    if (isFailure(payment)) throw new Error('payment history write failed');
    if (payment.data.outcome === 'duplicate') {
      log('billing.payment_replay', { eventId: input.eventId, sessionId: session.id });
    }
  }

  /**
   * The document `invoice_creation` made for the delta payment. The session
   * carries the id, so the links are one read; a provider failure leaves them
   * null and never loses the history row.
   */
  private async deltaInvoiceLinks(
    session: Stripe.Checkout.Session,
    eventId: string | null,
    scope: 'pool_quantity' | 'plan_change' | 'pool_tier',
  ): Promise<{ hostedInvoiceUrl: string | null; invoicePdfUrl: string | null }> {
    const invoice = session.invoice;
    if (invoice && typeof invoice === 'object') {
      return {
        hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
        invoicePdfUrl: invoice.invoice_pdf ?? null,
      };
    }

    const invoiceId = objectId(invoice);
    if (!invoiceId) return { hostedInvoiceUrl: null, invoicePdfUrl: null };

    try {
      const live = await this.client.invoices.retrieve(invoiceId);
      return {
        hostedInvoiceUrl: live.hosted_invoice_url ?? null,
        invoicePdfUrl: live.invoice_pdf ?? null,
      };
    } catch (error) {
      logWarn(`billing.${scope}_invoice_read_failed`, {
        eventId,
        sessionId: session.id,
        invoiceId,
        message: errorMessage(error),
      });
      return { hostedInvoiceUrl: null, invoicePdfUrl: null };
    }
  }

  /**
   * Detach the pending subscription schedule, if any. A concurrent delivery can
   * release the same schedule first; Stripe's "already released" refusal is the
   * benign answer, not a failed completion. Returns whether a schedule existed.
   */
  private async releaseSubscriptionSchedule(subscription: Stripe.Subscription): Promise<boolean> {
    const scheduleId = objectId(subscription.schedule);
    if (!scheduleId) return false;

    try {
      await this.client.subscriptionSchedules.release(scheduleId);
    } catch (error) {
      const message = errorMessage(error).toLowerCase();
      if (isRecord(error) && /already (?:been )?released/.test(message)) {
        logWarn('billing.schedule_already_released', { scheduleId });
        return true;
      }
      throw error;
    }
    return true;
  }

  /**
   * Authenticated reconcile (#662 X6). The gateway has already verified that
   * the session belongs to the caller and is paid; this reuses the idempotent
   * activation path without an event-table signature/claim.
   */
  async reconcileCheckout(session: Stripe.Checkout.Session): Promise<
    ServiceResult<{
      activated: boolean;
      kind?: 'seat_quantity' | 'plan_change' | 'pool_tier';
      refunded?: boolean;
      refundFailed?: boolean;
    }>
  > {
    // Defense in depth: the gateway already requires a paid session, but the
    // activation path must never grant an entitlement from an unpaid session.
    if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
      return success({ activated: false });
    }

    try {
      const result = await this.activateCheckoutSession(session, {
        eventId: null,
        eventCreated: null,
        claimToken: null,
      });

      // `stale` means a newer webhook already wrote this subscription; report
      // it as activated. Otherwise only a real write counts — an activate-only
      // reconcile must not claim a canceled/incomplete session activated
      // anything. A seat pool counts on its pool/mirror write (#1511); a plan
      // upgrade counts on its price/mirror write (#1610).
      const seatQuantity = session.metadata?.[METADATA_SEAT_POOL_QUANTITY] === 'increase';
      const planChange = session.metadata?.[METADATA_PLAN_CHANGE] === 'upgrade';
      const poolTier = session.metadata?.[METADATA_SEAT_POOL_TIER] === 'increase';
      return success({
        activated:
          result.entitlementApplied === true ||
          result.poolApplied === true ||
          result.planApplied === true ||
          result.stale === true,
        ...(poolTier
          ? { kind: 'pool_tier' as const }
          : seatQuantity
            ? { kind: 'seat_quantity' as const }
            : planChange
              ? { kind: 'plan_change' as const }
              : {}),
        ...(result.refunded ? { refunded: true } : {}),
        ...(result.refundFailed ? { refundFailed: true } : {}),
      });
    } catch (error) {
      logError('billing.reconcile_failed', {
        sessionId: session.id,
        message: errorMessage(error),
      });
      return failure('SERVICE_UNAVAILABLE');
    }
  }

  private async onSubscriptionChanged(
    event: Stripe.Event,
    deleted: boolean,
    claimToken: string,
  ): Promise<DispatchResult> {
    const payload = subscriptionPayload(event);

    // Read the mirror *before* retrieving the provider snapshot. Its generation
    // is the write-order tiebreaker for same-second events: a concurrent writer
    // bumps it and our upsert reports `conflict` instead of overwriting a
    // fresher snapshot.
    const mirror = await this.repository.getSubscriptionByStripeId(payload.id);
    if (isFailure(mirror)) throw new Error('subscription mirror read failed');

    if (mirror.data && event.created < mirror.data.lastEventCreated) {
      // The mirror already reflects a newer event. Re-applying this older
      // snapshot could regress the plan, so skip the entitlement entirely.
      log('billing.webhook_out_of_order', {
        eventId: event.id,
        subscriptionId: payload.id,
        eventCreated: event.created,
        lastEventCreated: mirror.data.lastEventCreated,
      });
      return { ignored: true };
    }

    const subscription = await this.retrieveSubscription(payload.id, deleted ? payload : null);
    if (!subscription) {
      logError('billing.subscription_unresolved', {
        eventId: event.id,
        subscriptionId: payload.id,
        object: 'subscription',
      });
      return { ignored: true };
    }

    const owner =
      this.ownerFromMirror(mirror.data) ??
      this.ownerFromMetadata(subscription.metadata) ??
      (objectId(subscription.customer)
        ? await this.ownerFromCustomer(objectId(subscription.customer)!)
        : null);
    if (!owner) {
      logError('billing.owner_unresolved', {
        eventId: event.id,
        objectId: subscription.id,
        object: 'subscription',
      });
      return { ignored: true };
    }

    // A pool subscription updates only its own mirror and pool quantity, and a
    // status that stops entitling revokes the seats; the organization plan
    // never moves. Detect it from the mirror written by the first pool event,
    // or from the subscription metadata the checkout copied.
    if (mirror.data?.licencePoolId || isSeatPoolMetadata(subscription.metadata)) {
      return this.syncSeatPool({
        eventId: event.id,
        eventCreated: event.created,
        claimToken,
        subscription,
        owner,
        mirror: mirror.data,
        expectedGeneration: mirror.data?.snapshotGeneration ?? 0,
        checkoutSessionId: mirror.data?.checkoutSessionId ?? null,
        writePool: !deleted,
      });
    }

    const resolved = await this.resolvePlan(subscription, subscription.metadata, owner, {
      // Cancellation cleanup must not depend on the plan still being sellable.
      // A deleted event only downgrades, so a retired catalog row is enough to
      // pick the free-plan family; it can never re-apply the paid plan here.
      allowInactive: deleted,
    });
    if (!resolved) {
      logError('billing.price_unmapped', { eventId: event.id, subscriptionId: subscription.id });
      return { ignored: true };
    }
    if (deleted && !resolved.plan.isActive) {
      log('billing.plan_retired_cancellation', {
        eventId: event.id,
        subscriptionId: subscription.id,
        planKey: resolved.plan.key,
      });
    }

    return this.syncSubscription({
      eventId: event.id,
      eventCreated: event.created,
      claimToken,
      subscription,
      owner,
      resolved,
      mirror: mirror.data,
      expectedGeneration: mirror.data?.snapshotGeneration ?? 0,
      checkoutSessionId: mirror.data?.checkoutSessionId ?? null,
      applyEntitlement: true,
      forceDowngrade: deleted,
    });
  }

  /**
   * Stay the owner of the event claim, or report that a retry took it. Shared
   * by the plan and pool mirror writes so the lease rule is stated once.
   */
  private async keepClaim(input: {
    eventId: string | null;
    claimToken: string | null;
    subscriptionId: string;
    phase: string;
  }): Promise<boolean> {
    if (!input.claimToken) return true;
    if (!input.eventId) throw new Error('missing event id for fenced write');
    if (await this.ensureClaimOwner(input.eventId, input.claimToken)) return true;

    logWarn('billing.webhook_claim_lost', {
      eventId: input.eventId,
      subscriptionId: input.subscriptionId,
      phase: input.phase,
    });
    return false;
  }

  /**
   * The mirror's customer mapping for a subscription snapshot, or `null` when
   * the provider object carries no customer (a permanent condition; log and
   * ignore, never retry forever).
   */
  private async resolveMirrorCustomer(
    subscription: Stripe.Subscription,
    eventId: string | null,
    owner: ResolvedOwner,
  ): Promise<CustomerRow | null> {
    const customerId = objectId(subscription.customer);
    if (!customerId) {
      logError('billing.owner_unresolved', {
        eventId,
        objectId: subscription.id,
        object: 'subscription',
      });
      return null;
    }

    const customer = await this.ensureCustomer(customerId, owner);
    if (isFailure(customer)) throw new Error('customer mapping failed');
    return customer.data;
  }

  /**
   * Write one provider snapshot to the mirror and classify the result. The plan
   * and pool paths differ only in the pool columns and the duplicate log, so the
   * row shape, the freshness CAS and the settle rules live here once.
   *
   * A lost generation CAS re-reads the mirror and retries on the fresh
   * generation, up to `MIRROR_WRITE_ATTEMPTS`. A strictly newer event is
   * reported stale instead. When the last attempt loses too, a mirror that
   * already holds this exact snapshot settles stale instead of a 500; any other
   * race still throws so Stripe retries against the next provider snapshot.
   */
  private async writeMirror(
    input: MirrorWriteInput,
  ): Promise<
    | { outcome: 'settled'; result: DispatchResult }
    | { outcome: 'applied'; snapshotGeneration: number }
  > {
    const { subscription, owner } = input;
    const period = periodDates(subscription);
    const upsertInput = {
      stripeSubscriptionId: subscription.id,
      billingCustomerId: input.billingCustomerId,
      userId: owner.owner.type === 'user' ? owner.owner.userId : null,
      organizationId: owner.owner.type === 'org' ? owner.owner.orgId : null,
      purchaserUserId: owner.purchaserUserId,
      checkoutSessionId: input.checkoutSessionId,
      planKey: input.planKey,
      priceId: input.priceId,
      status: subscription.status,
      currentPeriodStart: period.start,
      currentPeriodEnd: period.end,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      cancelAt: secondsToIso(subscription.cancel_at),
      canceledAt: secondsToIso(subscription.canceled_at),
      licencePoolId: input.licencePoolId,
      quantity: input.quantity,
      lastEventCreated: Math.max(input.mirror?.lastEventCreated ?? 0, input.eventCreated),
      eventCreated: input.eventCreated,
      livemode: this.livemode,
    };

    let expectedGeneration = input.expectedGeneration;
    for (const attempt of MIRROR_WRITE_ATTEMPTS) {
      const write = await this.applyMirrorWrite(input, upsertInput, expectedGeneration);
      if (write.outcome !== 'conflict') return write;

      // The generation moved under this delivery. Re-read the mirror: a
      // strictly newer event owns it and this snapshot is stale; otherwise this
      // snapshot may still be the newest.
      const fresh = await this.repository.getSubscriptionByStripeId(subscription.id);
      if (isFailure(fresh)) throw new Error('subscription mirror read failed');
      if (!fresh.data) throw new Error('subscription mirror missing');
      if (fresh.data.lastEventCreated > input.eventCreated) {
        return this.settleStaleMirror(input, fresh.data.lastEventCreated);
      }

      // The provider may have moved while this delivery raced. Retrying the
      // snapshot held here would overwrite the newer state (for example a
      // cancellation), so let Stripe retry the whole delivery to re-read it.
      const current = await this.retrieveSubscription(subscription.id, null);
      if (!current || mirrorSnapshotKey(current) !== mirrorSnapshotKey(subscription)) {
        throw new MirrorSnapshotConflictError();
      }

      if (attempt === 'last') {
        if (mirrorReflectsSnapshot(fresh.data, upsertInput)) {
          return this.settleStaleMirror(input, fresh.data.lastEventCreated);
        }
        logWarn('billing.webhook_mirror_cas_exhausted', {
          eventId: input.eventId,
          subscriptionId: subscription.id,
          attempts: MIRROR_WRITE_ATTEMPTS.length,
        });
        throw new MirrorSnapshotConflictError();
      }

      expectedGeneration = fresh.data.snapshotGeneration;
    }
    throw new MirrorSnapshotConflictError();
  }

  private async settleStaleMirror(
    input: MirrorWriteInput,
    lastEventCreated: number,
  ): Promise<{ outcome: 'settled'; result: DispatchResult }> {
    log('billing.webhook_stale_subscription', {
      eventId: input.eventId,
      subscriptionId: input.subscription.id,
      eventCreated: input.eventCreated,
      lastEventCreated,
    });
    if (input.checkoutSessionId) {
      const attached = await this.repository.attachCheckoutSession(
        input.subscription.id,
        input.checkoutSessionId,
      );
      if (isFailure(attached)) throw new Error('checkout session attach failed');
    }
    return { outcome: 'settled', result: { ignored: true, stale: true } };
  }

  private async applyMirrorWrite(
    input: MirrorWriteInput,
    upsertInput: Omit<SubscriptionUpsert, 'expectedGeneration'>,
    expectedGeneration: number,
  ): Promise<
    | { outcome: 'settled'; result: DispatchResult }
    | { outcome: 'applied'; snapshotGeneration: number }
    | { outcome: 'conflict' }
  > {
    const upsert = await this.repository.upsertSubscription({
      ...upsertInput,
      expectedGeneration,
    });
    return this.settleMirrorWrite(upsert, {
      eventId: input.eventId,
      eventCreated: input.eventCreated,
      subscriptionId: input.subscription.id,
      checkoutSessionId: input.checkoutSessionId,
      expectedGeneration,
      duplicate: input.duplicate,
    });
  }

  /**
   * Classify a mirror write shared by the plan and pool paths. `applied` means
   * the snapshot owns the mirror, `conflict` means the generation moved and the
   * caller must re-read and retry, and `settled` is the dispatch result to
   * return.
   */
  private async settleMirrorWrite(
    result: ServiceResult<SubscriptionSyncResult>,
    input: {
      eventId: string | null;
      eventCreated: number;
      subscriptionId: string;
      checkoutSessionId: string | null;
      expectedGeneration: number;
      duplicate: { event: string; context: Record<string, string> };
    },
  ): Promise<
    | { outcome: 'settled'; result: DispatchResult }
    | { outcome: 'applied'; snapshotGeneration: number }
    | { outcome: 'conflict' }
  > {
    if (isFailure(result)) {
      if (result.error === 'CONFLICT') {
        // The one-active-subscription partial index is the last line of defence
        // for a concurrent duplicate; treat it like the duplicate guard.
        logError(input.duplicate.event, {
          subscriptionId: input.subscriptionId,
          ...input.duplicate.context,
        });
        return { outcome: 'settled', result: { ignored: true } };
      }
      throw new Error('subscription mirror write failed');
    }

    if (result.data.outcome === 'stale') {
      log('billing.webhook_stale_subscription', {
        eventId: input.eventId,
        subscriptionId: input.subscriptionId,
        eventCreated: input.eventCreated,
      });
      if (input.checkoutSessionId) {
        const attached = await this.repository.attachCheckoutSession(
          input.subscriptionId,
          input.checkoutSessionId,
        );
        if (isFailure(attached)) throw new Error('checkout session attach failed');
      }
      return { outcome: 'settled', result: { ignored: true, stale: true } };
    }

    if (result.data.outcome === 'conflict') {
      // A concurrent writer changed the mirror after we read its generation.
      // This attempt may carry an older same-second snapshot, so never apply
      // it here. The caller re-reads and retries on the fresh generation.
      logWarn('billing.webhook_snapshot_conflict', {
        eventId: input.eventId,
        subscriptionId: input.subscriptionId,
        expectedGeneration: input.expectedGeneration,
      });
      return { outcome: 'conflict' };
    }

    if (result.data.generation === null) throw new Error('missing snapshot generation');
    return { outcome: 'applied', snapshotGeneration: result.data.generation };
  }

  /**
   * The one idempotent write path for a seat pool (#1511 §4.1 step 4): the
   * product row (`org_seat_pools.total = paid seats`) and the `billing_subscriptions`
   * mirror that bills it. It never resolves a plan through `resolvePlan` (a
   * personal-scope plan never matches an organization owner) and never calls
   * `applyPlanFenced`/`change_org_plan`: the organization plan does not move.
   *
   * A subscription that no longer entitles seats ends the licence: every
   * assignment goes and `total` drops to zero, so `getSeatPlanKey` stops finding
   * a plan and the seats grant nothing. The pool row and the mirror stay as
   * history, and the tier becomes buyable again.
   *
   * Freshness and fencing are the plan path's: the mirror read before the
   * provider snapshot is the CAS generation, and a replayed event writes the
   * same absolute values. The pool moves only after the mirror write reports
   * `applied`, so an older snapshot can never revoke a pool a newer one owns.
   */
  private async syncSeatPool(input: {
    eventId: string | null;
    eventCreated: number;
    claimToken: string | null;
    subscription: Stripe.Subscription;
    owner: ResolvedOwner;
    mirror: SubscriptionMirror | null;
    expectedGeneration: number;
    checkoutSessionId: string | null;
    /** The caller may create or raise the pool (`false` for a deletion). */
    writePool: boolean;
  }): Promise<DispatchResult> {
    const { subscription, owner, mirror } = input;

    if (owner.owner.type !== 'org') {
      logError('billing.pool_owner_is_not_org', {
        eventId: input.eventId,
        subscriptionId: subscription.id,
      });
      return { ignored: true };
    }
    const orgId = owner.owner.orgId;

    if (input.claimToken) {
      const claimed = await this.keepClaim({
        eventId: input.eventId,
        claimToken: input.claimToken,
        subscriptionId: subscription.id,
        phase: 'seat_pool',
      });
      if (!claimed) return { ignored: true };
    }

    const entitled = ENTITLED_STATUSES.has(subscription.status);

    const priceId = firstPriceId(subscription);
    if (!priceId) {
      logError('billing.pool_price_unresolved', {
        eventId: input.eventId,
        subscriptionId: subscription.id,
      });
      return { ignored: true };
    }

    // A scheduled tier move changes the provider price at its phase boundary,
    // so the tier the pool bills is derived from the live price. Metadata and
    // the mirror are the fallbacks for a rotated Price (#1511 PR5).
    const planKey = await this.resolvePoolPlanKey(priceId, subscription, mirror);
    if (!planKey) {
      logError('billing.pool_plan_unresolved', {
        eventId: input.eventId,
        subscriptionId: subscription.id,
      });
      return { ignored: true };
    }

    if (input.writePool && entitled) {
      const planResult = await this.repository.getPlan(planKey);
      if (isFailure(planResult)) throw new Error('plan lookup failed');
      const plan = planResult.data;
      const isLicence =
        !!plan &&
        plan.isActive &&
        plan.scope === 'personal' &&
        plan.salesChannels.includes(SALES_CHANNEL_SEAT_POOL);
      if (!isLicence) {
        logError('billing.pool_plan_invalid', {
          eventId: input.eventId,
          subscriptionId: subscription.id,
          planKey,
        });
        return { ignored: true, poolRefused: true };
      }
    }

    const quantity = firstQuantity(subscription);
    const customer = await this.resolveMirrorCustomer(subscription, input.eventId, owner);
    if (!customer) return { ignored: true };

    // The mirror write is the fence for the pool too. Create the row first (at
    // zero seats) so the mirror can carry `licence_pool_id`, but never set a
    // total here: an older snapshot that loses the CAS must not move a pool a
    // newer one owns.
    let poolId = mirror?.licencePoolId ?? null;
    if (!poolId) {
      const ensured = await this.repository.ensureSeatPool({ organizationId: orgId, planKey });
      if (isFailure(ensured)) throw new Error('seat pool ensure failed');
      poolId = ensured.data.id;
    }

    const written = await this.writeMirror({
      eventId: input.eventId,
      subscription,
      owner,
      billingCustomerId: customer.id,
      planKey,
      priceId,
      checkoutSessionId: input.checkoutSessionId,
      mirror,
      expectedGeneration: input.expectedGeneration,
      eventCreated: input.eventCreated,
      licencePoolId: poolId,
      quantity,
      duplicate: {
        event: 'billing.duplicate_pool_subscription',
        context: { organizationId: orgId },
      },
    });
    if (written.outcome === 'settled') return written.result;

    // This snapshot owns the mirror, so it may move the pool. A revoke that ran
    // before the fence could empty a pool that a newer active snapshot had just
    // written, leaving the tier locked with no seats.
    if (!entitled) {
      // A replacement subscription can already pay for this pool while an older
      // cancellation is redelivered. One database function owns the guard, the
      // assignment delete and the zero, so the guard cannot go stale (#1511 PR3
      // follow-up 3).
      const revoked = await this.repository.revokeSeatPool(poolId, subscription.id, this.livemode);
      if (isFailure(revoked)) throw new Error('seat pool revoke failed');
      if (revoked.data === 'replacement') {
        log('billing.pool_revoke_skipped_replacement', {
          eventId: input.eventId,
          subscriptionId: subscription.id,
          licencePoolId: poolId,
        });
      } else if (revoked.data === 'missing') {
        logWarn('billing.pool_revoke_missing_pool', {
          eventId: input.eventId,
          subscriptionId: subscription.id,
          licencePoolId: poolId,
        });
      }
    } else if (input.writePool) {
      // The branch is decided by the pool row's own key, never the mirror read:
      // `writeMirror` above has just written the resolved key to the mirror, so
      // a mirror comparison would hide a rekey that a crash, a lost fence or two
      // deliveries at a phase boundary left undone. That mistake upserts a
      // second row for the target and leaves the assignments on the old one.
      const poolPlan = await this.repository.findSeatPoolPlanKey(poolId);
      if (isFailure(poolPlan)) throw new Error('seat pool read failed');

      if (poolPlan.data !== null && poolPlan.data !== planKey) {
        // A scheduled tier move reached its phase boundary: rekey the existing
        // pool row in place. Upserting the new key would create a second row.
        const rekeyed = await this.quantities.applySeatPoolTier({
          poolId,
          subscriptionId: subscription.id,
          expectedGeneration: written.snapshotGeneration,
          targetPlanKey: planKey,
          targetPriceId: priceId,
          total: quantity,
        });
        if (isFailure(rekeyed)) throw new Error('seat pool tier write failed');
        if (rekeyed.data === 'taken') {
          // The mirror already names the target, but another pool holds the key.
          // Support resolves the two rows; never create a second row.
          logError('billing.pool_tier_target_taken', {
            eventId: input.eventId,
            subscriptionId: subscription.id,
            licencePoolId: poolId,
            targetPlanKey: planKey,
          });
          return { ignored: true };
        }
        if (rekeyed.data === 'missing') throw new Error('seat pool tier write failed');
        if (rekeyed.data === 'quantity_mismatch') {
          // The mirror bills a seat count the pool row does not hold. A tier
          // move never changes the paid count, so a snapshot carrying both a new
          // key and a new count is provider/base drift. The write kept both rows
          // as they were; support resolves it, and a second row is never the
          // answer.
          logError('billing.pool_tier_quantity_mismatch', {
            eventId: input.eventId,
            subscriptionId: subscription.id,
            licencePoolId: poolId,
            targetPlanKey: planKey,
            providerQuantity: quantity,
          });
          return { ignored: true };
        }
        if (rekeyed.data === 'stale') throw new Error('seat pool tier fence lost');
      } else {
        const pool = await this.repository.upsertSeatPool({
          organizationId: orgId,
          planKey,
          total: quantity,
        });
        if (isFailure(pool)) throw new Error('seat pool write failed');
        if (pool.data.overAssigned) {
          // The provider bills fewer seats than are assigned. The mirror already
          // carries the provider truth; the pool keeps its total until a manager
          // unassigns, so this event is done, not retryable.
          logWarn('billing.pool_over_assigned', {
            licencePoolId: pool.data.id,
            quantity,
            assigned: pool.data.overAssigned.assigned,
          });
        }
      }

      // A scheduled reduction ends here when the provider reports its target:
      // the marker is display-only and must not outlive the quantity it named.
      const cleared = await this.quantities.clearPendingQuantityIfApplied(
        subscription.id,
        quantity,
      );
      if (isFailure(cleared)) {
        logWarn('billing.pool_pending_quantity_clear_failed', {
          subscriptionId: subscription.id,
        });
      }

      // The same rule for a scheduled tier move: the marker ends when the
      // provider bills the tier it named.
      if (mirror?.pendingPlanKey === planKey) {
        const clearedTier = await this.quantities.clearPendingPlanKeyIfApplied(
          subscription.id,
          planKey,
        );
        if (isFailure(clearedTier)) {
          logWarn('billing.pool_pending_tier_clear_failed', {
            subscriptionId: subscription.id,
          });
        }
      }
    }

    return { ignored: false, poolApplied: true };
  }

  /**
   * Upsert the mirror and apply the entitlement for the subscription's current
   * state. Shared by checkout/subscription events so every path re-fetches and
   * writes the same absolute snapshot.
   */
  private async syncSubscription(input: SubscriptionSyncInput): Promise<DispatchResult> {
    const { subscription, owner, resolved } = input;
    const status = subscription.status;

    // Fence the writes, not only the event completion: if this attempt lost the
    // claim lease to a retry while it was stalled, its snapshot may be older
    // than the one the retry already applied. Do not write it. Reconcile has no
    // claim row, so it skips this fence (freshness CAS still applies).
    const claimed = await this.keepClaim({
      eventId: input.eventId,
      claimToken: input.claimToken,
      subscriptionId: subscription.id,
      phase: 'subscription',
    });
    if (!claimed) return { ignored: true };

    // §5.5 / §6.3: never replace an already-active subscription with a second
    // one. Two successful checkouts are a manual refund, not an entitlement.
    if (DUPLICATE_GUARD_STATUSES.has(status)) {
      const active = await this.repository.findActiveSubscription(owner.owner, this.livemode);
      if (isFailure(active)) throw new Error('active subscription read failed');

      if (active.data && active.data.stripeSubscriptionId !== subscription.id) {
        logError('billing.duplicate_subscription', {
          subscriptionId: subscription.id,
          activeSubscriptionId: active.data.stripeSubscriptionId,
          ownerType: owner.owner.type,
        });
        return { ignored: true };
      }
    }

    const customer = await this.resolveMirrorCustomer(subscription, input.eventId, owner);
    if (!customer) return { ignored: true };

    const written = await this.writeMirror({
      eventId: input.eventId,
      subscription,
      owner,
      billingCustomerId: customer.id,
      planKey: resolved.plan.key,
      priceId: resolved.priceId,
      checkoutSessionId: input.checkoutSessionId,
      mirror: input.mirror ?? null,
      expectedGeneration: input.expectedGeneration,
      eventCreated: input.eventCreated,
      licencePoolId: null,
      quantity: 1,
      duplicate: {
        event: 'billing.duplicate_subscription',
        context: { ownerType: owner.owner.type },
      },
    });
    if (written.outcome === 'settled') return written.result;
    const snapshotGeneration = written.snapshotGeneration;

    if (input.applyEntitlement) {
      // Re-read immediately before the entitlement write. If a newer event won
      // while this attempt was parsing, its plan must stand.
      const latest = await this.repository.getSubscriptionByStripeId(subscription.id);
      if (isFailure(latest)) throw new Error('subscription mirror read failed');
      if (latest.data && latest.data.lastEventCreated > input.eventCreated) {
        log('billing.webhook_stale_subscription', {
          eventId: input.eventId,
          subscriptionId: subscription.id,
          eventCreated: input.eventCreated,
          lastEventCreated: latest.data.lastEventCreated,
        });
        return { ignored: true, stale: true };
      }

      const entitlement = await this.applyEntitlement(
        owner.owner,
        resolved,
        status,
        {
          stripeSubscriptionId: subscription.id,
          eventCreated: input.eventCreated,
          snapshotGeneration,
        },
        input.forceDowngrade,
      );
      if (isFailure(entitlement)) throw new Error('entitlement write failed');
      if (entitlement.data === 'stale') {
        // The database fence lost to a newer snapshot after the read above:
        // the newer event owns the entitlement now.
        log('billing.webhook_stale_subscription', {
          eventId: input.eventId,
          subscriptionId: subscription.id,
          eventCreated: input.eventCreated,
          phase: 'entitlement',
        });
        return { ignored: true, stale: true };
      }

      // The pending marker is display-only and now describes the applied plan
      // (a scheduled downgrade reached its phase, or the upgrade price landed).
      // A terminal status / a subscription with no schedule or pending update
      // cannot still carry a meaningful marker, so clear it outright; when the
      // provider still shows a pending change, clear conditionally so a newer
      // target is not discarded. This write deliberately does not touch
      // `last_event_created`.
      const terminal = Boolean(input.forceDowngrade) || DOWNGRADE_STATUSES.has(status);
      const entitlementWasWritten = terminal || ENTITLED_STATUSES.has(status);
      const providerStillPending =
        Boolean(subscription.schedule) || Boolean(subscription.pending_update);
      const cleared = !entitlementWasWritten
        ? success(undefined)
        : terminal || !providerStillPending
          ? await this.repository.clearPendingPlan(subscription.id)
          : await this.repository.clearPendingPlanIfApplied(subscription.id, resolved.plan.key);
      if (isFailure(cleared)) {
        // The entitlement already landed; a marker cleanup failure must not
        // turn a successful event into a retry.
        logWarn('billing.pending_plan_clear_failed', {
          eventId: input.eventId,
          subscriptionId: subscription.id,
        });
      }

      return { ignored: false, entitlementApplied: true };
    }

    return { ignored: false };
  }

  private async onInvoicePaid(event: Stripe.Event, claimToken: string): Promise<DispatchResult> {
    const invoice = invoicePayload(event);
    const subscriptionId = invoiceSubscriptionId(invoice);
    if (!subscriptionId) {
      log('billing.invoice_without_subscription', { eventId: event.id, invoiceId: invoice.id });
      return { ignored: true };
    }

    // Read the mirror before the provider snapshot so its generation fences a
    // same-second concurrent write (see `onSubscriptionChanged`).
    const mirrorResult = await this.repository.getSubscriptionByStripeId(subscriptionId);
    if (isFailure(mirrorResult)) throw new Error('subscription mirror read failed');
    const mirror = mirrorResult.data;

    // A pool invoice records the payment and keeps the mirror/pool current; it
    // must never apply a plan to the organization (#1511 §4.1).
    if (mirror?.licencePoolId) {
      return this.onPoolInvoicePaid(event, invoice, subscriptionId, mirror, claimToken);
    }

    const subscription = await this.retrieveSubscription(subscriptionId, null);

    // The first invoice can arrive before the completion event wrote the
    // mirror. The subscription carries the pool marker the checkout copied, so
    // sync the pool here and then record the payment. Without that marker the
    // invoice has no resolvable plan below and is logged, never retried.
    if (subscription && isSeatPoolMetadata(subscription.metadata)) {
      return this.onFirstPoolInvoicePaid({
        event,
        invoice,
        subscriptionId,
        subscription,
        claimToken,
      });
    }

    const target = await this.resolveInvoiceTarget(
      event,
      invoice,
      subscriptionId,
      mirror,
      subscription,
    );
    if (!target) return { ignored: true };
    const { subscription: current, owner, resolved } = target;

    // Reconcile the mirror from the *current* subscription (an upgrade with
    // `pending_if_incomplete` applies its price only after payment).
    const synced = await this.syncInvoiceMirror({
      eventId: event.id,
      eventCreated: event.created,
      claimToken,
      subscription: current,
      owner,
      resolved,
      mirror,
      expectedGeneration: mirror?.snapshotGeneration ?? 0,
      checkoutSessionId: mirror?.checkoutSessionId ?? null,
      applyEntitlement: ENTITLED_STATUSES.has(current.status),
    });
    if (synced?.ignored && !synced.stale) return synced;

    const checkoutSessionId =
      invoice.billing_reason === 'subscription_create' ? (mirror?.checkoutSessionId ?? null) : null;

    return this.recordInvoicePayment({
      event,
      invoice,
      subscriptionId,
      owner,
      planKey: resolved.plan.key,
      planName: resolved.plan.name,
      checkoutSessionId,
    });
  }

  /**
   * The plan mirror write for a paid invoice. The invoice is authoritative for
   * the payment row, the subscription mirror is owned by subscription events:
   * a concurrent writer already holds a snapshot at least as new, so absorb the
   * conflict and let the payment through (#1729). A retry would not help — the
   * same generation race would repeat until Stripe's retry window ends.
   * Every other answer keeps today's meaning.
   */
  private async syncInvoiceMirror(input: SubscriptionSyncInput): Promise<DispatchResult | null> {
    try {
      return await this.syncSubscription(input);
    } catch (error) {
      if (!(error instanceof MirrorSnapshotConflictError)) throw error;
      logWarn('billing.invoice_mirror_conflict', {
        eventId: input.eventId,
        subscriptionId: input.subscription.id,
      });
      return null;
    }
  }

  /**
   * Append the paid invoice to the purchase history, attributed to the
   * purchaser the mirror recorded (or the oldest current org admin). A missing
   * payer loses only the history row, never the entitlement or the mirror.
   */
  private async recordInvoicePayment(input: {
    event: Stripe.Event;
    invoice: Stripe.Invoice;
    subscriptionId: string;
    owner: ResolvedOwner;
    planKey: string;
    planName: string;
    checkoutSessionId: string | null;
  }): Promise<DispatchResult> {
    const { event, invoice, subscriptionId, owner } = input;

    let payerId: string | null;
    if (owner.owner.type === 'user') {
      payerId = owner.owner.userId;
    } else {
      // The recorded purchaser may have been purged while the organization
      // subscription keeps billing; fall back to the oldest current admin.
      if (owner.purchaserUserId) {
        payerId = owner.purchaserUserId;
      } else {
        const admin = await this.repository.findOldestOrgAdmin(owner.owner.orgId);
        if (isFailure(admin)) throw new Error('org admin lookup failed');
        payerId = admin.data;
      }
    }

    if (!payerId) {
      // Money was taken but no profile can own the history row. The entitlement
      // and mirror writes still happened; only the invoice log is lost.
      logError('billing.payments_no_attributable_user', {
        eventId: event.id,
        invoiceId: invoice.id,
        organizationId: owner.owner.type === 'org' ? owner.owner.orgId : null,
      });
      return { ignored: false };
    }

    // `payments.stripe_checkout_session_id` is UNIQUE: only the invoice that
    // created the subscription may carry it. Renewal/upgrade invoices are keyed
    // by `stripe_invoice_id` alone, otherwise the second invoice for the same
    // subscription would violate the index.
    const payment = await this.repository.insertPayment({
      userId: payerId,
      organizationId: owner.owner.type === 'org' ? owner.owner.orgId : null,
      planKey: input.planKey,
      planName: input.planName,
      amount: invoice.amount_paid,
      currency: invoice.currency.toUpperCase(),
      stripeCustomerId: objectId(invoice.customer),
      stripeSubscriptionId: subscriptionId,
      stripeInvoiceId: invoice.id,
      stripeCheckoutSessionId: input.checkoutSessionId,
      hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
      invoicePdfUrl: invoice.invoice_pdf ?? null,
      paidAt: secondsToIso(invoice.status_transitions.paid_at) ?? this.now().toISOString(),
    });

    if (isFailure(payment)) throw new Error('payment history write failed');
    if (payment.data.outcome === 'duplicate') {
      log('billing.payment_replay', { eventId: event.id, invoiceId: invoice.id });
    }

    return { ignored: false };
  }

  /**
   * The subscription and organization owner behind a pool invoice. `null` means
   * the reason was logged and the event must be ignored, never retried.
   */
  private async resolvePoolInvoiceTarget(
    event: Stripe.Event,
    subscriptionId: string,
    mirror: SubscriptionMirror,
  ): Promise<{ subscription: Stripe.Subscription; owner: ResolvedOwner } | null> {
    const subscription = await this.retrieveSubscription(subscriptionId, null);
    if (!subscription) {
      logError('billing.subscription_unresolved', {
        eventId: event.id,
        subscriptionId,
        object: 'invoice',
      });
      return null;
    }

    const owner = this.ownerFromMirror(mirror);
    if (owner?.owner.type !== 'org') {
      logError('billing.pool_owner_is_not_org', { eventId: event.id, subscriptionId });
      return null;
    }

    return { subscription, owner };
  }

  /**
   * Record the paid invoice of a seat pool and keep its mirror current. The
   * amount is the invoice total (price × seats); the plan is read only for its
   * display name, never applied to the organization.
   */
  private async onPoolInvoicePaid(
    event: Stripe.Event,
    invoice: Stripe.Invoice,
    subscriptionId: string,
    mirror: SubscriptionMirror,
    claimToken: string,
  ): Promise<DispatchResult> {
    const target = await this.resolvePoolInvoiceTarget(event, subscriptionId, mirror);
    if (!target) return { ignored: true };
    const { subscription, owner } = target;

    const synced = await this.syncSeatPool({
      eventId: event.id,
      eventCreated: event.created,
      claimToken,
      subscription,
      owner,
      mirror,
      expectedGeneration: mirror.snapshotGeneration,
      checkoutSessionId: mirror.checkoutSessionId,
      writePool: true,
    });
    // A lost claim writes nothing and stops here. A catalog gate that refuses
    // the plan leaves the pool untouched but the money was taken, so the
    // history row must still land (#1511 PR3).
    if (synced.ignored && !synced.stale && !synced.poolRefused) return synced;

    const planResult = await this.repository.getPlan(mirror.planKey);
    if (isFailure(planResult)) throw new Error('plan lookup failed');

    const checkoutSessionId =
      invoice.billing_reason === 'subscription_create' ? mirror.checkoutSessionId : null;

    return this.recordInvoicePayment({
      event,
      invoice,
      subscriptionId,
      owner,
      planKey: mirror.planKey,
      planName: planResult.data?.name ?? mirror.planKey,
      checkoutSessionId,
    });
  }

  /**
   * The first invoice of a pool subscription, before any mirror row exists. The
   * same sync writes the pool, the mirror and the quantity, so the invoice
   * payment lands in the purchase history instead of being dropped. The
   * checkout session id is unknown here: it arrives with the completion event,
   * and the payments column is unique, so this row leaves it empty.
   */
  private async onFirstPoolInvoicePaid(input: {
    event: Stripe.Event;
    invoice: Stripe.Invoice;
    subscriptionId: string;
    subscription: Stripe.Subscription;
    claimToken: string;
  }): Promise<DispatchResult> {
    const { event, invoice, subscriptionId, subscription, claimToken } = input;

    const customerId = objectId(invoice.customer);
    const owner =
      this.ownerFromMetadata(subscription.metadata) ??
      this.ownerFromMetadata(invoice.parent?.subscription_details?.metadata ?? null) ??
      (customerId ? await this.ownerFromCustomer(customerId) : null);
    if (owner?.owner.type !== 'org') {
      logError('billing.pool_owner_is_not_org', { eventId: event.id, subscriptionId });
      return { ignored: true };
    }

    const synced = await this.syncSeatPool({
      eventId: event.id,
      eventCreated: event.created,
      claimToken,
      subscription,
      owner,
      mirror: null,
      expectedGeneration: 0,
      checkoutSessionId: null,
      writePool: true,
    });
    // A lost claim writes nothing and stops here. A catalog gate that refuses
    // the plan leaves the pool untouched but the money was taken, so the
    // history row must still land (#1511 PR3).
    if (synced.ignored && !synced.stale && !synced.poolRefused) return synced;

    const planKey = subscription.metadata[METADATA_PLAN_KEY] ?? null;
    if (!planKey) {
      logError('billing.pool_plan_unresolved', { eventId: event.id, subscriptionId });
      return { ignored: true };
    }

    const planResult = await this.repository.getPlan(planKey);
    if (isFailure(planResult)) throw new Error('plan lookup failed');

    return this.recordInvoicePayment({
      event,
      invoice,
      subscriptionId,
      owner,
      planKey,
      planName: planResult.data?.name ?? planKey,
      checkoutSessionId: null,
    });
  }

  private async onInvoicePaymentProblem(
    event: Stripe.Event,
    actionRequired: boolean,
    claimToken: string,
  ): Promise<DispatchResult> {
    const invoice = invoicePayload(event);
    const subscriptionId = invoiceSubscriptionId(invoice);
    if (!subscriptionId) {
      log('billing.invoice_without_subscription', { eventId: event.id, invoiceId: invoice.id });
      return { ignored: true };
    }

    if (actionRequired) {
      log('billing.invoice_action_required', {
        eventId: event.id,
        invoiceId: invoice.id,
      });
    }

    // Read the mirror before the provider snapshot so its generation fences a
    // same-second concurrent write.
    const mirrorResult = await this.repository.getSubscriptionByStripeId(subscriptionId);
    if (isFailure(mirrorResult)) throw new AppError('INTERNAL_SERVER');
    const mirror = mirrorResult.data;
    if (!mirror) {
      logError('billing.subscription_unresolved', {
        eventId: event.id,
        subscriptionId,
        object: 'invoice',
      });
      return { ignored: true };
    }
    if (event.created < mirror.lastEventCreated) {
      log('billing.webhook_out_of_order', {
        eventId: event.id,
        subscriptionId,
        eventCreated: event.created,
        lastEventCreated: mirror.lastEventCreated,
      });
      return { ignored: true };
    }

    // A pool's payment problem changes only its mirror status; the paid pool
    // count stays, and no plan is applied to the organization.
    if (mirror.licencePoolId) {
      const target = await this.resolvePoolInvoiceTarget(event, subscriptionId, mirror);
      if (!target) return { ignored: true };
      return this.syncSeatPool({
        eventId: event.id,
        eventCreated: event.created,
        claimToken,
        subscription: target.subscription,
        owner: target.owner,
        mirror,
        expectedGeneration: mirror.snapshotGeneration,
        checkoutSessionId: mirror.checkoutSessionId,
        writePool: true,
      });
    }

    const target = await this.resolveInvoiceTarget(
      event,
      invoice,
      subscriptionId,
      mirror,
      await this.retrieveSubscription(subscriptionId, null),
    );
    if (!target) return { ignored: true };
    const { subscription, owner, resolved } = target;

    // D14: a failed or 3DS-pending payment keeps access. The mirror follows the
    // **current** subscription status: `past_due`/`active` re-apply the same
    // plan, while `incomplete` leaves the entitlement untouched.
    return this.syncSubscription({
      eventId: event.id,
      eventCreated: event.created,
      claimToken,
      subscription,
      owner,
      resolved,
      mirror,
      expectedGeneration: mirror.snapshotGeneration,
      checkoutSessionId: mirror.checkoutSessionId,
      applyEntitlement: true,
    });
  }

  private async applyEntitlement(
    owner: EntitlementOwner,
    resolved: ResolvedPlan,
    status: string,
    fence: EntitlementFence,
    forceDowngrade?: boolean,
  ): Promise<ServiceResult<EntitlementApplyOutcome>> {
    if (forceDowngrade || DOWNGRADE_STATUSES.has(status)) {
      // A duplicate subscription that was refused at activation can be
      // cancelled later (§5.5 manual refund). Its `deleted` event must not
      // downgrade an owner who still pays for the *other*, active subscription.
      const active = await this.repository.findActiveSubscription(owner, this.livemode);
      if (isFailure(active)) return active;

      if (active.data && active.data.stripeSubscriptionId !== fence.stripeSubscriptionId) {
        logWarn('billing.downgrade_skipped_active_subscription', {
          subscriptionId: fence.stripeSubscriptionId,
          activeSubscriptionId: active.data.stripeSubscriptionId,
          ownerType: owner.type,
        });
        return success('applied');
      }

      return this.entitlements.downgradeToFreeFenced(owner, resolved.plan.key, fence);
    }
    if (ENTITLED_STATUSES.has(status)) {
      return this.entitlements.applyPlanFenced(owner, resolved.plan.key, fence);
    }
    // `incomplete` and anything unknown: keep the previous plan until the
    // invoice is paid or the subscription is deleted.
    return success('applied');
  }

  /**
   * The subscription, owner and plan behind an invoice event. Both invoice
   * handlers resolve them the same way; `null` means the reason was logged and
   * the event is ignored. The subscription is passed in because the caller
   * already retrieved it to detect a pool invoice.
   */
  private async resolveInvoiceTarget(
    event: Stripe.Event,
    invoice: Stripe.Invoice,
    subscriptionId: string,
    mirror: SubscriptionMirror | null,
    subscription: Stripe.Subscription | null,
  ): Promise<{
    subscription: Stripe.Subscription;
    owner: ResolvedOwner;
    resolved: ResolvedPlan;
  } | null> {
    if (!subscription) {
      logError('billing.subscription_unresolved', {
        eventId: event.id,
        subscriptionId,
        object: 'invoice',
      });
      return null;
    }

    const customerId = objectId(invoice.customer);
    const owner =
      this.ownerFromMirror(mirror) ??
      this.ownerFromMetadata(subscription.metadata) ??
      this.ownerFromMetadata(invoice.parent?.subscription_details?.metadata ?? null) ??
      (customerId ? await this.ownerFromCustomer(customerId) : null);
    if (!owner) {
      logError('billing.owner_unresolved', {
        eventId: event.id,
        objectId: invoice.id,
        object: 'invoice',
      });
      return null;
    }

    const resolved = await this.resolvePlan(subscription, subscription.metadata, owner);
    if (!resolved) {
      logError('billing.price_unmapped', { eventId: event.id, subscriptionId });
      return null;
    }

    return { subscription, owner, resolved };
  }

  /** Owner priority (§6.4): mirror → metadata → customer mapping. */
  private ownerFromMirror(mirror: SubscriptionMirror | null): ResolvedOwner | null {
    if (!mirror) return null;
    if (mirror.organizationId) {
      return {
        owner: { type: 'org', orgId: mirror.organizationId },
        purchaserUserId: mirror.purchaserUserId,
      };
    }
    if (mirror.userId) {
      return {
        owner: { type: 'user', userId: mirror.userId },
        purchaserUserId: mirror.userId,
      };
    }
    return null;
  }

  private ownerFromMetadata(metadata: Stripe.Metadata | null | undefined): ResolvedOwner | null {
    if (!metadata) return null;

    const ownerType = metadata[METADATA_OWNER_TYPE];
    const userId = metadata[METADATA_USER_ID] || null;
    const orgId = metadata[METADATA_ORG_ID] || null;

    if (ownerType === 'org' && orgId) {
      return { owner: { type: 'org', orgId }, purchaserUserId: userId };
    }
    if (ownerType === 'user' && userId) {
      return { owner: { type: 'user', userId }, purchaserUserId: userId };
    }
    return null;
  }

  private async ownerFromCustomer(stripeCustomerId: string): Promise<ResolvedOwner | null> {
    const customer = await this.repository.findCustomerByStripeId(stripeCustomerId, this.livemode);
    if (isFailure(customer)) throw new Error('customer lookup failed');
    if (!customer.data) return null;

    if (customer.data.organizationId) {
      return {
        owner: { type: 'org', orgId: customer.data.organizationId },
        purchaserUserId: null,
      };
    }
    if (customer.data.userId) {
      return {
        owner: { type: 'user', userId: customer.data.userId },
        purchaserUserId: customer.data.userId,
      };
    }
    return null;
  }

  private async ensureCustomer(
    stripeCustomerId: string,
    owner: ResolvedOwner,
  ): Promise<ServiceResult<CustomerRow>> {
    return this.repository.ensureCustomer({
      stripeCustomerId,
      userId: owner.owner.type === 'user' ? owner.owner.userId : null,
      organizationId: owner.owner.type === 'org' ? owner.owner.orgId : null,
      livemode: this.livemode,
    });
  }

  /**
   * Plan resolution (§6.5): mapped Price first, then our own metadata
   * re-validated against the catalog. A manager plan never attaches to a user
   * (ADR-0007); a student plan never attaches to an organization.
   */
  private async resolvePlan(
    subscription: Stripe.Subscription,
    metadata: Stripe.Metadata | null | undefined,
    owner: ResolvedOwner,
    options: { allowInactive?: boolean } = {},
  ): Promise<ResolvedPlan | null> {
    const priceId = firstPriceId(subscription);
    if (!priceId) return null;

    const resolved = async (planKey: string | null | undefined): Promise<ResolvedPlan | null> => {
      if (!planKey) return null;
      const plan = await this.repository.getPlan(planKey);
      if (isFailure(plan)) throw new Error('plan lookup failed');
      if (!plan.data || !this.planMatchesOwner(plan.data, owner)) return null;
      if (!plan.data.isActive && !options.allowInactive) return null;
      return { plan: plan.data, priceId };
    };

    // 1. The current sellable mapping wins.
    const listed = await this.repository.findPrice(priceId, this.livemode);
    if (isFailure(listed)) throw new Error('price lookup failed');
    const fromMap = await resolved(listed.data?.active ? listed.data.planKey : null);
    if (fromMap) return fromMap;

    // 2. A Price rotated out of `stripe_prices` still carries its plan metadata,
    //    which checkout wrote at creation. The Price is authoritative; the
    //    subscription metadata goes stale after an in-app plan change.
    const fromPrice = await this.planKeyFromPriceMetadata(priceId);
    const resolvedFromPrice = await resolved(fromPrice);
    if (resolvedFromPrice) {
      logError('billing.price_unmapped', {
        subscriptionId: subscription.id,
        priceId,
        planKey: fromPrice,
        fallback: 'price_metadata',
      });
      return resolvedFromPrice;
    }

    // 3. Last resort: the subscription's own metadata (survives session expiry).
    const metadataPlanKey = metadata?.[METADATA_PLAN_KEY];
    const fromMetadata = await resolved(metadataPlanKey);
    if (fromMetadata) {
      logError('billing.price_unmapped', {
        subscriptionId: subscription.id,
        priceId,
        planKey: metadataPlanKey,
        fallback: 'subscription_metadata',
      });
    }
    return fromMetadata;
  }

  /**
   * Plan key written on the Price at bootstrap. A deleted Price is a permanent
   * `resource_missing` and falls through to the metadata fallback; any other
   * error is transient and must make the webhook retry rather than apply a
   * possibly stale plan from the subscription metadata.
   */
  private async planKeyFromPriceMetadata(priceId: string): Promise<string | null> {
    try {
      const price = await this.client.prices.retrieve(priceId);
      return price.metadata[METADATA_PLAN_KEY] ?? null;
    } catch (error) {
      if (isRecord(error) && readString(error, 'code') === 'resource_missing') return null;
      throw error;
    }
  }

  private planMatchesOwner(plan: CatalogPlan, owner: ResolvedOwner): boolean {
    const isOrgPlan = plan.scope === 'organization';
    return owner.owner.type === 'org' ? isOrgPlan : !isOrgPlan;
  }

  /**
   * Always use the current subscription snapshot. A deleted subscription is
   * still retrievable; if Stripe has already pruned it, fall back to the event
   * payload for `customer.subscription.deleted`.
   */
  private async retrieveSubscription(
    subscriptionId: string,
    fallback: Stripe.Subscription | null,
  ): Promise<Stripe.Subscription | null> {
    try {
      return await this.client.subscriptions.retrieve(subscriptionId);
    } catch (error) {
      if (fallback && isResourceMissing(error)) {
        logWarn('billing.subscription_retrieve_missing', { subscriptionId });
        return fallback;
      }
      throw error;
    }
  }

  /** Throws on a transient read failure so the event is retried. */
  private async ensureClaimOwner(eventId: string, claimToken: string): Promise<boolean> {
    const result = await this.repository.isClaimOwner(eventId, claimToken);
    if (isFailure(result)) throw new Error('claim ownership check failed');
    return result.data;
  }

  private async finish(event: Stripe.Event, claimToken: string, ignored: boolean): Promise<void> {
    const result = await this.repository.finishEvent(
      event.id,
      claimToken,
      ignored ? 'ignored' : 'processed',
    );
    if (isFailure(result)) {
      // Side effects already happened. Leaving the row `processing` means a
      // Stripe retry is answered as a duplicate (200), which is safer than
      // making Stripe retry a change that already applied.
      logWarn('billing.webhook_finish_failed', { eventId: event.id });
    }
  }

  private async markFailed(
    event: Stripe.Event,
    claimToken: string,
    message: string,
  ): Promise<void> {
    try {
      const result = await this.repository.finishEvent(event.id, claimToken, 'failed', message);
      if (isFailure(result)) {
        logWarn('billing.webhook_mark_failed_failed', { eventId: event.id });
      }
    } catch {
      logWarn('billing.webhook_mark_failed_failed', { eventId: event.id });
    }
  }
}
