import { Permission, type RequestContext } from '@studiq/authz';
import { hasPermission } from '@studiq/server/lib/authz';
import { error as logError, warn as logWarn } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import {
  billingReadRepository,
  type BillingReadRepository,
} from '@studiq/server/lib/payment/billing-read.repository';
import { billingPath, personalBillingPath } from '@studiq/server/lib/payment/billing-paths';
import { isCheckoutDisabled } from '@studiq/server/lib/payment/checkout-switch';
import {
  resolveCheckoutOwner,
  resolvePlanAssignment,
  resolvePoolOwner,
  resolvePurchasablePlan,
  resolvePurchasablePoolPlan,
} from '@studiq/server/lib/payment/checkout-rules';
import {
  changePlanIdempotencyKey,
  checkoutExpiresAt,
  checkoutIdempotencyKey,
  poolCheckoutIdempotencyKey,
} from '@studiq/server/lib/payment/checkout-timing';
import type {
  BillingLocale,
  ChangePlanPreview,
  ChangePlanResult,
  ChangePlanSelection,
  CheckoutSessionResult,
  CreateCheckoutSessionInput,
  PaymentDriver,
  PaymentGateway,
  PaymentOwner,
  ReconcileCheckoutResult,
  ReleaseScheduledPlanResult,
} from '@studiq/server/lib/payment/payment-gateway';
import { getPaymentGateway } from '@studiq/server/lib/payment/payment-gateway.factory';
import {
  type ActiveSubscription,
  type CatalogPlan,
  type CustomerMapping,
  type StripeBillingRepository,
  stripeBillingRepository,
  validateListedPrice,
} from '@studiq/server/lib/payment/stripe-repository';
import { failure, isFailure, success, type ServiceResult } from '@studiq/server/lib/service-result';
import { getSiteUrl } from '@studiq/server/lib/site-url';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import {
  type SubscriptionPlanService,
  subscriptionPlanService,
} from '@studiq/server/services/subscription-plan.service';

/** Stripe subscription status plus the two states only the read model has. */
export type BillingReadStatus =
  | 'none'
  | 'free'
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'unpaid'
  | 'canceled'
  | 'incomplete'
  | 'incomplete_expired'
  | 'paused';

/**
 * The single shape all three billing dashboards render (#662 §7.4).
 *
 * Provider-specific ids never leave the server: the customer/subscription ids
 * stay in the repositories and the portal endpoint resolves them again for the
 * authenticated owner.
 */
export interface BillingSubscriptionView {
  provider: PaymentDriver;
  planKey: string | null;
  planName: string | null;
  /**
   * The plan Stripe actually bills (the mirror row). `planKey` stays the
   * **effective** entitlement (a seated student may hold a different plan), so
   * the success page must match the purchased plan against this field.
   */
  billedPlanKey: string | null;
  /** Catalogue name for `billedPlanKey`; null when there is no billed row. */
  billedPlanName: string | null;
  /**
   * Plan committed to the entitlement column by the fenced webhook write.
   * Null until that transaction has run; the success page waits for this
   * instead of treating the billed mirror as proof.
   */
  entitlementAppliedPlanKey: string | null;
  status: BillingReadStatus;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Target plan of a scheduled downgrade, until the webhook applies it. */
  pendingPlanKey: string | null;
  /** Minor units, matching `subscription_plans.price_monthly`. */
  priceMonthly: number;
  currency: string;
  canManagePortal: boolean;
  canChangePlan: boolean;
  canCancel: boolean;
  hostedInvoiceUrl: string | null;
}

const SUBSCRIBABLE_STATUSES = new Set(['active', 'trialing', 'past_due']);

/**
 * The owner is the authenticated context's, never the request body (#662 §9.2).
 *
 * The org owner is chosen only when the caller holds `org.billing.manage` in
 * the active org (operator decision 2026-11-22, ADR-0015 phase 5b): persona
 * never decides, so a `student`/`educator` holding Admin or the Billing preset
 * resolves the org owner, while a manager whose role lacks the key keeps
 * reading only their personal row — an unprivileged member's personal
 * subscription inside an org is not displaced. The `org.billing.manage` RLS
 * branch on `billing_subscriptions` stays the data-plane boundary.
 *
 * `personal` is the `/app/billing` and `/edu/billing` surface: it always
 * selects the caller's own row, even when they may bill the active org. The
 * flag is a server-side literal, never an owner id from the client.
 */
function ownerFromContext(ctx: RequestContext, personal = false): PaymentOwner {
  if (!personal && ctx.activeOrgId != null && hasPermission(ctx, Permission.ORG_BILLING_MANAGE)) {
    return {
      type: 'org',
      orgId: ctx.activeOrgId,
      userId: ctx.userId,
      accountType: ctx.accountType,
    };
  }
  return { type: 'user', userId: ctx.userId, accountType: ctx.accountType };
}

function isBillingReadStatus(value: string): value is BillingReadStatus {
  return (
    value === 'active' ||
    value === 'trialing' ||
    value === 'past_due' ||
    value === 'unpaid' ||
    value === 'canceled' ||
    value === 'incomplete' ||
    value === 'incomplete_expired' ||
    value === 'paused'
  );
}

/**
 * Billing domain rules (#662 §5.2). The client never supplies an amount,
 * currency, price id, customer id or subscription id: everything is resolved
 * from the catalog, the price map and the authenticated context.
 *
 * The provider adapter only performs I/O. Keeping the rules here means the
 * mock and Stripe paths share them, and the Stripe-specific checks
 * (active-subscription guard, price map) never run for the mock driver.
 */
type GatewayProvider = () => PaymentGateway;

export class BillingService {
  private readonly gatewayProvider: GatewayProvider;

  /**
   * The gateway is resolved lazily. Constructing it eagerly at module import
   * would make `next build` (which imports every route module) require the
   * production Stripe secrets; boot validation belongs to `instrumentation.ts`
   * and the `start` preflight (#662 workstream B).
   */
  constructor(
    gateway: PaymentGateway | GatewayProvider,
    private readonly repository: StripeBillingRepository = stripeBillingRepository,
    private readonly reads: BillingReadRepository = billingReadRepository,
    private readonly plans: Pick<
      SubscriptionPlanService,
      'getMyPlan' | 'getPersonalPlan'
    > = subscriptionPlanService,
  ) {
    this.gatewayProvider = typeof gateway === 'function' ? gateway : () => gateway;
  }

  private get gateway(): PaymentGateway {
    return this.gatewayProvider();
  }

  async startCheckout(
    ctx: RequestContext,
    planKey: string,
    orgId?: string,
    locale: BillingLocale = 'pl',
  ): Promise<ServiceResult<CheckoutSessionResult>> {
    // Incident switch: stop NEW checkout sessions without touching the payment
    // driver. Existing subscriptions, webhooks, the portal and change/cancel
    // keep working; rollback guidance lives in docs/deployment.md.
    if (isCheckoutDisabled()) {
      logWarn('billing.checkout_disabled', { planKey, userId: ctx.userId });
      return failure('SERVICE_UNAVAILABLE');
    }

    // Plan/owner rules are shared with the mock completion path (workstream A),
    // so the two drivers cannot drift on what may be bought or by whom.
    const purchasable = await resolvePurchasablePlan(this.repository, planKey, {
      userId: ctx.userId,
      accountType: ctx.accountType,
    });
    if (isFailure(purchasable)) return purchasable;

    const plan = purchasable.data.plan;
    const ownerResult = await resolveCheckoutOwner(
      this.repository,
      purchasable.data,
      { userId: ctx.userId, accountType: ctx.accountType },
      orgId,
    );
    if (isFailure(ownerResult)) return ownerResult;
    const owner = ownerResult.data;

    // An unlisted contract plan (B3) is refused for every organization except
    // the one it is pinned to; the owner is the only input that answers it.
    const assignment = await resolvePlanAssignment(this.repository, plan, owner);
    if (isFailure(assignment)) return assignment;

    const priceResult = await this.resolveCheckoutPriceId(plan, owner);
    if (isFailure(priceResult)) return priceResult;

    // One clock snapshot for the key and expiry: Stripe rejects a reused key
    // whose parameters differ, so these must never straddle a bucket boundary.
    const nowMs = Date.now();

    return this.gateway.createCheckoutSession(
      this.checkoutSessionInput({
        owner,
        plan,
        priceId: priceResult.data,
        locale,
        nowMs,
      }),
    );
  }

  /**
   * Buy `quantity` seats of one licence tier as an organization pool (#1511
   * §4.1). The plan is personal-scope but bought by the org, so it has its own
   * rule arm (F5): not `resolvePurchasablePlan`, which refuses a personal plan
   * for a manager. The org plan must not move, so the webhook never applies this
   * plan to the organization.
   *
   * One live purchase per tier. A second checkout is refused with `CONFLICT`
   * while a subscription still pays for the tier; a cancelled pool keeps its
   * row as history (`total = 0`) and is buyable again, and the completion
   * writes the new quantity into that row.
   */
  async startPoolCheckout(
    ctx: RequestContext,
    planKey: string,
    quantity: number,
    locale: BillingLocale = 'pl',
  ): Promise<ServiceResult<CheckoutSessionResult>> {
    if (isCheckoutDisabled()) {
      logWarn('billing.checkout_disabled', { planKey, userId: ctx.userId, purpose: 'seat_pool' });
      return failure('SERVICE_UNAVAILABLE');
    }

    if (!ctx.activeOrgId) return failure('FORBIDDEN');

    const purchasable = await resolvePurchasablePoolPlan(this.repository, planKey);
    if (isFailure(purchasable)) return purchasable;
    const plan = purchasable.data;

    const ownerResult = await resolvePoolOwner(
      this.repository,
      { userId: ctx.userId, accountType: ctx.accountType },
      ctx.activeOrgId,
    );
    if (isFailure(ownerResult)) return ownerResult;
    const owner = ownerResult.data;
    if (owner.type !== 'org') return failure('INTERNAL_SERVER');

    // An unlisted contract plan (B3) is refused for every organization except
    // the one it is pinned to, exactly as the ordinary checkout does. Without
    // this a pinned plan would be buyable by any org that manages billing.
    const assignment = await resolvePlanAssignment(this.repository, plan, owner);
    if (isFailure(assignment)) return assignment;

    const live = await this.repository.hasLiveSeatPool(
      owner.orgId,
      plan.key,
      this.gateway.livemode,
    );
    if (isFailure(live)) return live;
    if (live.data) return failure('CONFLICT');

    // A scheduled tier move to this key is the same collision one step later:
    // buying a second pool on the target tier would make the boundary rekey
    // fail on `(organization_id, plan_key)`. Refuse until the move settles
    // (#1511 PR5).
    const pendingTarget = await this.repository.hasPendingSeatPoolTier(
      owner.orgId,
      plan.key,
      this.gateway.livemode,
    );
    if (isFailure(pendingTarget)) return pendingTarget;
    if (pendingTarget.data) return failure('CONFLICT');

    // A pool row that outlived its subscription still carries its assignments
    // until the cancel revokes them. A re-buy below that count would hit the
    // table's `total >= assigned` CHECK in the webhook, so refuse it here with
    // a field error instead of leaving a paid session unapplied.
    const existing = await this.repository.getSeatPool(owner.orgId, plan.key);
    if (isFailure(existing)) return existing;
    if (existing.data && existing.data.assigned > quantity) {
      return failure('UNPROCESSABLE_ENTITY', [
        { code: 'custom', message: ValidationErrorCode.TOO_SMALL, path: ['quantity'] },
      ]);
    }

    const priceResult = await this.resolveCheckoutPriceId(plan);
    if (isFailure(priceResult)) return priceResult;

    // One clock snapshot for the key and expiry. The key carries the quantity,
    // so a retry with a different N is a different Stripe session.
    const nowMs = Date.now();

    return this.gateway.createCheckoutSession(
      this.checkoutSessionInput({
        owner,
        plan,
        priceId: priceResult.data,
        locale,
        nowMs,
        quantity,
        purpose: 'seat_pool',
      }),
    );
  }

  /**
   * The provider input for both purchase paths. One builder keeps the catalog
   * snapshot, the single clock and the idempotency rule together: a plan key
   * collapses retries by owner/plan/bucket, a pool key also carries the paid
   * seat count.
   */
  private checkoutSessionInput(input: {
    owner: PaymentOwner;
    plan: CatalogPlan;
    priceId: string | undefined;
    locale: BillingLocale;
    nowMs: number;
    quantity?: number;
    purpose?: 'seat_pool';
  }): CreateCheckoutSessionInput {
    const { owner, plan, priceId, locale, nowMs, quantity, purpose } = input;

    return {
      owner,
      planKey: plan.key,
      planName: plan.name,
      amount: plan.priceMonthly,
      currency: plan.currency,
      billingCycle: 'monthly',
      priceId,
      ...(quantity === undefined ? {} : { quantity }),
      ...(purpose === undefined ? {} : { purpose }),
      locale,
      expiresAt: checkoutExpiresAt(nowMs),
      idempotencyKey:
        purpose === 'seat_pool'
          ? poolCheckoutIdempotencyKey(owner, plan.key, locale, quantity ?? 1, nowMs)
          : checkoutIdempotencyKey(owner, plan.key, locale, nowMs),
    };
  }

  /**
   * A Stripe checkout needs a mapped Price that still charges exactly the
   * catalog amount/currency/month; the mock adapter has no provider price.
   * `owner` selects the plan purchase's active-subscription guard; a pool omits
   * it because `hasLiveSeatPool` is its own duplicate check and the
   * organization already has a plan row.
   */
  private async resolveCheckoutPriceId(
    plan: CatalogPlan,
    owner?: PaymentOwner,
  ): Promise<ServiceResult<string | undefined>> {
    if (this.gateway.driver !== 'stripe') return success(undefined);
    if (owner) return this.resolveStripePrice(plan, owner);
    return this.resolveListedPriceId(plan);
  }

  /**
   * Stripe-only preconditions for a plan: no second live subscription for the
   * owner, and a mapped Price that still charges the catalog amount.
   */
  private async resolveStripePrice(
    plan: CatalogPlan,
    owner: PaymentOwner,
  ): Promise<ServiceResult<string>> {
    const active = await this.repository.findActiveSubscription(owner, this.gateway.livemode);
    if (isFailure(active)) return active;
    if (active.data) return failure('CONFLICT');

    return this.resolveListedPriceId(plan);
  }

  /** The mapped monthly Price, validated against the catalog row. */
  private async resolveListedPriceId(plan: CatalogPlan): Promise<ServiceResult<string>> {
    const listed = await this.repository.findListedPrice(
      plan.key,
      'monthly',
      this.gateway.livemode,
    );
    if (isFailure(listed)) return listed;

    const mismatch = validateListedPrice(plan, listed.data);
    if (mismatch) {
      logError('billing.price_mismatch', { planKey: plan.key, reason: mismatch });
      return failure('SERVICE_UNAVAILABLE');
    }

    return success(listed.data!.stripePriceId);
  }

  /**
   * The shared billing read model (#662 §7.4).
   *
   * Stripe mode reads `billing_subscriptions` through the caller's session
   * client, so the own-row/`org.billing.manage` RLS policies decide visibility.
   * Mock mode has no subscription row at all: it synthesizes the effective plan
   * (`/me/plan`) and keeps every provider action disabled, which is exactly
   * what the existing mock QA specs expect.
   *
   * The plan fields describe the plan behind the row the read selects: the
   * effective entitlement in the default org-first mode (#971), so it cannot
   * disagree with `/me/plan` for a seated student, and the caller's own
   * `profiles.personal_plan_key` in personal mode, the same answer
   * `/me/personal-plan` gives. The mirror supplies only lifecycle state
   * (status/dates/cancel/pending plan).
   *
   * `personal` asks for the caller's own row and plan (`/app/billing`,
   * `/edu/billing`); without it the read keeps the org-first owner and
   * effective plan of `/manage/billing`.
   */
  async getSubscription(
    ctx: RequestContext,
    personal = false,
  ): Promise<ServiceResult<BillingSubscriptionView>> {
    const planResult = personal
      ? await this.plans.getPersonalPlan(ctx)
      : await this.plans.getMyPlan(ctx);

    // A caller with no plan yet (an incomplete account) still gets a read model;
    // a real database failure must not be hidden behind a synthetic free plan.
    if (isFailure(planResult) && planResult.error !== 'NOT_FOUND') return planResult;

    const selectedPlan = planResult.success ? planResult.data : null;
    const base: BillingSubscriptionView = {
      provider: this.gateway.driver,
      planKey: selectedPlan?.key ?? null,
      planName: selectedPlan?.name ?? null,
      billedPlanKey: null,
      billedPlanName: null,
      entitlementAppliedPlanKey: null,
      status: selectedPlan ? (selectedPlan.priceMonthly > 0 ? 'active' : 'free') : 'none',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      pendingPlanKey: null,
      priceMonthly: selectedPlan?.priceMonthly ?? 0,
      currency: selectedPlan?.currency ?? 'PLN',
      canManagePortal: false,
      canChangePlan: false,
      canCancel: false,
      // The simulation never exposes a hosted Stripe invoice.
      hostedInvoiceUrl: null,
    };

    const owner = ownerFromContext(ctx, personal);

    if (this.gateway.driver === 'mock') {
      // The simulation owns no provider subscription, but its plan changes are
      // walkable, so the card offers them. There is no portal and no cancel.
      // The organization surface is only for its owner: a member without
      // `org.billing.manage` resolves a personal owner there, and the change
      // then fails the plan-family rule, so offering it would be a dead end.
      return success({
        ...base,
        canChangePlan: selectedPlan !== null && (personal || owner.type === 'org'),
      });
    }

    const subscriptionResult = await this.reads.findSubscription(owner, this.gateway.livemode);
    if (isFailure(subscriptionResult)) return subscriptionResult;

    const subscription = subscriptionResult.data;
    if (!subscription) return success(base);

    // No selected plan is unusual, but the mirror still knows what Stripe
    // bills, so fall back to the catalog row for display values only.
    let planKey = base.planKey;
    let planName = base.planName;
    let priceMonthly = base.priceMonthly;
    let currency = base.currency;
    let billedPlanName: string | null;

    if (!selectedPlan) {
      const catalog = await this.repository.getPlan(subscription.planKey);
      if (isFailure(catalog)) return catalog;
      planKey = subscription.planKey;
      planName = catalog.data?.name ?? subscription.planKey;
      priceMonthly = catalog.data?.priceMonthly ?? 0;
      currency = catalog.data?.currency ?? 'PLN';
      billedPlanName = catalog.data?.name ?? null;
    } else if (selectedPlan.key === subscription.planKey) {
      billedPlanName = selectedPlan.name;
    } else {
      // The selected plan differs from the billed row (a seat/comped plan in
      // the default read); resolve the name of the plan Stripe actually bills
      // for the success-page confirmation.
      const catalog = await this.repository.getPlan(subscription.planKey);
      if (isFailure(catalog)) return catalog;
      billedPlanName = catalog.data?.name ?? null;
    }

    const invoiceResult = await this.reads.findLatestHostedInvoiceUrl({
      userId: ctx.userId,
      organizationId: owner.type === 'org' ? owner.orgId : null,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
    });
    if (isFailure(invoiceResult)) return invoiceResult;

    const status = isBillingReadStatus(subscription.status) ? subscription.status : 'none';
    const subscribable = SUBSCRIBABLE_STATUSES.has(subscription.status);

    // A visible row is always one the caller may act on: the org row is visible
    // only through the `org.billing.manage` RLS branch, and the owner is org
    // exactly when the caller holds that key (`ownerFromContext`); a personal
    // row is the caller's own.
    return success({
      ...base,
      planKey,
      planName,
      billedPlanKey: subscription.planKey,
      billedPlanName,
      entitlementAppliedPlanKey: subscription.entitlementAppliedPlanKey,
      status,
      currentPeriodEnd: subscription.currentPeriodEnd,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      // A scheduled change that already landed is history: the applied plan
      // (what Stripe bills) equals the marker, so never render "changing to the
      // current plan".
      pendingPlanKey:
        subscription.pendingPlanKey && subscription.pendingPlanKey !== subscription.planKey
          ? subscription.pendingPlanKey
          : null,
      priceMonthly,
      currency,
      canManagePortal: true,
      canChangePlan: subscribable,
      canCancel: subscribable,
      hostedInvoiceUrl: invoiceResult.data,
    });
  }

  /**
   * Open the Billing Portal for the authenticated owner (#662 §7.1).
   *
   * The owner comes from `ctx` plus the server-side `personal` literal: an
   * organization owner already required `org.billing.manage` in the active org
   * inside `ownerFromContext`, so the `active_org_id` cookie hint alone never
   * authorizes an org call, and `personal` never names an owner id. A missing
   * customer mapping is a clean `NOT_FOUND` ("buy a plan"), never a broken
   * portal.
   */
  async createPortalSession(
    ctx: RequestContext,
    locale: BillingLocale = 'pl',
    personal = false,
  ): Promise<ServiceResult<{ url: string }>> {
    const owner = ownerFromContext(ctx, personal);

    const returnUrl = `${getSiteUrl()}${
      personal ? personalBillingPath(ctx.accountType) : billingPath(ctx.accountType)
    }`;

    // The mock has no customer mapping or hosted portal; it returns the local
    // account-type-aware billing page.
    if (this.gateway.driver === 'mock') {
      return this.gateway.createPortalSession({ owner, returnUrl, locale });
    }

    const customer = await this.repository.findCustomer(owner, this.gateway.livemode);
    if (isFailure(customer)) return customer;
    if (!customer.data) return failure('NOT_FOUND');

    return this.gateway.createPortalSession({
      owner,
      customerId: customer.data.stripeCustomerId,
      returnUrl,
      locale,
    });
  }

  /**
   * Upgrade by paying the prorated difference through Checkout, or downgrade at
   * period end (#1610). The entitlement is **not** written here: the completion
   * path and the webhook apply the target plan when Stripe reports the new
   * price.
   */
  async changePlan(
    ctx: RequestContext,
    targetPlanKey: string,
    personal = false,
  ): Promise<ServiceResult<ChangePlanResult>> {
    const resolved = await this.resolvePlanChange(ctx, targetPlanKey, personal);
    if (isFailure(resolved)) return resolved;
    const { selection, subscription } = resolved.data;

    const result = await this.gateway.changePlan({
      ...selection,
      idempotencyKey: changePlanIdempotencyKey(
        subscription.stripeSubscriptionId,
        selection.targetPlanKey,
        selection.targetPriceId,
        subscription.currentPeriodEnd,
      ),
    });
    if (isFailure(result)) return result;

    // `pending_plan_key` is a display marker for a scheduled phase. A paid
    // upgrade Checkout writes nothing: the plan moves only when its completion
    // runs, and abandoning the checkout must leave every marker as it was.
    if (result.data.status === 'scheduled') {
      await this.writePendingMarker(subscription.stripeSubscriptionId, selection.targetPlanKey);
    } else if (result.data.status === 'applied' && result.data.releasedSchedule) {
      // The applied change detached the schedule the marker described.
      await this.writePendingMarker(subscription.stripeSubscriptionId, null);
    }

    return success(result.data);
  }

  /** The display marker never fails a provider change that already landed. */
  private async writePendingMarker(
    stripeSubscriptionId: string,
    planKey: string | null,
  ): Promise<void> {
    const marker = await this.repository.setPendingPlan(stripeSubscriptionId, planKey);
    if (isFailure(marker)) {
      // The provider change already succeeded; a failed marker must not invite
      // a retry that would create a second schedule or a second charge.
      logWarn('billing.pending_plan_marker_failed', {
        subscriptionId: stripeSubscriptionId,
        planKey,
      });
    }
  }

  /**
   * The read-only amount/date preview for the same change. It resolves the
   * request exactly like `changePlan` but performs no mirror write and no
   * provider mutation; a provider that cannot preview is a failure, never an
   * estimated amount.
   */
  async previewChange(
    ctx: RequestContext,
    targetPlanKey: string,
    personal = false,
  ): Promise<ServiceResult<ChangePlanPreview>> {
    const resolved = await this.resolvePlanChange(ctx, targetPlanKey, personal);
    if (isFailure(resolved)) return resolved;

    return this.gateway.previewChange(resolved.data.selection);
  }

  /**
   * The owner, current and target plans, direction, customer and mapped target
   * price one plan change needs. Preview and change both call this function, so
   * a preview can never describe a different change.
   *
   * The simulation has no subscription mirror row and no provider Price, so it
   * reads the current plan from the same entitlement read the billing page uses
   * and prices the change from the catalog. The owner authority, the plan
   * family, the assignment rule and the direction agreement stay identical on
   * both drivers.
   */
  private async resolvePlanChange(
    ctx: RequestContext,
    targetPlanKey: string,
    personal: boolean,
  ): Promise<ServiceResult<{ selection: ChangePlanSelection; subscription: ActiveSubscription }>> {
    const owner = ownerFromContext(ctx, personal);

    const targetResult = await resolvePurchasablePlan(this.repository, targetPlanKey, {
      userId: ctx.userId,
      accountType: ctx.accountType,
    });
    if (isFailure(targetResult)) return targetResult;

    const target = targetResult.data.plan;

    // A plan belongs to exactly one family; an organization plan can never be
    // attached to a personal owner (and vice versa), even if a caller guesses
    // the key.
    if (targetResult.data.isOrgPlan !== (owner.type === 'org')) return failure('FORBIDDEN');

    // The same assignment rule as checkout: an unlisted contract plan is
    // changeable only by its pinned organization (B3).
    const assignment = await resolvePlanAssignment(this.repository, target, owner);
    if (isFailure(assignment)) return assignment;

    // Only the fields the direction and the selection need are shared between
    // the two reads: a mirror row and a catalog row both carry them.
    let current: { key: string; priceMonthly: number; sortOrder: number };
    let subscription: ActiveSubscription;

    if (this.gateway.driver === 'mock') {
      // The simulation keeps no `billing_subscriptions` row: the effective
      // plan (`/me/personal-plan` or `/me/plan`) is the current one.
      const currentResult = personal
        ? await this.plans.getPersonalPlan(ctx)
        : await this.plans.getMyPlan(ctx);
      if (isFailure(currentResult)) return currentResult;
      current = currentResult.data;

      subscription = {
        stripeSubscriptionId: `mock:${owner.type}:${
          owner.type === 'org' ? owner.orgId : owner.userId
        }:${current.key}`,
        status: 'active',
        planKey: current.key,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        pendingPlanKey: null,
      };
    } else {
      const activeResult = await this.repository.findActiveSubscription(
        owner,
        this.gateway.livemode,
      );
      if (isFailure(activeResult)) return activeResult;
      const active = activeResult.data;
      if (!active) return failure('NOT_FOUND');

      const currentResult = await this.repository.getPlan(active.planKey);
      if (isFailure(currentResult)) return currentResult;
      if (!currentResult.data) return failure('NOT_FOUND');
      current = currentResult.data;
      subscription = active;
    }

    if (current.key === target.key) return failure('BAD_REQUEST');

    // Money-affecting direction must not depend on a display-only sort order:
    // require the catalog price and sort order to agree, and fail closed when a
    // catalog edit makes them disagree.
    const priceDirection =
      target.priceMonthly > current.priceMonthly
        ? 'upgrade'
        : target.priceMonthly < current.priceMonthly
          ? 'downgrade'
          : null;
    const sortDirection =
      target.sortOrder > current.sortOrder
        ? 'upgrade'
        : target.sortOrder < current.sortOrder
          ? 'downgrade'
          : null;

    if (!priceDirection && !sortDirection) return failure('BAD_REQUEST');
    if (priceDirection && sortDirection && priceDirection !== sortDirection) {
      logError('billing.plan_direction_mismatch', {
        currentPlanKey: current.key,
        targetPlanKey: target.key,
      });
      return failure('SERVICE_UNAVAILABLE');
    }
    const direction: 'upgrade' | 'downgrade' = priceDirection ?? sortDirection ?? 'upgrade';

    // The simulation has no provider Price and no customer mapping, so the
    // selection carries empty ids and the catalog amounts above price it.
    let customerId = '';
    let targetPriceId = '';
    if (this.gateway.driver !== 'mock') {
      const customer = await this.repository.findCustomer(owner, this.gateway.livemode);
      if (isFailure(customer)) return customer;
      if (!customer.data) return failure('NOT_FOUND');
      customerId = customer.data.stripeCustomerId;

      const listed = await this.repository.findListedPrice(
        target.key,
        'monthly',
        this.gateway.livemode,
      );
      if (isFailure(listed)) return listed;

      const mismatch = validateListedPrice(target, listed.data);
      if (mismatch) {
        logError('billing.price_mismatch', { planKey: target.key, reason: mismatch });
        return failure('SERVICE_UNAVAILABLE');
      }
      targetPriceId = listed.data!.stripePriceId;
    }

    return success({
      selection: {
        owner,
        customerId,
        subscriptionId: subscription.stripeSubscriptionId,
        currentPlanKey: current.key,
        targetPlanKey: target.key,
        targetPriceId,
        planName: target.name,
        currency: target.currency,
        currentAmount: current.priceMonthly,
        targetAmount: target.priceMonthly,
        direction,
        resume: subscription.cancelAtPeriodEnd,
        pendingPlanKey: subscription.pendingPlanKey,
      },
      subscription,
    });
  }

  /**
   * Cancel at period end, or reactivate before it takes effect (#662 §7.3).
   * The mirror and the entitlement change only when the webhook arrives, so a
   * cancelled subscription keeps access until `customer.subscription.deleted`.
   */
  async cancelSubscription(
    ctx: RequestContext,
    cancel: boolean,
    personal = false,
  ): Promise<ServiceResult<{ cancelAtPeriodEnd: boolean }>> {
    const prepared = await this.prepareLiveAction(ctx, personal);
    if (isFailure(prepared)) return prepared;
    const { owner, subscription, customer } = prepared.data;

    const result = await this.gateway.cancelAtPeriodEnd({
      owner,
      customerId: customer.stripeCustomerId,
      subscriptionId: subscription.stripeSubscriptionId,
      cancel,
    });
    if (isFailure(result)) return result;

    // A released schedule means a previously scheduled downgrade will no longer
    // happen; clear the display marker that described it.
    if (result.data.releasedSchedule) {
      const marker = await this.repository.setPendingPlan(subscription.stripeSubscriptionId, null);
      if (isFailure(marker)) {
        logWarn('billing.pending_plan_marker_failed', {
          subscriptionId: subscription.stripeSubscriptionId,
        });
      }
    }

    return success({ cancelAtPeriodEnd: result.data.cancelAtPeriodEnd });
  }

  /**
   * "Keep my current plan": detach a downgrade scheduled at
   * `current_period_end` without writing an entitlement (#662 §2.5). The plan
   * was never changed on the provider, so the mirror/entitlement stay put; only
   * the display marker is cleared once Stripe confirms the release.
   */
  async releaseScheduledChange(
    ctx: RequestContext,
    personal = false,
  ): Promise<ServiceResult<ReleaseScheduledPlanResult>> {
    const prepared = await this.prepareLiveAction(ctx, personal);
    if (isFailure(prepared)) return prepared;
    const { owner, subscription, customer } = prepared.data;

    const observedMarker = subscription.pendingPlanKey;
    const result = await this.gateway.releaseScheduledPlan({
      owner,
      customerId: customer.stripeCustomerId,
      subscriptionId: subscription.stripeSubscriptionId,
      currentPlanKey: subscription.planKey,
    });
    if (isFailure(result)) return result;

    if (result.data.released && observedMarker) {
      // Compare-and-clear on the marker we saw, not an unconditional wipe: a
      // concurrent change-plan may have written a newer scheduled target.
      const marker = await this.repository.clearPendingPlanIfApplied(
        subscription.stripeSubscriptionId,
        observedMarker,
      );
      if (isFailure(marker)) {
        // The provider schedule is already gone; a stale display marker must
        // not turn a successful release into a retryable error.
        logWarn('billing.pending_plan_marker_failed', {
          subscriptionId: subscription.stripeSubscriptionId,
        });
      }
    }

    return success(result.data);
  }

  /**
   * Verify a Checkout Session belongs to the caller and ask the gateway to run
   * the same idempotent activation path as `checkout.session.completed` (#662
   * X6). The entitlement write stays inside `EntitlementService`; this method
   * never writes one itself. `personal` selects the caller's own owner exactly
   * as the other billing actions do, so a personal plan change still reconciles
   * when the caller has an active organization.
   */
  async reconcileCheckout(
    ctx: RequestContext,
    sessionId: string,
    personal = false,
  ): Promise<ServiceResult<ReconcileCheckoutResult>> {
    const prepared = await this.prepareProviderAction(ctx, personal);
    if (isFailure(prepared)) return prepared;

    return this.gateway.reconcileCheckout({ owner: prepared.data, sessionId });
  }

  /**
   * Owner and driver for a provider action: the owner derivation is the
   * authority (an org owner holds `org.billing.manage`; `personal` selects the
   * caller's own row on the personal billing surfaces), and mock mode has no
   * provider action to take (`NOT_FOUND`, the shape the dashboards already
   * expect).
   */
  private prepareProviderAction(
    ctx: RequestContext,
    personal = false,
  ): Promise<ServiceResult<PaymentOwner>> {
    const owner = ownerFromContext(ctx, personal);
    if (this.gateway.driver === 'mock') return Promise.resolve(failure('NOT_FOUND'));
    return Promise.resolve(success(owner));
  }

  /**
   * The provider action that needs the live subscription: owner and authority
   * first, then the subscription and its customer mapping (a missing one is a
   * clean `NOT_FOUND`, "buy a plan", never a broken call).
   */
  private async prepareLiveAction(
    ctx: RequestContext,
    personal = false,
  ): Promise<
    ServiceResult<{
      owner: PaymentOwner;
      subscription: ActiveSubscription;
      customer: CustomerMapping;
    }>
  > {
    const prepared = await this.prepareProviderAction(ctx, personal);
    if (isFailure(prepared)) return prepared;
    const owner = prepared.data;

    const live = await this.loadLiveSubscription(owner);
    if (isFailure(live)) return live;

    return success({ owner, ...live.data });
  }

  private async loadLiveSubscription(
    owner: PaymentOwner,
  ): Promise<ServiceResult<{ subscription: ActiveSubscription; customer: CustomerMapping }>> {
    const activeResult = await this.repository.findActiveSubscription(owner, this.gateway.livemode);
    if (isFailure(activeResult)) return activeResult;
    if (!activeResult.data) return failure('NOT_FOUND');

    const customer = await this.repository.findCustomer(owner, this.gateway.livemode);
    if (isFailure(customer)) return customer;
    if (!customer.data) return failure('NOT_FOUND');

    return success({ subscription: activeResult.data, customer: customer.data });
  }
}

export const billingService = wrapService(new BillingService(getPaymentGateway), 'billing.service');
