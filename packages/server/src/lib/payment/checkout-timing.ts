import type { BillingLocale, PaymentOwner } from './payment-gateway';

/** Checkout retries inside this window reuse one Stripe session. */
export const CHECKOUT_BUCKET_MS = 30 * 60 * 1000;

/**
 * Stripe measures the 30-minute minimum from when it receives the request, so
 * a value exactly 30 minutes ahead can fail validation after network latency.
 */
const CHECKOUT_EXPIRY_MARGIN_SECONDS = 60;

/**
 * Deterministic idempotency key for `checkout.sessions.create`: every input
 * that changes the Stripe parameters is part of the key, so a reused key always
 * carries identical parameters (Stripe rejects mismatches).
 *
 * - owner id: organization or user the plan is bought for
 * - purchaser id: only meaningful for an organization, where two admins can
 *   check out for the same organization
 * - plan + locale
 * - 30-minute bucket: retries and double-clicks collapse onto one session
 */
export function checkoutIdempotencyKey(
  owner: PaymentOwner,
  planKey: string,
  locale: BillingLocale,
  nowMs: number = Date.now(),
  suffix?: string,
): string {
  const ownerKey = owner.type === 'org' ? owner.orgId : owner.userId;
  const purchaser = owner.type === 'org' ? owner.userId : '';
  const bucket = Math.floor(nowMs / CHECKOUT_BUCKET_MS);
  const scope = suffix ? `:${suffix}` : '';
  return `checkout:${owner.type}:${ownerKey}:${purchaser}:${planKey}:${locale}:${bucket}${scope}`;
}

/**
 * A seat-pool checkout is the same owner and plan with a paid seat count, so the
 * count is part of the key: a retry with a different N sends different
 * `line_items` and Stripe rejects a reused key. The plan checkout key is
 * unchanged, so a plan retry keeps collapsing onto one session.
 */
export function poolCheckoutIdempotencyKey(
  owner: PaymentOwner,
  planKey: string,
  locale: BillingLocale,
  quantity: number,
  nowMs: number = Date.now(),
): string {
  return checkoutIdempotencyKey(owner, planKey, locale, nowMs, `pool:${quantity}`);
}

/**
 * Expiry that is identical for every retry inside one idempotency bucket and
 * always comfortably clears Stripe's 30-minute minimum (up to ~60 min ahead,
 * well under the 24-hour maximum). Callers must pass the same `nowMs` snapshot
 * they used for the idempotency key.
 */
export function checkoutExpiresAt(nowMs: number = Date.now()): number {
  const bucketEndMs = (Math.floor(nowMs / CHECKOUT_BUCKET_MS) + 1) * CHECKOUT_BUCKET_MS;
  return Math.floor((bucketEndMs + CHECKOUT_BUCKET_MS) / 1000) + CHECKOUT_EXPIRY_MARGIN_SECONDS;
}

/**
 * Deterministic key for an upgrade/downgrade. It is derived from the exact
 * mutation identity (subscription, target plan/price and the current period
 * boundary) rather than the clock, so a double-click collapses onto one Stripe
 * mutation while a genuine retry after the period rolled gets a new key.
 *
 * A same-key replay inside Stripe's 24 h window returns the cached response, so
 * the caller must never treat that answer as proof of the current provider
 * state: `changePlan` re-reads the live subscription first and answers
 * `applied` when Stripe already bills the target.
 */
export function changePlanIdempotencyKey(
  subscriptionId: string,
  targetPlanKey: string,
  targetPriceId: string,
  currentPeriodEnd: string | null,
): string {
  return `change-plan:${subscriptionId}:${targetPlanKey}:${targetPriceId}:${currentPeriodEnd ?? 'none'}`;
}

/**
 * Deterministic key for a paid seat-count change. The subscription, the target
 * count, the current period boundary and the mirror generation read before the
 * provider call are the mutation's identity: the Checkout Session that pays an
 * increase and the schedule that plans a decrease both use it.
 *
 * The generation is what keeps a same-key replay from lying: Stripe returns the
 * cached response for 24 h, so 3→5, 5→3, 3→5 would otherwise reuse the first
 * answer and the pool would record a count the provider never charged. A
 * double-click still collapses (the generation has not moved); a retry after
 * our own write or a webhook gets a new key.
 */
export function changeQuantityIdempotencyKey(
  subscriptionId: string,
  targetQuantity: number,
  currentPeriodEnd: string | null,
  generation: number,
): string {
  return `change-quantity:${subscriptionId}:${targetQuantity}:${currentPeriodEnd ?? 'none'}:gen${generation}`;
}

/**
 * The quantity update a paid seat-increase Checkout settles. The session id is
 * the mutation's identity, so the return reconcile and the Stripe webhook send
 * one update even when both run.
 */
export function quantityApplyIdempotencyKey(sessionId: string): string {
  return `seat-quantity-apply:${sessionId}`;
}

/**
 * Deterministic key for a licence-tier move of a seat pool (#1511 PR5). Same
 * identity rule as a seat-count change: the subscription, the target tier, the
 * period boundary and the mirror generation read before the provider call. The
 * generation is what keeps a same-key replay from lying after our own write or
 * a webhook moved the mirror.
 */
export function changePoolTierIdempotencyKey(
  subscriptionId: string,
  targetPlanKey: string,
  currentPeriodEnd: string | null,
  generation: number,
): string {
  return `change-pool-tier:${subscriptionId}:${targetPlanKey}:${currentPeriodEnd ?? 'none'}:gen${generation}`;
}

/**
 * The price update a paid tier-move Checkout settles. The session id is the
 * mutation's identity, so the return reconcile and the webhook send one update.
 */
export function poolTierApplyIdempotencyKey(sessionId: string): string {
  return `pool-tier-apply:${sessionId}`;
}

/**
 * The price update a paid plan-upgrade Checkout settles. Same rule as the seat
 * update: the session id is the mutation, so the return reconcile and the
 * webhook send one update even when both run.
 */
export function planChangeApplyIdempotencyKey(sessionId: string): string {
  return `plan-change-apply:${sessionId}`;
}

/**
 * Refund of a paid seat increase whose provider update failed. The session id
 * again, so a retried delivery cannot refund twice.
 */
export function quantityRefundIdempotencyKey(sessionId: string): string {
  return `seat-quantity-refund:${sessionId}`;
}
