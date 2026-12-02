// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { error as logError, log, warn as logWarn } from '@studiq/server/lib/log';
import { isRecord, readString } from '@studiq/server/lib/record';
import { quantityRefundIdempotencyKey } from '@studiq/server/lib/payment/checkout-timing';
import type { StripeClient } from '@studiq/server/lib/payment/stripe-client';
import type { StripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { failure, isFailure, success, type ServiceResult } from '@studiq/server/lib/service-result';

/**
 * The one-off charge that covers the prorated difference between what a
 * customer already paid and what their new state costs: a seat-count increase
 * (#1511 PR4) and a plan upgrade (#1610). Both flows pay in hosted Checkout in
 * `mode: 'payment'` and change nothing at the provider until the completion
 * path sees the paid session, so the Price, the Session and the refund live
 * here once and cannot drift apart.
 */

const METADATA_PREFIX = 'studiq';

/**
 * What the delta is for. The tag reaches the Price's lookup key and metadata,
 * so each flow reuses its own Prices and retiring one flow's superseded Prices
 * never touches the other's.
 */
export type DeltaKind = 'seat' | 'plan' | 'tier';

const DELTA_KINDS: Record<DeltaKind, { tag: string; label: string; priceKey: string }> = {
  seat: { tag: 'seat_delta', label: 'seat delta', priceKey: 'seat-delta-price' },
  plan: { tag: 'plan_delta', label: 'plan delta', priceKey: 'plan-delta-price' },
  tier: { tag: 'tier_delta', label: 'tier delta', priceKey: 'tier-delta-price' },
};

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

/** A created Checkout Session, or a retryable failure when Stripe omits the URL. */
export function checkoutSessionResult(
  session: Stripe.Checkout.Session,
): ServiceResult<{ url: string; sessionId: string }> {
  if (!session.url) {
    logError('billing.checkout_missing_url', { sessionId: session.id });
    return failure('SERVICE_UNAVAILABLE');
  }
  return success({ url: session.url, sessionId: session.id });
}

export interface DeltaCheckoutInput {
  client: StripeClient;
  customerId: string;
  /** The owner the charge is for; `metadata` carries the same identity. */
  clientReferenceId: string;
  priceId: string;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
  locale: 'pl' | 'en';
  idempotencyKey: string;
  /**
   * Fixes `expires_at`, so a retry inside one 30-minute bucket sends identical
   * parameters. `null` omits the field and leaves Stripe's 24-hour default in
   * place; the plan change does that, because its idempotency key is
   * deterministic and a fixed 30-minute expiry would make the same key send a
   * different `expires_at` after the bucket rolled.
   */
  expiresAt: number | null;
}

/**
 * The one-off Checkout Session that pays a delta.
 *
 * The line item is a real Price on the target plan's existing Product, so the
 * product tax code and tax-inclusive behaviour apply to this charge exactly as
 * they do to the subscription. Managed Payments stays on (the merchant of
 * record computes the tax) and Stripe creates the invoice document, because a
 * one-off payment creates no subscription invoice. Nothing here moves the
 * subscription.
 */
export async function createDeltaCheckoutSession(
  input: DeltaCheckoutInput,
): Promise<ServiceResult<{ url: string; sessionId: string }>> {
  const session = await input.client.checkout.sessions.create(
    {
      mode: 'payment',
      customer: input.customerId,
      line_items: [{ price: input.priceId, quantity: 1 }],
      client_reference_id: input.clientReferenceId,
      metadata: input.metadata,
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      locale: input.locale,
      // A 30-minute snapshot when the caller passes one; otherwise Stripe's own
      // 24-hour default, which keeps a deterministic idempotency key replaying
      // identical parameters.
      ...(input.expiresAt === null ? {} : { expires_at: input.expiresAt }),
      allow_promotion_codes: false,
      // Tax posture: Managed Payments is the merchant of record and forbids
      // `automatic_tax`/`tax_id_collection`; the gross amount and its tax come
      // from the tax-inclusive Price on the plan's Product.
      managed_payments: { enabled: true },
      // A one-off payment creates no subscription invoice, so the delta needs
      // its own document (and the id the history row records).
      invoice_creation: { enabled: true },
    },
    { idempotencyKey: input.idempotencyKey },
  );

  return checkoutSessionResult(session);
}

export interface DeltaPriceInput {
  client: StripeClient;
  repository: StripeBillingRepository;
  livemode: boolean;
  planKey: string;
  planName: string;
  currency: string;
  /** The delta in minor units, as the provider's invoice preview computed it. */
  amount: number;
  kind: DeltaKind;
}

/**
 * The delta Price: the plan's existing Product (resolved from its listed
 * monthly Price), with a deterministic lookup key per (kind, plan, amount) so
 * the same delta reuses one Price. `tax_behavior: 'inclusive'` matches the
 * subscription's Prices: the amount is the final consumer price.
 */
export async function ensureDeltaPrice(input: DeltaPriceInput): Promise<ServiceResult<string>> {
  const kind = DELTA_KINDS[input.kind];
  const listed = await input.repository.findListedPrice(input.planKey, 'monthly', input.livemode);
  if (isFailure(listed)) return listed;
  if (!listed.data) {
    logError(`billing.${kind.tag}_price_missing`, { planKey: input.planKey });
    return failure('SERVICE_UNAVAILABLE');
  }

  const product = await input.client.prices.retrieve(listed.data.stripePriceId);
  const productId = idOf(product.product);
  if (!productId) {
    logError(`billing.${kind.tag}_product_missing`, { planKey: input.planKey });
    return failure('SERVICE_UNAVAILABLE');
  }

  const currency = input.currency.toLowerCase();
  const lookupKey = `${METADATA_PREFIX}_${kind.tag}_${input.planKey}_${input.amount}`;
  const existing = await input.client.prices.list({
    lookup_keys: [lookupKey],
    active: true,
    limit: 1,
  });
  const found = existing.data.at(0);
  if (found) {
    const matches =
      found.type === 'one_time' &&
      idOf(found.product) === productId &&
      found.currency.toLowerCase() === currency &&
      found.unit_amount === input.amount &&
      found.tax_behavior === 'inclusive';
    if (!matches) {
      logError(`billing.${kind.tag}_price_mismatch`, {
        planKey: input.planKey,
        lookupKey,
        priceId: found.id,
      });
      return failure('SERVICE_UNAVAILABLE');
    }
    return success(found.id);
  }

  const created = await input.client.prices.create(
    {
      product: productId,
      currency,
      unit_amount: input.amount,
      tax_behavior: 'inclusive',
      lookup_key: lookupKey,
      nickname: `${input.planName} — ${kind.label}`,
      metadata: {
        [`${METADATA_PREFIX}_plan_key`]: input.planKey,
        [`${METADATA_PREFIX}_${kind.tag}`]: String(input.amount),
      },
    },
    {
      idempotencyKey: `${METADATA_PREFIX}-${kind.priceKey}:${input.livemode ? 'live' : 'test'}:${input.planKey}:${input.amount}`,
    },
  );
  await retireSupersededDeltaPrices(input.client, {
    kind: input.kind,
    planKey: input.planKey,
    keepPriceId: created.id,
  });
  return success(created.id);
}

/**
 * A delta Price is looked up by (kind, plan, amount), so a new amount (a
 * catalog price change) leaves the previous one active and unused. Retire this
 * plan's other delta Prices of the same kind so the account does not accumulate
 * one per historical amount. Best effort: a cleanup failure must not fail the
 * customer's payment, and the subscription Prices are untouched (no delta
 * metadata).
 */
async function retireSupersededDeltaPrices(
  client: StripeClient,
  input: { kind: DeltaKind; planKey: string; keepPriceId: string },
): Promise<void> {
  const kind = DELTA_KINDS[input.kind];
  try {
    const listed = await client.prices.list({
      active: true,
      type: 'one_time',
      limit: 100,
    });
    for (const price of listed.data) {
      if (price.id === input.keepPriceId) continue;
      const metadata = price.metadata;
      if (metadata[`${METADATA_PREFIX}_plan_key`] !== input.planKey) continue;
      if (metadata[`${METADATA_PREFIX}_${kind.tag}`] === undefined) continue;
      await client.prices.update(price.id, { active: false });
    }
  } catch (error) {
    logWarn(`billing.${kind.tag}_price_retire_failed`, {
      planKey: input.planKey,
      keepPriceId: input.keepPriceId,
      message: isRecord(error) ? readString(error, 'message') : undefined,
    });
  }
}

/**
 * Refund the payment of a paid delta, once per Checkout Session. Stripe keeps
 * an idempotency key for 24 h only, so before creating a refund the payment
 * intent is read: an amount already refunded means a retry after that window
 * must not refund again.
 *
 * `scope` only names the log events: the seat path keeps its
 * `billing.pool_quantity_refund_*` keys and the plan path reports
 * `billing.plan_change_refund_*`, so an alert can tell the two flows apart. The
 * refund idempotency key is the same for both (one payment, one refund).
 */
export async function refundDeltaPayment(input: {
  client: StripeClient;
  session: Pick<Stripe.Checkout.Session, 'id' | 'payment_intent'>;
  scope?: 'pool_quantity' | 'plan_change' | 'pool_tier';
}): Promise<{ outcome: 'refunded' } | { outcome: 'failed'; paymentIntentId: string }> {
  const { client, session } = input;
  const scope = input.scope ?? 'pool_quantity';
  const paymentIntentId = idOf(session.payment_intent);
  if (!paymentIntentId) {
    logError(`billing.${scope}_refund_missing_intent`, { sessionId: session.id });
    return { outcome: 'failed', paymentIntentId: '' };
  }

  try {
    const intent = await client.paymentIntents.retrieve(paymentIntentId);
    const charge =
      typeof intent.latest_charge === 'string'
        ? await client.charges.retrieve(intent.latest_charge)
        : intent.latest_charge;
    if (charge && charge.amount_refunded > 0) {
      log(`billing.${scope}_refund_already`, {
        sessionId: session.id,
        paymentIntentId,
      });
      return { outcome: 'refunded' };
    }
  } catch (error) {
    // The idempotency key still protects a retry inside its window.
    logWarn(`billing.${scope}_refund_intent_read_failed`, {
      sessionId: session.id,
      message: errorMessage(error),
    });
  }

  try {
    await client.refunds.create(
      { payment_intent: paymentIntentId },
      { idempotencyKey: quantityRefundIdempotencyKey(session.id) },
    );
    return { outcome: 'refunded' };
  } catch (error) {
    logError(`billing.${scope}_refund_failed`, {
      sessionId: session.id,
      paymentIntentId,
      message: errorMessage(error),
    });
    return { outcome: 'failed', paymentIntentId };
  }
}
