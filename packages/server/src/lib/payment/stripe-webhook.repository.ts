import { ORG_ADMIN_ROLE } from '@studiq/authz';
import {
  type PaymentHistoryWriter,
  type PaymentRecordResult,
  paymentHistoryWriter,
} from '@studiq/server/lib/payment/payment-history.repository';
import { isTotalFloorViolation } from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import {
  type CatalogPlan,
  type ListedPrice,
  clearSubscriptionPendingPlan,
  readCatalogPlan,
} from '@studiq/server/lib/payment/stripe-repository';
import { failure, success, type ServiceResult } from '@studiq/server/lib/service-result';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Service-role persistence for the Stripe webhook (#662 §6).
 *
 * The webhook is unauthenticated, so every read and write here runs on the
 * service-role client: `profiles`/`organizations` entitlement writes are
 * revoked for `authenticated`, and `stripe_webhook_events`, `stripe_prices`
 * and `billing_customers` have no client grants at all.
 *
 * The repository exists so `StripeWebhookService` can be unit-tested with a
 * plain fake, the same way `StripePaymentGateway` takes an injected
 * `StripeClient`. It never decides domain rules — only reads/writes rows.
 */

export type WebhookEventStatus = 'processing' | 'processed' | 'ignored' | 'failed';

/**
 * - `claimed`: a new event row was inserted, run the handler.
 * - `duplicate`: already processed/ignored → 200 without writes.
 * - `retry`: a previous claim was abandoned → re-run the handler.
 * - `busy`: another delivery still owns a live processing lease → the caller
 *   must return a retryable non-2xx so Stripe keeps trying.
 *
 * `receivedAt` is the claim-lease token: it is renewed on every claim and
 * `finishEvent` only completes the row if the token still matches. That fences
 * a slow original handler out of the row after another delivery reclaimed it.
 */
export interface WebhookEventClaim {
  outcome: 'claimed' | 'duplicate' | 'retry' | 'busy';
  receivedAt: string | null;
}

export interface WebhookEventInput {
  id: string;
  type: string;
  livemode: boolean;
  apiVersion: string | null;
  eventCreated: number;
}

export interface CustomerRow {
  id: string;
  stripeCustomerId: string;
  userId: string | null;
  organizationId: string | null;
  livemode: boolean;
}

export interface EnsureCustomerInput {
  stripeCustomerId: string;
  userId: string | null;
  organizationId: string | null;
  livemode: boolean;
}

export interface SubscriptionMirror {
  id: string;
  stripeSubscriptionId: string;
  billingCustomerId: string;
  userId: string | null;
  organizationId: string | null;
  purchaserUserId: string | null;
  checkoutSessionId: string | null;
  planKey: string;
  priceId: string;
  status: string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  cancelAt: string | null;
  canceledAt: string | null;
  /** Non-null when this row bills a seat pool (#1511). */
  licencePoolId: string | null;
  /** Paid seats: 1 for a plan row, N for a pool row. */
  quantity: number;
  /** Display marker of a reduction scheduled for `pendingQuantityAt`. */
  pendingQuantity: number | null;
  pendingQuantityAt: string | null;
  /** Display marker of a tier move scheduled for `currentPeriodEnd`. */
  pendingPlanKey: string | null;
  lastEventCreated: number;
  /** Write-order tiebreaker for same-second events. */
  snapshotGeneration: number;
  livemode: boolean;
}

/**
 * The mirror write omits the row identity and the freshness fields it receives
 * separately, and adds the event timestamps the CAS needs. Deriving it from
 * `SubscriptionMirror` keeps the two shapes in one place.
 */
export type SubscriptionUpsert = Omit<
  SubscriptionMirror,
  | 'id'
  | 'lastEventCreated'
  | 'snapshotGeneration'
  | 'livemode'
  // The pending-reduction marker is display-only and is never part of a
  // provider snapshot, so a mirror write must leave it in place.
  | 'pendingQuantity'
  | 'pendingQuantityAt'
  // The same rule for the scheduled tier-move marker.
  | 'pendingPlanKey'
> & {
  /** Value written to the row (`max(existing, event.created)`). */
  lastEventCreated: number;
  /**
   * The event's own timestamp. The write is conditional on
   * `last_event_created <= eventCreated`, so an older event can never overwrite
   * a newer snapshot. Equal timestamps are ordered by `expectedGeneration`.
   */
  eventCreated: number;
  /**
   * Generation read before the Stripe snapshot was retrieved. The update only
   * lands while the mirror still carries it; a concurrent write bumps the row
   * and makes this attempt a `conflict` (retryable) instead of overwriting a
   * fresher snapshot.
   */
  expectedGeneration: number;
  livemode: boolean;
};

/**
 * - `applied`: this snapshot owns the mirror; `generation` is what it wrote.
 * - `stale`: the event itself is older than the mirror; skip it.
 * - `conflict`: a concurrent writer changed the mirror after we read it. The
 *   caller must retry the delivery rather than apply a possibly older snapshot
 *   (this is what stops a same-second cancellation from being dropped).
 */
export interface SubscriptionSyncResult {
  outcome: 'applied' | 'stale' | 'conflict';
  /** `snapshot_generation` written by this call; null unless `applied`. */
  generation: number | null;
}

export interface ActiveSubscriptionRef {
  stripeSubscriptionId: string;
  planKey: string;
}

/** The product row a pool subscription bills. */
export interface SeatPoolUpsert {
  organizationId: string;
  planKey: string;
  /** Paid seats; the subscription's line-item quantity. */
  total: number;
}

/**
 * The pool write's answer. `overAssigned` is set when
 * `org_seat_pools_total_not_below_assigned` refused the write because the
 * provider now bills fewer seats than are assigned; `total` stays as it was.
 */
export interface SeatPoolWriteResult {
  id: string;
  overAssigned?: { assigned: number };
}

/**
 * What the atomic revoke did. `replacement` means another live subscription
 * still pays the pool; `missing` means the pool row no longer exists. Both
 * leave the assignments and the total untouched.
 */
export type SeatPoolRevokeOutcome = 'revoked' | 'replacement' | 'missing';

export interface PaymentRowInput {
  userId: string;
  organizationId: string | null;
  planKey: string;
  planName: string;
  amount: number;
  currency: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  /** Null for a one-off Checkout payment (a paid seat delta). */
  stripeInvoiceId: string | null;
  stripeCheckoutSessionId: string | null;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  paidAt: string;
}

export interface StripeWebhookRepository {
  claimEvent(input: WebhookEventInput): Promise<ServiceResult<WebhookEventClaim>>;
  finishEvent(
    id: string,
    receivedAt: string,
    status: Exclude<WebhookEventStatus, 'processing'>,
    error?: string,
  ): Promise<ServiceResult<void>>;

  getSubscriptionByStripeId(id: string): Promise<ServiceResult<SubscriptionMirror | null>>;
  findCustomerByStripeId(
    stripeCustomerId: string,
    livemode: boolean,
  ): Promise<ServiceResult<CustomerRow | null>>;
  ensureCustomer(input: EnsureCustomerInput): Promise<ServiceResult<CustomerRow>>;
  upsertSubscription(input: SubscriptionUpsert): Promise<ServiceResult<SubscriptionSyncResult>>;
  /**
   * Write the product truth of a pool: `org_seat_pools.total` is the paid seat
   * count. An upsert on `(organization_id, plan_key)` keeps a replay identical
   * and a quantity change in place without touching `assigned`.
   */
  upsertSeatPool(input: SeatPoolUpsert): Promise<ServiceResult<SeatPoolWriteResult>>;
  /**
   * The pool row id, created at zero seats when it does not exist yet. The
   * webhook calls this before the mirror write so the mirror can carry
   * `licence_pool_id`; it deliberately never sets a total, so a snapshot that
   * loses the mirror CAS cannot move a pool a newer one owns.
   */
  ensureSeatPool(input: Omit<SeatPoolUpsert, 'total'>): Promise<ServiceResult<{ id: string }>>;
  /**
   * The tier the pool row itself holds, or `null` when the row is gone. A tier
   * move is decided from this and not from the mirror, because the mirror write
   * that precedes the pool write already names the resolved tier (#1511 PR5).
   */
  findSeatPoolPlanKey(poolId: string): Promise<ServiceResult<string | null>>;
  /**
   * End a pool's licence (#1511 PR3, PR4): refuse when a replacement
   * subscription still pays the pool, delete every assignment and set
   * `total = 0`, all in one transaction under a pool-row lock. `replacement`
   * and `missing` mean nothing was written; the guard is no longer a
   * JavaScript read before a separate write.
   */
  revokeSeatPool(
    poolId: string,
    stripeSubscriptionId: string,
    livemode: boolean,
  ): Promise<ServiceResult<SeatPoolRevokeOutcome>>;
  attachCheckoutSession(
    stripeSubscriptionId: string,
    checkoutSessionId: string,
  ): Promise<ServiceResult<void>>;
  /**
   * Clear the display-only pending marker when the plan it described actually
   * landed. Conditional on the marker still equalling `planKey`, so a newer
   * scheduled change is never discarded. Never touches `last_event_created`.
   */
  clearPendingPlanIfApplied(
    stripeSubscriptionId: string,
    planKey: string,
  ): Promise<ServiceResult<void>>;
  /** Clear any marker for a subscription that no longer exists. */
  clearPendingPlan(stripeSubscriptionId: string): Promise<ServiceResult<void>>;
  findActiveSubscription(
    owner: { type: 'user'; userId: string } | { type: 'org'; orgId: string },
    livemode: boolean,
  ): Promise<ServiceResult<ActiveSubscriptionRef | null>>;

  /** True while `receivedAt` is still the current claim lease for the event. */
  isClaimOwner(eventId: string, receivedAt: string): Promise<ServiceResult<boolean>>;

  getPlan(planKey: string): Promise<ServiceResult<CatalogPlan | null>>;
  findPrice(priceId: string, livemode: boolean): Promise<ServiceResult<ListedPrice | null>>;

  insertPayment(input: PaymentRowInput): Promise<ServiceResult<PaymentRecordResult>>;
  /** Mark the one-off payment of a seat-increase Checkout Session refunded. */
  markPaymentRefunded(stripeCheckoutSessionId: string): Promise<ServiceResult<void>>;
  /**
   * The plan-change Checkout Sessions whose price update already applied for
   * this subscription. A second paid session must be refunded instead of
   * re-applying a change another session already owns.
   */
  findAppliedCheckoutSessions(stripeSubscriptionId: string): Promise<ServiceResult<string[]>>;
  /**
   * Mark the plan-change payment applied only while this session still holds
   * the subscription's claim. One locked statement in the database, so a
   * takeover cannot interleave between the claim check and the marker write.
   * `false` means the claim moved to another session and nothing was written.
   */
  markPlanChangeApplied(
    stripeSubscriptionId: string,
    checkoutSessionId: string,
  ): Promise<ServiceResult<boolean>>;
  /**
   * Take the per-subscription completion claim: only the delivery that holds it
   * may move the provider. A null, own, or older-than-`staleBefore` claim is
   * replaceable. Returns whether this call wrote the claim; `false` means
   * another delivery holds a live one.
   */
  claimPlanChange(
    stripeSubscriptionId: string,
    checkoutSessionId: string,
    staleBefore: string,
  ): Promise<ServiceResult<boolean>>;
  /** Release the claim when this session still holds it. */
  releasePlanChangeClaim(
    stripeSubscriptionId: string,
    checkoutSessionId: string,
  ): Promise<ServiceResult<void>>;
  findOldestOrgAdmin(orgId: string): Promise<ServiceResult<string | null>>;
}

const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'];

/**
 * A `processing` claim older than this is treated as abandoned (the process
 * crashed / was killed / could not even mark the row `failed`). Stripe retries
 * for up to three days, so reclaiming the row is what stops an event from being
 * lost forever. Every handler writes absolute values, so a re-run is safe.
 */
const PROCESSING_LEASE_MS = 5 * 60 * 1000;

type CustomerRowShape = Pick<
  Database['public']['Tables']['billing_customers']['Row'],
  'id' | 'stripe_customer_id' | 'user_id' | 'organization_id' | 'livemode'
>;

function mapCustomer(row: CustomerRowShape): CustomerRow {
  return {
    id: row.id,
    stripeCustomerId: row.stripe_customer_id,
    userId: row.user_id,
    organizationId: row.organization_id,
    livemode: row.livemode,
  };
}

function mapSubscription(
  row: Database['public']['Tables']['billing_subscriptions']['Row'],
): SubscriptionMirror {
  return {
    id: row.id,
    stripeSubscriptionId: row.stripe_subscription_id,
    billingCustomerId: row.billing_customer_id,
    userId: row.user_id,
    organizationId: row.organization_id,
    purchaserUserId: row.purchaser_user_id,
    checkoutSessionId: row.checkout_session_id,
    planKey: row.plan_key,
    priceId: row.price_id,
    status: row.status,
    currentPeriodStart: row.current_period_start,
    currentPeriodEnd: row.current_period_end,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    cancelAt: row.cancel_at,
    canceledAt: row.canceled_at,
    licencePoolId: row.licence_pool_id,
    quantity: row.quantity,
    pendingQuantity: row.pending_quantity,
    pendingQuantityAt: row.pending_quantity_at,
    pendingPlanKey: row.pending_plan_key,
    lastEventCreated: row.last_event_created,
    snapshotGeneration: row.snapshot_generation,
    livemode: row.livemode,
  };
}

type PriceRowShape = Pick<
  Database['public']['Tables']['stripe_prices']['Row'],
  'plan_key' | 'stripe_price_id' | 'currency' | 'unit_amount' | 'interval' | 'active'
>;

function mapPrice(row: PriceRowShape): ListedPrice {
  return {
    planKey: row.plan_key,
    stripePriceId: row.stripe_price_id,
    currency: row.currency,
    unitAmount: row.unit_amount,
    interval: row.interval,
    active: row.active,
  };
}

export class SupabaseStripeWebhookRepository implements StripeWebhookRepository {
  constructor(
    private readonly createAdminClient: () => SupabaseClient<Database> = createServiceClient,
    private readonly payments: PaymentHistoryWriter = paymentHistoryWriter,
  ) {}

  async claimEvent(input: WebhookEventInput): Promise<ServiceResult<WebhookEventClaim>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('stripe_webhook_events')
      .insert({
        id: input.id,
        type: input.type,
        api_version: input.apiVersion,
        livemode: input.livemode,
        event_created: input.eventCreated,
      })
      .select('id, received_at')
      .maybeSingle();

    if (!error && data) {
      return success({ outcome: 'claimed', receivedAt: data.received_at });
    }
    if (!error) return failure('INTERNAL_SERVER');
    if (error.code !== '23505') return toDbFailure(error);

    // The event id is the dedupe key. A `failed` row is retried (Stripe's own
    // retry or a manual replay); a `processing` row is retried only once its
    // lease expired, so a crashed worker does not strand the event while two
    // concurrent deliveries still cannot both run the handler. Anything else is
    // a duplicate and must return 200 so Stripe stops retrying.
    const { data: existing, error: readError } = await supabase
      .from('stripe_webhook_events')
      .select('status, received_at')
      .eq('id', input.id)
      .maybeSingle();

    if (readError) return toDbFailure(readError);
    if (!existing) return failure('INTERNAL_SERVER');

    const isFailed = existing.status === 'failed';
    const isProcessing = existing.status === 'processing';
    const isStaleProcessing =
      isProcessing && Date.now() - new Date(existing.received_at).getTime() >= PROCESSING_LEASE_MS;
    if (!isFailed && !isStaleProcessing) {
      // A live processing lease is not a duplicate: the other worker may fail.
      // Return a retryable outcome so Stripe keeps this delivery alive.
      return success({
        outcome: isProcessing ? 'busy' : 'duplicate',
        receivedAt: null,
      });
    }

    // Conditional write = compare-and-swap: the loser of a concurrent retry
    // sees 0 updated rows. Updating `received_at` renews the lease, so a second
    // retry cannot pass the `.lt(staleBefore)` guard again.
    let claim = supabase
      .from('stripe_webhook_events')
      .update({ status: 'processing', error: null, received_at: new Date().toISOString() })
      .eq('id', input.id)
      .eq('status', existing.status);

    claim = isFailed
      ? claim
      : claim.lt('received_at', new Date(Date.now() - PROCESSING_LEASE_MS).toISOString());

    const { data: reclaimed, error: retryError } = await claim.select('id, received_at');

    if (retryError) return toDbFailure(retryError);
    const [reclaimedRow] = dbRows(reclaimed);
    if (!reclaimedRow) {
      // Another delivery won the reclaim race and owns the new lease.
      return success({ outcome: 'busy', receivedAt: null });
    }

    return success({ outcome: 'retry', receivedAt: reclaimedRow.received_at });
  }

  async finishEvent(
    id: string,
    receivedAt: string,
    status: Exclude<WebhookEventStatus, 'processing'>,
    error?: string,
  ): Promise<ServiceResult<void>> {
    const supabase = this.createAdminClient();
    const { error: writeError } = await supabase
      .from('stripe_webhook_events')
      .update({
        status,
        error: error ?? null,
        processed_at: status === 'failed' ? null : new Date().toISOString(),
      })
      .eq('id', id)
      // Fence on the claim lease: a slow original handler that lost the row to
      // a reclaim must not overwrite the newer attempt's result.
      .eq('received_at', receivedAt);

    if (writeError) return toDbFailure(writeError);
    return success(undefined);
  }

  async getSubscriptionByStripeId(id: string): Promise<ServiceResult<SubscriptionMirror | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('billing_subscriptions')
      .select('*')
      .eq('stripe_subscription_id', id)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data ? mapSubscription(data) : null);
  }

  async findCustomerByStripeId(
    stripeCustomerId: string,
    livemode: boolean,
  ): Promise<ServiceResult<CustomerRow | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('billing_customers')
      .select('id, stripe_customer_id, user_id, organization_id, livemode')
      .eq('stripe_customer_id', stripeCustomerId)
      .eq('livemode', livemode)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data ? mapCustomer(data) : null);
  }

  async ensureCustomer(input: EnsureCustomerInput): Promise<ServiceResult<CustomerRow>> {
    const byStripeId = await this.findCustomerByStripeId(input.stripeCustomerId, input.livemode);
    if (!byStripeId.success) return byStripeId;
    if (byStripeId.data) return success(byStripeId.data);

    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('billing_customers')
      .insert({
        user_id: input.userId,
        organization_id: input.organizationId,
        stripe_customer_id: input.stripeCustomerId,
        livemode: input.livemode,
      })
      .select('id, stripe_customer_id, user_id, organization_id, livemode')
      .maybeSingle();

    if (!error && data) return success(mapCustomer(data));
    if (!error) return failure('INTERNAL_SERVER');
    if (error.code !== '23505') return toDbFailure(error);

    // Either another event created the same customer mapping, or the owner
    // already had one from checkout. Re-read by stripe id first, then by owner;
    // the owner/mode unique index is the authority.
    const raced = await this.findCustomerByStripeId(input.stripeCustomerId, input.livemode);
    if (raced.success && raced.data) return success(raced.data);

    const ownerColumn = input.userId ? 'user_id' : 'organization_id';
    const ownerValue = input.userId ?? input.organizationId;
    if (!ownerValue) return failure('INTERNAL_SERVER');

    const { data: ownerRow, error: ownerError } = await supabase
      .from('billing_customers')
      .select('id, stripe_customer_id, user_id, organization_id, livemode')
      .eq(ownerColumn, ownerValue)
      .eq('livemode', input.livemode)
      .maybeSingle();

    if (ownerError) return toDbFailure(ownerError);
    if (ownerRow) {
      // The owner is already mapped to a different Stripe customer. Returning
      // that row would attach a new customer's events to the old owner.
      if (ownerRow.stripe_customer_id !== input.stripeCustomerId) return failure('CONFLICT');
      return success(mapCustomer(ownerRow));
    }

    return failure('INTERNAL_SERVER');
  }

  /**
   * Freshness-conditional write. `last_event_created <= event.created` is
   * evaluated by Postgres against the row at update time, so two events that
   * both read the same old mirror cannot let the older one win.
   */
  async upsertSubscription(
    input: SubscriptionUpsert,
  ): Promise<ServiceResult<SubscriptionSyncResult>> {
    const supabase = this.createAdminClient();
    const nextGeneration = input.expectedGeneration + 1;
    const payload = {
      stripe_subscription_id: input.stripeSubscriptionId,
      billing_customer_id: input.billingCustomerId,
      user_id: input.userId,
      organization_id: input.organizationId,
      purchaser_user_id: input.purchaserUserId,
      checkout_session_id: input.checkoutSessionId,
      plan_key: input.planKey,
      price_id: input.priceId,
      billing_cycle: 'monthly',
      status: input.status,
      current_period_start: input.currentPeriodStart,
      current_period_end: input.currentPeriodEnd,
      cancel_at_period_end: input.cancelAtPeriodEnd,
      cancel_at: input.cancelAt,
      canceled_at: input.canceledAt,
      licence_pool_id: input.licencePoolId ?? null,
      quantity: input.quantity,
      last_event_created: input.lastEventCreated,
      snapshot_generation: nextGeneration,
      livemode: input.livemode,
    };

    const conditionalUpdate = () =>
      supabase
        .from('billing_subscriptions')
        .update(payload)
        .eq('stripe_subscription_id', input.stripeSubscriptionId)
        .eq('snapshot_generation', input.expectedGeneration)
        .lte('last_event_created', input.eventCreated)
        .select('id, snapshot_generation');

    // A zero-row write is either an older event (`stale`, ignore) or a
    // concurrent same-second writer that moved the generation (`conflict`,
    // retry the delivery). Never guess: read the row and classify.
    const classifyUnapplied = async (): Promise<ServiceResult<SubscriptionSyncResult>> => {
      const { data, error } = await supabase
        .from('billing_subscriptions')
        .select('last_event_created')
        .eq('stripe_subscription_id', input.stripeSubscriptionId)
        .maybeSingle();
      if (error) return toDbFailure(error);
      if (!data) return failure('INTERNAL_SERVER');
      if (data.last_event_created > input.eventCreated) {
        return success({ outcome: 'stale', generation: null });
      }
      return success({ outcome: 'conflict', generation: null });
    };

    const existing = await conditionalUpdate();
    if (existing.error) return toDbFailure(existing.error);
    const appliedRow = dbRows(existing.data).at(0);
    if (appliedRow) {
      return success({ outcome: 'applied', generation: appliedRow.snapshot_generation });
    }

    const current = await supabase
      .from('billing_subscriptions')
      .select('id')
      .eq('stripe_subscription_id', input.stripeSubscriptionId)
      .maybeSingle();
    if (current.error) return toDbFailure(current.error);
    if (current.data) return classifyUnapplied();

    const inserted = await supabase
      .from('billing_subscriptions')
      .insert(payload)
      .select('id, snapshot_generation')
      .maybeSingle();
    if (!inserted.error && inserted.data) {
      return success({ outcome: 'applied', generation: inserted.data.snapshot_generation });
    }
    if (inserted.error && inserted.error.code !== '23505') return toDbFailure(inserted.error);
    if (inserted.error?.message.includes('billing_subscriptions_one_active')) {
      return failure('CONFLICT');
    }

    // The row appeared between the read and the insert. Retry the conditional
    // update once; 0 rows now means a newer generation or an older event.
    const retried = await conditionalUpdate();
    if (retried.error) return toDbFailure(retried.error);
    const retriedRow = dbRows(retried.data).at(0);
    if (retriedRow) {
      return success({ outcome: 'applied', generation: retriedRow.snapshot_generation });
    }
    return classifyUnapplied();
  }

  /**
   * The pool's paid seat count. `assigned` is deliberately absent: the trigger
   * owns it, and an upsert must never rewrite it.
   */
  async upsertSeatPool(input: SeatPoolUpsert): Promise<ServiceResult<SeatPoolWriteResult>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('org_seat_pools')
      .upsert(
        {
          organization_id: input.organizationId,
          plan_key: input.planKey,
          total: input.total,
        },
        { onConflict: 'organization_id,plan_key' },
      )
      .select('id')
      .maybeSingle();

    if (error) {
      // A provider quantity below the assignments is not a broken event: the
      // mirror already carries the truth and the pool cannot shrink under its
      // seats. Answer the refusal so the caller can log and leave `total`
      // alone instead of making Stripe retry for days.
      if (isTotalFloorViolation(error)) {
        const { data: current } = await supabase
          .from('org_seat_pools')
          .select('id, assigned')
          .eq('organization_id', input.organizationId)
          .eq('plan_key', input.planKey)
          .maybeSingle();
        if (current)
          return success({ id: current.id, overAssigned: { assigned: current.assigned } });
      }
      return toDbFailure(error);
    }
    if (!data) return failure('INTERNAL_SERVER');
    return success({ id: data.id });
  }

  /**
   * The pool's row id, without touching `total` or `assigned`. Read first so an
   * existing pool is never rewritten; the insert only lands when the row is
   * missing, and a concurrent insert falls through to a second read.
   */
  async ensureSeatPool(
    input: Omit<SeatPoolUpsert, 'total'>,
  ): Promise<ServiceResult<{ id: string }>> {
    const supabase = this.createAdminClient();
    const read = () =>
      supabase
        .from('org_seat_pools')
        .select('id')
        .eq('organization_id', input.organizationId)
        .eq('plan_key', input.planKey)
        .maybeSingle();

    const existing = await read();
    if (existing.error) return toDbFailure(existing.error);
    if (existing.data) return success({ id: existing.data.id });

    const inserted = await supabase
      .from('org_seat_pools')
      .insert({
        organization_id: input.organizationId,
        plan_key: input.planKey,
        total: 0,
      })
      .select('id')
      .maybeSingle();
    if (!inserted.error && inserted.data) return success({ id: inserted.data.id });
    if (inserted.error && inserted.error.code !== '23505') return toDbFailure(inserted.error);
    if (!inserted.error) return failure('INTERNAL_SERVER');

    const raced = await read();
    if (raced.error) return toDbFailure(raced.error);
    if (!raced.data) return failure('INTERNAL_SERVER');
    return success({ id: raced.data.id });
  }

  /**
   * The tier the pool row itself holds. The caller compares it with the tier
   * the provider bills, so a rekey that a crash or a lost fence left undone is
   * never hidden by the mirror write that already names the target.
   */
  async findSeatPoolPlanKey(poolId: string): Promise<ServiceResult<string | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('org_seat_pools')
      .select('plan_key')
      .eq('id', poolId)
      .maybeSingle();
    if (error) return toDbFailure(error);
    return success(data ? data.plan_key : null);
  }

  /**
   * One statement owns the whole revocation: the replacement guard, the
   * assignment delete and `total = 0` share a transaction under a pool-row lock,
   * so a replacement subscription cannot start paying between the guard and the
   * delete. The delete runs first because the assignment trigger decrements
   * `assigned`, and the total floor refuses a zero while a seat remains.
   */
  async revokeSeatPool(
    poolId: string,
    stripeSubscriptionId: string,
    livemode: boolean,
  ): Promise<ServiceResult<SeatPoolRevokeOutcome>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase.rpc('revoke_seat_pool', {
      p_pool_id: poolId,
      p_subscription_id: stripeSubscriptionId,
      p_livemode: livemode,
    });

    if (error) return toDbFailure(error);
    if (typeof data !== 'boolean') return failure('INTERNAL_SERVER');
    if (data) return success('revoked');

    // `false` has two causes and the caller logs them differently: a live
    // replacement still owns the pool, or the pool row is gone.
    const { data: pool, error: readError } = await supabase
      .from('org_seat_pools')
      .select('id')
      .eq('id', poolId)
      .maybeSingle();
    if (readError) return toDbFailure(readError);
    return success(pool ? 'replacement' : 'missing');
  }

  /**
   * Fill `checkout_session_id` on a row written by another event, without
   * touching freshness-sensitive state. Used when a Checkout completion loses
   * the race to a later subscription event.
   */
  async attachCheckoutSession(
    stripeSubscriptionId: string,
    checkoutSessionId: string,
  ): Promise<ServiceResult<void>> {
    const supabase = this.createAdminClient();
    const { error } = await supabase
      .from('billing_subscriptions')
      .update({ checkout_session_id: checkoutSessionId })
      .eq('stripe_subscription_id', stripeSubscriptionId)
      .is('checkout_session_id', null);

    if (error?.code === '23505') return success(undefined);
    if (error) return toDbFailure(error);
    return success(undefined);
  }

  async clearPendingPlanIfApplied(
    stripeSubscriptionId: string,
    planKey: string,
  ): Promise<ServiceResult<void>> {
    return clearSubscriptionPendingPlan(this.createAdminClient, stripeSubscriptionId, planKey);
  }

  async clearPendingPlan(stripeSubscriptionId: string): Promise<ServiceResult<void>> {
    const supabase = this.createAdminClient();
    const { error } = await supabase
      .from('billing_subscriptions')
      .update({ pending_plan_key: null })
      .eq('stripe_subscription_id', stripeSubscriptionId);

    if (error) return toDbFailure(error);
    return success(undefined);
  }

  async findActiveSubscription(
    owner: { type: 'user'; userId: string } | { type: 'org'; orgId: string },
    livemode: boolean,
  ): Promise<ServiceResult<ActiveSubscriptionRef | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('billing_subscriptions')
      .select('stripe_subscription_id, plan_key')
      .eq('livemode', livemode)
      .in('status', ACTIVE_SUBSCRIPTION_STATUSES)
      .is('licence_pool_id', null)
      .match(owner.type === 'user' ? { user_id: owner.userId } : { organization_id: owner.orgId })
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return success(null);

    return success({
      stripeSubscriptionId: data.stripe_subscription_id,
      planKey: data.plan_key,
    });
  }

  async isClaimOwner(eventId: string, receivedAt: string): Promise<ServiceResult<boolean>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('stripe_webhook_events')
      .select('id')
      .eq('id', eventId)
      .eq('received_at', receivedAt)
      .eq('status', 'processing')
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(Boolean(data));
  }

  async getPlan(planKey: string): Promise<ServiceResult<CatalogPlan | null>> {
    return readCatalogPlan(this.createAdminClient, planKey);
  }

  async findPrice(priceId: string, livemode: boolean): Promise<ServiceResult<ListedPrice | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('stripe_prices')
      .select('plan_key, stripe_price_id, currency, unit_amount, interval, active')
      .eq('stripe_price_id', priceId)
      .eq('livemode', livemode)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data ? mapPrice(data) : null);
  }

  async insertPayment(input: PaymentRowInput): Promise<ServiceResult<PaymentRecordResult>> {
    // The shared provider-neutral writer owns the row shape and the
    // `stripe_invoice_id` uniqueness rule (workstream A).
    return this.payments.record({
      provider: 'stripe',
      userId: input.userId,
      organizationId: input.organizationId,
      planKey: input.planKey,
      planName: input.planName,
      amount: input.amount,
      currency: input.currency,
      paidAt: input.paidAt,
      stripeCustomerId: input.stripeCustomerId,
      stripeSubscriptionId: input.stripeSubscriptionId,
      stripeInvoiceId: input.stripeInvoiceId,
      stripeCheckoutSessionId: input.stripeCheckoutSessionId,
      hostedInvoiceUrl: input.hostedInvoiceUrl,
      invoicePdfUrl: input.invoicePdfUrl,
    });
  }

  async markPaymentRefunded(stripeCheckoutSessionId: string): Promise<ServiceResult<void>> {
    return this.payments.markRefunded(stripeCheckoutSessionId);
  }

  async markPlanChangeApplied(
    stripeSubscriptionId: string,
    checkoutSessionId: string,
  ): Promise<ServiceResult<boolean>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase.rpc('mark_plan_change_applied', {
      p_subscription_id: stripeSubscriptionId,
      p_session_id: checkoutSessionId,
    });

    if (error) return toDbFailure(error);
    if (typeof data !== 'boolean') return failure('INTERNAL_SERVER');
    return success(data);
  }

  async findAppliedCheckoutSessions(
    stripeSubscriptionId: string,
  ): Promise<ServiceResult<string[]>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('payments')
      .select('stripe_checkout_session_id')
      .eq('stripe_subscription_id', stripeSubscriptionId)
      .not('applied_at', 'is', null);

    if (error) return toDbFailure(error);
    return success(
      dbRows(data)
        .map((row) => row.stripe_checkout_session_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
  }

  /**
   * The conditional claim is one statement, so two deliveries cannot both win:
   * the second sees the first's live claim and updates no row.
   */
  async claimPlanChange(
    stripeSubscriptionId: string,
    checkoutSessionId: string,
    staleBefore: string,
  ): Promise<ServiceResult<boolean>> {
    const supabase = this.createAdminClient();
    // `staleBefore` is the caller's clock; the comparison assumes both clocks
    // agree (NTP-synced hosts).
    const { data, error } = await supabase
      .from('billing_subscriptions')
      .update({
        plan_change_claim_session_id: checkoutSessionId,
        plan_change_claim_at: new Date().toISOString(),
      })
      .eq('stripe_subscription_id', stripeSubscriptionId)
      .or(
        `plan_change_claim_session_id.is.null,plan_change_claim_session_id.eq.${checkoutSessionId},plan_change_claim_at.lt.${staleBefore}`,
      )
      .select('stripe_subscription_id');

    if (error) return toDbFailure(error);
    return success(dbRows(data).length > 0);
  }

  async releasePlanChangeClaim(
    stripeSubscriptionId: string,
    checkoutSessionId: string,
  ): Promise<ServiceResult<void>> {
    const supabase = this.createAdminClient();
    const { error } = await supabase
      .from('billing_subscriptions')
      .update({ plan_change_claim_session_id: null, plan_change_claim_at: null })
      .eq('stripe_subscription_id', stripeSubscriptionId)
      .eq('plan_change_claim_session_id', checkoutSessionId);

    if (error) return toDbFailure(error);
    return success(undefined);
  }

  async findOldestOrgAdmin(orgId: string): Promise<ServiceResult<string | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('org_members')
      .select('user_id, org_roles!inner(name)')
      .eq('organization_id', orgId)
      .eq('org_roles.name', ORG_ADMIN_ROLE)
      .order('joined_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data?.user_id ?? null);
  }
}

export const stripeWebhookRepository = new SupabaseStripeWebhookRepository();
