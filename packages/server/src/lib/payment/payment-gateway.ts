import type { AccountType, RequestContext } from '@studiq/authz';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import type { MockWebhookEvent } from '@studiq/server/services/mock-stripe.service';

/**
 * The provider behind the billing surface (#662).
 *
 * `mock` is the non-production simulation; `stripe` is the real gateway.
 * Plan/owner/org-admin rules live in `lib/payment/checkout-rules.ts` and are
 * called by `BillingService` (and by the mock completion command); the gateway
 * only performs provider operations and maps failures onto `ServiceResult`.
 */
export type PaymentDriver = 'mock' | 'stripe';

/** Monthly is the only cadence in the MVP (#662 D1). */
export type BillingCycle = 'monthly';

/** Locale that Checkout / the Billing Portal should render in. */
export type BillingLocale = 'pl' | 'en';

/**
 * The billing owner resolved from the authenticated context, never from the
 * request body. An organization plan belongs to the organization; the caller
 * is recorded as the purchaser.
 */
export type PaymentOwner =
  | { type: 'user'; userId: string; accountType: AccountType }
  | { type: 'org'; orgId: string; userId: string; accountType: AccountType };

export interface CreateCheckoutSessionInput {
  /** Resolved by `BillingService` from `ctx` (and the verified org admin role). */
  owner: PaymentOwner;
  /** Plan key (`plus`, `hub`, …), not the plan UUID. */
  planKey: string;
  /** Catalog snapshot used to build the provider session. */
  planName: string;
  /** Minor units, from `subscription_plans`. */
  amount: number;
  currency: string;
  billingCycle: BillingCycle;
  /**
   * Stripe Price resolved from `stripe_prices` by `BillingService`. The mock
   * adapter has no provider price, so this is absent there.
   */
  priceId?: string;
  /** Paid seats on the single line item. Absent means one. */
  quantity?: number;
  /** `seat_pool` is a licence pool; absent means an ordinary plan purchase. */
  purpose?: 'plan' | 'seat_pool';
  locale?: BillingLocale;
  /**
   * Expiry computed from the same snapshot as `idempotencyKey`, so a retried
   * key always sends identical parameters. The gateway falls back to its own
   * clock only for direct callers/tests.
   */
  expiresAt?: number;
  /**
   * Provider idempotency key. The mock ignores it; the Stripe adapter forwards
   * it to `checkout.sessions.create`.
   */
  idempotencyKey: string;
}

export interface CheckoutSessionResult {
  /** Where the browser should go: hosted Stripe Checkout, or the mock form. */
  url: string;
  sessionId: string;
}

export interface CreatePortalSessionInput {
  /** Resolved from `RequestContext` by `BillingService`, never a request body. */
  owner: PaymentOwner;
  /** Resolved from `billing_customers`; absent for the mock adapter. */
  customerId?: string;
  /** Account-type-aware billing page the portal returns to. */
  returnUrl: string;
  locale?: BillingLocale;
}

export interface PortalSessionResult {
  url: string;
}

/**
 * The plan change resolved from the owner, catalog and mirror. The preview and
 * the confirmed change share this shape, so the two cannot resolve a different
 * subscription, price or direction.
 */
export interface ChangePlanSelection {
  /** Resolved from `RequestContext` by `BillingService`, never a request body. */
  owner: PaymentOwner;
  customerId: string;
  subscriptionId: string;
  currentPlanKey: string;
  targetPlanKey: string;
  targetPriceId: string;
  /** Catalog name of the target plan; the delta Price is labelled with it. */
  planName: string;
  /** Uppercase ISO currency code of the catalog, e.g. `PLN`. */
  currency: string;
  /** Current plan's monthly catalog amount, minor units. The mock preview uses it. */
  currentAmount: number;
  /** Target plan's monthly catalog amount, minor units. The mock preview uses it. */
  targetAmount: number;
  direction: 'upgrade' | 'downgrade';
  /** The subscription has a scheduled cancellation; a confirmed change resumes it. */
  resume: boolean;
  /** The mirror's display marker for a pending scheduled change, if any. */
  pendingPlanKey: string | null;
}

export interface ChangePlanInput extends ChangePlanSelection {
  idempotencyKey: string;
}

export type PreviewChangeInput = ChangePlanSelection;

/**
 * A paid seat-count change, resolved from the pool's mirror by `SeatService`.
 * The preview and the confirmed change share this shape, so the two cannot
 * resolve a different subscription, pool, price or direction.
 *
 * The M365 model: an increase is paid today through hosted Checkout and the
 * quantity moves after that payment; a decrease keeps the higher count until
 * `current_period_end` and drops at that boundary with no refund and no credit.
 * `currentQuantity` is the mirror's quantity, which is what the provider bills
 * today.
 */
export interface ChangeQuantitySelection {
  /** Resolved from `RequestContext` by `SeatService`, never a request body. */
  owner: PaymentOwner;
  customerId: string;
  subscriptionId: string;
  /** The pool the count belongs to; the Checkout metadata carries it. */
  poolId: string;
  /** The licence plan the pool bills; both preview keys echo it. */
  planKey: string;
  /** Catalog name, used on the Checkout line item. */
  planName: string;
  /** The price the mirror records for this subscription. */
  currentPriceId: string;
  currentQuantity: number;
  targetQuantity: number;
  /** Minor units per seat per month, from the catalog. The mock preview uses it. */
  unitAmount: number;
  /** Uppercase ISO currency code, e.g. `PLN`. The mock preview uses it. */
  currency: string;
  /** ISO end of the current period; the reduction boundary and key input. */
  currentPeriodEnd: string | null;
  /**
   * The mirror generation read before the provider call. The post-payment pool
   * write is fenced on it, and the Checkout metadata carries it so the
   * completion path knows which snapshot it may apply.
   */
  snapshotGeneration: number;
  locale?: BillingLocale;
}

export interface ChangeQuantityInput extends ChangeQuantitySelection {
  /**
   * Identity of the change: subscription, target count, period boundary and
   * mirror generation. A double-click collapses; a retry after a settled
   * change gets a new key.
   */
  idempotencyKey: string;
}

export type PreviewQuantityInput = ChangeQuantitySelection;

/**
 * A licence-tier move of one paid seat pool (#1511 PR5). The pool keeps its
 * paid count and its assignments; only the tier — and with it the per-seat
 * daily quota and the provider price — changes.
 *
 * The money follows the plan-change model (#1610): an increase pays the
 * prorated difference for the pool's seats today, a decrease schedules the
 * target price at `current_period_end` with no credit and no refund. The
 * quantity is unchanged, so it is a fence rather than a target.
 */
export interface ChangePoolTierSelection {
  /** Resolved from `RequestContext` by `SeatService`, never a request body. */
  owner: PaymentOwner;
  customerId: string;
  subscriptionId: string;
  /** The pool the tier belongs to; the Checkout metadata carries it. */
  poolId: string;
  /** The tier the pool bills today. */
  fromPlanKey: string;
  /** The tier the pool moves to. */
  targetPlanKey: string;
  targetPriceId: string;
  /** Catalog name of the target tier; the delta Price is labelled with it. */
  targetPlanName: string;
  /** The price the mirror records for this subscription today. */
  currentPriceId: string;
  /** The pool's paid seats. A tier move never changes it. */
  quantity: number;
  /** Minor units per seat per month of the target tier; the mock prices from it. */
  unitAmount: number;
  /** Minor units per seat per month of the tier billed today. */
  currentUnitAmount: number;
  /** Uppercase ISO currency code, e.g. `PLN`. */
  currency: string;
  direction: 'upgrade' | 'downgrade';
  /** ISO end of the current period; the decrease boundary and key input. */
  currentPeriodEnd: string | null;
  /** The mirror generation read before the provider call. */
  snapshotGeneration: number;
  locale?: BillingLocale;
}

export interface ChangePoolTierInput extends ChangePoolTierSelection {
  /**
   * Identity of the move: subscription, target tier, period boundary and
   * mirror generation. A double-click collapses; a retry after a settled move
   * gets a new key.
   */
  idempotencyKey: string;
}

export type PreviewPoolTierInput = ChangePoolTierSelection;

/**
 * What the confirmed seat-count change started.
 *
 * - `payment_required`: an increase created a hosted Checkout Session for the
 *   prorated delta. The quantity and the pool move only after that payment.
 * - `scheduled`: a decrease created a subscription schedule. The provider keeps
 *   the current quantity until `effectiveAt`, then bills the target.
 * - `applied`: the provider already bills the target (or the simulation applied
 *   it); the caller writes the pool and the mirror.
 */
export interface ChangeQuantityResult {
  status: 'payment_required' | 'scheduled' | 'applied';
  /** `payment_required`: where the customer pays the prorated delta. */
  checkoutUrl?: string;
  /** `payment_required`: the Checkout Session id the return reconciles. */
  sessionId?: string;
  /** `scheduled`: when the lower count takes effect. */
  effectiveAt?: string;
  /**
   * `applied`: this call detached a pending schedule. The caller clears the
   * display marker only when the release happened, so a no-op change cannot
   * hide a schedule it left in place.
   */
  releasedSchedule?: boolean;
}

/**
 * Read-only result of `invoices.createPreview`: what the confirmed change would
 * charge today and when the target plan starts. Never persisted.
 */
export interface ChangePlanPreview {
  direction: 'upgrade' | 'downgrade';
  currentPlanKey: string;
  targetPlanKey: string;
  /**
   * Minor units charged today. A plan downgrade answers 0 (it is scheduled); a
   * seat decrease answers 0 too, because the higher count stays until the
   * period end and nothing is refunded or credited.
   */
  amountDue: number;
  /** Uppercase ISO currency code, e.g. `PLN`. */
  currency: string;
  /** ISO date the target plan (or seat count) starts. */
  effectiveAt: string;
  /**
   * The paid seat count after the change. Present on a seat preview only; a
   * plan preview leaves it undefined.
   */
  targetQuantity?: number;
  /** The change clears a scheduled cancellation. */
  resumesAtPeriodEnd: boolean;
  /** A pending scheduled change this one replaces, when the subscription has one. */
  replacesPendingPlanKey: string | null;
  /**
   * True when the simulated provider produced this preview. The dialog labels a
   * simulation from this flag, never from the date: a real downgrade on a
   * past-due subscription also has a date that has already passed.
   */
  simulated?: boolean;
  /**
   * True when a subscription schedule owns the subscription and Stripe refuses
   * the preview. The dialog must offer "Keep current plan", not Confirm.
   */
  blockedBySchedule: boolean;
}

/**
 * What the confirmed plan change started.
 *
 * - `payment_required`: an upgrade created a hosted Checkout Session for the
 *   prorated difference. The plan moves only after that payment.
 * - `scheduled`: a downgrade created a subscription schedule; the provider keeps
 *   the current plan until `effectiveAt`.
 * - `applied`: the provider already bills the target (or the difference was too
 *   small for a one-off charge); the caller keeps the marker in step.
 */
export interface ChangePlanResult {
  status: 'applied' | 'scheduled' | 'payment_required';
  /** `payment_required`: where the customer pays the prorated difference. */
  checkoutUrl?: string;
  /** `payment_required`: the Checkout Session id the return reconciles. */
  sessionId?: string;
  /** `scheduled`: when the target plan takes effect. */
  effectiveAt?: string;
  /**
   * `applied`: this call detached a pending schedule. The caller clears the
   * display marker only when the release happened, so a no-op change cannot
   * hide a schedule it left in place.
   */
  releasedSchedule?: boolean;
}

export interface CancelAtPeriodEndInput {
  owner: PaymentOwner;
  customerId: string;
  subscriptionId: string;
  /** `true` schedules cancellation, `false` reactivates before it takes effect. */
  cancel: boolean;
}

/**
 * Release a downgrade that was previously scheduled at `current_period_end`
 * (#662 §2.5). This is the "keep my current plan" action: it never writes an
 * entitlement, it only detaches the provider schedule.
 */
export interface ReleaseScheduledPlanInput {
  owner: PaymentOwner;
  customerId: string;
  subscriptionId: string;
  /**
   * Plan the caller believes is billed. The gateway re-reads the live price
   * before releasing: if a scheduled phase already applied, releasing its
   * remainder would report "kept the old plan" while Stripe bills the new one.
   */
  currentPlanKey: string;
}

export interface ReleaseScheduledPlanResult {
  /** `false` when no schedule existed (an upgrade invoice awaiting payment). */
  released: boolean;
}

export interface ReleaseQuantityScheduleInput {
  customerId: string;
  subscriptionId: string;
}

export interface ReleaseQuantityScheduleResult {
  /** `false` when no schedule existed. */
  released: boolean;
}

export interface ReconcileCheckoutInput {
  owner: PaymentOwner;
  /** Stripe Checkout Session id from the `success_url` query. */
  sessionId: string;
}

export interface ReconcileCheckoutResult {
  /** `true` when this call (or an earlier webhook) already applied the plan. */
  activated: boolean;
  /**
   * `seat_quantity` when the session paid a seat-count increase, `pool_tier`
   * when it paid a licence-tier move, `plan_change` when it paid a plan
   * upgrade. The page names the change instead of a generic purchase.
   */
  kind?: 'seat_quantity' | 'plan_change' | 'pool_tier';
  /**
   * A seat increase was paid but its provider quantity update failed, so the
   * payment was refunded idempotently and the paid count is unchanged.
   */
  refunded?: boolean;
  /**
   * The provider update failed and the refund did not go through either: the
   * customer is charged for seats that were not added, so support must refund.
   */
  refundFailed?: boolean;
}

/**
 * The two webhook contracts are deliberately different shapes.
 *
 * A Stripe webhook is unauthenticated at the HTTP layer and is proved by its
 * signature; the mock webhook is called by our own checkout page and is proved
 * by the Supabase session. Keeping them as separate envelope variants makes it
 * impossible to accidentally route an unauthenticated request through the
 * authenticated mock path (or vice versa).
 */
export type PaymentWebhookEnvelope =
  | { kind: 'mock'; ctx: RequestContext; event: MockWebhookEvent }
  | { kind: 'stripe'; rawBody: string; signature: string | null };

export interface WebhookOutcome {
  received: true;
  duplicate?: boolean;
  ignored?: boolean;
}

export interface PaymentGateway {
  readonly driver: PaymentDriver;

  /** Stripe mode derived from the secret key; the mock has no mode. */
  readonly livemode: boolean;

  createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<ServiceResult<CheckoutSessionResult>>;

  createPortalSession(input: CreatePortalSessionInput): Promise<ServiceResult<PortalSessionResult>>;

  /** Upgrade (apply now) or downgrade (schedule at period end). */
  changePlan(input: ChangePlanInput): Promise<ServiceResult<ChangePlanResult>>;

  /**
   * Read-only amount/date preview for the same change. It never writes the
   * mirror and never mutates the provider subscription.
   */
  previewChange(input: PreviewChangeInput): Promise<ServiceResult<ChangePlanPreview>>;

  /**
   * Read-only preview of a paid seat-count change (#1511 §4.1). An increase
   * answers the provider's prorated amount due today; a decrease answers
   * `amountDue: 0` and the period end, because the higher count stays until the
   * renewal. Nothing is written here.
   */
  previewQuantity(input: PreviewQuantityInput): Promise<ServiceResult<ChangePlanPreview>>;

  /**
   * Start the paid seat-count change (#1511 PR4). An increase creates a hosted
   * Checkout Session for the prorated delta and changes nothing yet; a decrease
   * creates a subscription schedule that keeps the current quantity until the
   * period end. The caller writes the pool only when this reports `applied` or
   * after the payment completion path runs.
   */
  changeQuantity(input: ChangeQuantityInput): Promise<ServiceResult<ChangeQuantityResult>>;

  /**
   * Read-only preview of a licence-tier move (#1511 PR5). An upgrade answers
   * the prorated difference for the pool's seats; a decrease answers
   * `amountDue: 0` and the period end, because the current tier stays until the
   * renewal. Nothing is written here.
   */
  previewPoolTier(input: PreviewPoolTierInput): Promise<ServiceResult<ChangePlanPreview>>;

  /**
   * Start the licence-tier move (#1511 PR5). An increase creates a hosted
   * Checkout Session for the prorated difference and changes nothing yet; a
   * decrease creates a subscription schedule that bills the target price from
   * the period end. The caller rekeys the pool only when this reports
   * `applied` or after the payment completion path runs.
   */
  changePoolTier(input: ChangePoolTierInput): Promise<ServiceResult<ChangePlanResult>>;

  cancelAtPeriodEnd(
    input: CancelAtPeriodEndInput,
  ): Promise<ServiceResult<{ cancelAtPeriodEnd: boolean; releasedSchedule: boolean }>>;

  /** Detach a pending downgrade schedule without changing the plan. */
  releaseScheduledPlan(
    input: ReleaseScheduledPlanInput,
  ): Promise<ServiceResult<ReleaseScheduledPlanResult>>;

  /**
   * Detach a pending seat-reduction schedule without touching the plan. The
   * pool path uses this after the marker cannot be written: the schedule it just
   * created must not outlive the refusal.
   */
  releaseQuantitySchedule(
    input: ReleaseQuantityScheduleInput,
  ): Promise<ServiceResult<ReleaseQuantityScheduleResult>>;

  /**
   * Verify a Checkout Session belongs to the caller and run the same idempotent
   * activation path as `checkout.session.completed` (#662 X6).
   */
  reconcileCheckout(input: ReconcileCheckoutInput): Promise<ServiceResult<ReconcileCheckoutResult>>;

  handleWebhook(envelope: PaymentWebhookEnvelope): Promise<ServiceResult<WebhookOutcome>>;
}
