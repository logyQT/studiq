import type { AccountType } from '@studiq/authz';
import { wrapService } from '@studiq/server/lib/observability';
import {
  resolveApplicablePlan,
  resolveCheckoutOwner,
  resolvePlanAssignment,
  resolvePoolOwner,
  resolvePurchasablePoolPlan,
} from '@studiq/server/lib/payment/checkout-rules';
import {
  type PaymentHistoryWriter,
  paymentHistoryWriter,
} from '@studiq/server/lib/payment/payment-history.repository';
import {
  type SeatPoolPurchaseWriter,
  seatPoolPurchaseWriter,
} from '@studiq/server/lib/payment/seat-pool-purchase.repository';
import {
  type SeatPoolQuantityRepository,
  seatPoolQuantityRepository,
} from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import type { PaymentOwner } from '@studiq/server/lib/payment/payment-gateway';
import type {
  CatalogPlan,
  StripeBillingRepository,
} from '@studiq/server/lib/payment/stripe-repository';
import { stripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import {
  type EntitlementService,
  entitlementService,
} from '@studiq/server/services/entitlement.service';

/**
 * The (mock) Stripe event fields the service may trust. The caller identity is
 * deliberately absent: it comes from the authenticated RequestContext
 * (`ctx.userId`), never from the request body.
 */
export type MockWebhookEvent = {
  type: string;
  session_id: string;
  plan_id: string;
  org_id?: string;
  /**
   * `pool` is a seat-pool purchase; `pool_quantity` is the paid seat increase
   * the mock form completes after a hosted-Checkout simulation (#1511 PR4);
   * `pool_tier` is a licence-tier move of a pool (#1511 PR5); `plan_change` is
   * the difference an upgrade paid in the simulation (#1610).
   */
  kind?: 'pool' | 'pool_quantity' | 'pool_tier' | 'plan_change';
  /** Paid seats; required for a pool purchase. */
  quantity?: number;
  /** The pool a quantity or tier change belongs to. */
  pool_id?: string;
  /** The paid count an increase moves to. */
  target_quantity?: number;
  /** `plan_change` / `pool_tier`: the plan or tier the caller moved from. */
  from_plan_id?: string;
  /** `plan_change` / `pool_tier`: the difference actually paid, in minor units. */
  amount?: number;
};

type MockCheckoutRules = Pick<
  StripeBillingRepository,
  'getPlan' | 'canManageBilling' | 'planIsAssignedToOrg' | 'getSeatPool'
>;
type MockEntitlements = Pick<EntitlementService, 'applyPlan'>;

/** A replayed session id must name the same purchase, or it is a conflict. */
function isSamePurchase(
  existing: { userId: string; organizationId: string | null; planKey: string } | null,
  expected: { userId: string; organizationId: string | null; planKey: string },
): boolean {
  return (
    existing?.userId === expected.userId &&
    existing.organizationId === expected.organizationId &&
    existing.planKey === expected.planKey
  );
}

/**
 * Completion half of the simulated provider (workstream A).
 *
 * The mock checkout page posts one authenticated command per purchase (and the
 * QA fixtures use the same command to simulate a lifecycle change). This
 * service applies exactly the same downstream domain behaviour as the Stripe
 * webhook path:
 *
 * 1. plan/owner rules come from the shared `checkout-rules` validator, so the
 *    mock cannot accept a plan or an org the real path would refuse;
 * 2. the entitlement is written only by `EntitlementService`, never here;
 * 3. a **paid** plan writes the purchase history row through the shared
 *    provider-neutral writer (`provider='mock'`, `session_id` uniqueness). A
 *    free plan is a lifecycle change (like Stripe's `customer.subscription.deleted`)
 *    and writes no history row.
 *
 * A `kind: 'pool'` command is the seat-pool branch (#1511): it resolves a
 * licence plan, records `price × quantity`, then writes the pool and its mirror.
 * It never calls `applyPlan`: the organization plan does not move for a pool.
 *
 * Replay is record-first: a session id that already owns a different purchase
 * is rejected with `CONFLICT` before any entitlement is written, so a forged or
 * stale `session_id` cannot re-entitle another owner or another plan. A replay
 * of the *same* purchase is a no-op that also re-applies the absolute
 * entitlement, which self-heals a crash between the two writes.
 *
 * There is deliberately no `stripe_webhook_events` row: the mock webhook is a
 * single authenticated command, not a provider retry stream.
 */
export class MockStripeService {
  constructor(
    private readonly rules: MockCheckoutRules = stripeBillingRepository,
    private readonly entitlements: MockEntitlements = entitlementService,
    private readonly payments: PaymentHistoryWriter = paymentHistoryWriter,
    private readonly pools: SeatPoolPurchaseWriter = seatPoolPurchaseWriter,
    private readonly quantities: Pick<
      SeatPoolQuantityRepository,
      | 'findPoolSubscription'
      | 'applyQuantity'
      | 'setTotal'
      | 'clearPendingQuantityIfApplied'
      | 'applySeatPoolTier'
      | 'setPoolPlanKey'
    > = seatPoolQuantityRepository,
  ) {}

  async handleWebhook(
    event: MockWebhookEvent,
    accountType: AccountType,
    // The authenticated caller (ctx.userId), never the request body.
    userId: string,
  ): Promise<ServiceResult<void>> {
    if (event.type !== 'checkout.session.completed') return success(undefined);

    if (event.kind === 'pool') {
      return this.handlePoolWebhook(event, accountType, userId);
    }

    if (event.kind === 'pool_quantity') {
      return this.handlePoolQuantityWebhook(event, accountType, userId);
    }

    if (event.kind === 'pool_tier') {
      return this.handlePoolTierWebhook(event, accountType, userId);
    }

    if (event.kind === 'plan_change') {
      return this.handlePlanChangeWebhook(event, accountType, userId);
    }

    const target = await this.resolvePlanEvent(event, accountType, userId);
    if (isFailure(target)) return target;

    return this.recordAndApplyPlan({
      ...target.data,
      userId,
      amount: target.data.plan.priceMonthly,
      sessionId: event.session_id,
    });
  }

  /**
   * The plan, the owner and the assignment guard a simulated plan purchase and
   * a plan change share (B3): a forged event cannot pin an unlisted plan to
   * another organization, and an organization event is proven by
   * `org.billing.manage` in the target org.
   */
  private async resolvePlanEvent(
    event: MockWebhookEvent,
    accountType: AccountType,
    userId: string,
  ): Promise<ServiceResult<{ plan: CatalogPlan; owner: PaymentOwner }>> {
    const applicable = await resolveApplicablePlan(this.rules, event.plan_id, {
      userId,
      accountType,
    });
    if (isFailure(applicable)) return applicable;

    const owner = await resolveCheckoutOwner(
      this.rules,
      applicable.data,
      { userId, accountType },
      event.org_id,
    );
    if (isFailure(owner)) return owner;

    const assignment = await resolvePlanAssignment(this.rules, applicable.data.plan, owner.data);
    if (isFailure(assignment)) return assignment;

    return success({ plan: applicable.data.plan, owner: owner.data });
  }

  /**
   * The append-only purchase log (#392) and the only entitlement writer
   * (#662 §6.6). A zero amount records no row: a free lifecycle change and a
   * simulated downgrade have nothing to charge. Absolute writes make a genuine
   * replay harmless; an org purchase never touches the buyer's personal plan.
   */
  private async recordAndApplyPlan(input: {
    plan: CatalogPlan;
    owner: PaymentOwner;
    userId: string;
    amount: number;
    sessionId: string;
  }): Promise<ServiceResult<void>> {
    const { plan, owner, userId, amount, sessionId } = input;

    if (amount > 0) {
      const payment = await this.recordPurchase({
        userId,
        organizationId: owner.type === 'org' ? owner.orgId : null,
        planKey: plan.key,
        planName: plan.name,
        amount,
        currency: plan.currency,
        sessionId,
      });
      if (isFailure(payment)) return payment;
    }

    const entitlement = await this.entitlements.applyPlan(
      owner.type === 'org'
        ? { type: 'org', orgId: owner.orgId }
        : { type: 'user', userId: owner.userId },
      plan.key,
    );
    if (isFailure(entitlement)) return entitlement;

    return success(undefined);
  }

  /**
   * The completion of a simulated plan change (#1610): the same resolve, owner,
   * assignment and apply path as a purchase, but the history row carries the
   * difference the preview asked for rather than the target's monthly price.
   *
   * The form names the plan it moved from and the difference it paid, and both
   * come from the browser. The mock therefore re-derives them from the
   * catalogue: a forged amount cannot record a payment the preview never asked
   * for, and a change to the plan it is already on is refused.
   *
   * The simulated provider keeps no renewal boundary, so a decrease reaches
   * this command with `amount: 0` and applies at once. A replay of the same
   * session is a no-op that re-applies the absolute entitlement, and a session
   * that already names another purchase is refused before any write.
   */
  private async handlePlanChangeWebhook(
    event: MockWebhookEvent,
    accountType: AccountType,
    userId: string,
  ): Promise<ServiceResult<void>> {
    const amount = event.amount ?? 0;
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 2_147_483_647) {
      return failure('BAD_REQUEST');
    }

    const target = await this.resolvePlanEvent(event, accountType, userId);
    if (isFailure(target)) return target;

    if (!event.from_plan_id) return failure('BAD_REQUEST');
    const fromResult = await this.rules.getPlan(event.from_plan_id);
    if (isFailure(fromResult)) return fromResult;
    const from = fromResult.data;
    if (!from || from.key === target.data.plan.key) return failure('BAD_REQUEST');
    if (amount !== Math.max(0, target.data.plan.priceMonthly - from.priceMonthly)) {
      return failure('BAD_REQUEST');
    }

    return this.recordAndApplyPlan({
      ...target.data,
      userId,
      amount,
      sessionId: event.session_id,
    });
  }

  /**
   * The pool completion: paid seats become a pool row and a mirror row, and the
   * purchase history records `price × quantity`. No entitlement is applied.
   */
  private async handlePoolWebhook(
    event: MockWebhookEvent,
    accountType: AccountType,
    userId: string,
  ): Promise<ServiceResult<void>> {
    const quantity = event.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
      return failure('BAD_REQUEST');
    }

    const planResult = await resolvePurchasablePoolPlan(this.rules, event.plan_id);
    if (isFailure(planResult)) return planResult;
    const plan = planResult.data;

    const ownerResult = await this.resolvePoolBillingOwner(event, accountType, userId);
    if (isFailure(ownerResult)) return ownerResult;
    const owner = ownerResult.data;

    const amount = plan.priceMonthly * quantity;
    // `payments.amount` is an int4 (minor units); a count that overflows it is
    // refused here rather than surfacing as an opaque database error.
    if (!Number.isSafeInteger(amount) || amount > 2_147_483_647) {
      return failure('BAD_REQUEST');
    }

    const recorded = await this.recordPurchase({
      userId,
      organizationId: owner.orgId,
      planKey: plan.key,
      planName: plan.name,
      amount,
      currency: plan.currency,
      sessionId: event.session_id,
    });
    if (isFailure(recorded)) return recorded;

    const written = await this.pools.recordPoolPurchase({
      organizationId: owner.orgId,
      purchaserUserId: userId,
      planKey: plan.key,
      quantity,
      sessionId: event.session_id,
      livemode: false,
    });
    if (isFailure(written)) return written;

    return success(undefined);
  }

  /**
   * The completion of a simulated seat increase (#1511 PR4). The mock Checkout
   * URL sent the manager to the same form a purchase uses; this applies the
   * target count through the same fenced pool write the Stripe completion uses,
   * with no provider call and no proration. A pool with no provider mirror (a
   * development pool) writes `total` alone.
   *
   * The simulated provider has no renewal boundary, so a decrease applies
   * immediately in `SeatService`; this event is only an increase.
   */
  private async handlePoolQuantityWebhook(
    event: MockWebhookEvent,
    accountType: AccountType,
    userId: string,
  ): Promise<ServiceResult<void>> {
    const target = event.target_quantity;
    if (typeof target !== 'number' || !Number.isInteger(target) || target < 1) {
      return failure('BAD_REQUEST');
    }
    if (!event.pool_id) return failure('BAD_REQUEST');

    const ownerResult = await this.resolvePoolBillingOwner(event, accountType, userId);
    if (isFailure(ownerResult)) return ownerResult;
    const owner = ownerResult.data;

    // `plan_id` and `pool_id` must name the same pool, so a forged event cannot
    // buy seats into another organization's pool.
    const pool = await this.rules.getSeatPool(owner.orgId, event.plan_id);
    if (isFailure(pool)) return pool;
    if (pool.data?.id !== event.pool_id) return failure('NOT_FOUND');

    const mirror = await this.quantities.findPoolSubscription(owner.orgId, pool.data.id, false);
    if (isFailure(mirror)) return mirror;

    if (!mirror.data) {
      const written = await this.quantities.setTotal(pool.data.id, target);
      if (isFailure(written)) return written;
      return written.data === 'below_assigned' ? failure('CONFLICT') : success(undefined);
    }

    const applied = await this.quantities.applyQuantity({
      poolId: pool.data.id,
      subscriptionId: mirror.data.subscriptionId,
      expectedGeneration: mirror.data.snapshotGeneration,
      quantity: target,
    });
    if (isFailure(applied)) return applied;
    // A replay finds the target already applied (`stale`); both are a settled
    // purchase, and the table floor is a real refusal.
    if (applied.data === 'below_assigned') return failure('CONFLICT');

    const cleared = await this.quantities.clearPendingQuantityIfApplied(
      mirror.data.subscriptionId,
      target,
    );
    if (isFailure(cleared)) return cleared;

    return success(undefined);
  }

  /**
   * The completion of a simulated tier move (#1511 PR5). The form names the
   * pool, the tier it moved from and the difference it paid, and all three come
   * from the browser. The mock therefore re-derives the amount from the
   * catalogue and requires the pool to belong to the caller's organization and
   * to still bill the tier it moved from. A replayed session is a no-op: the
   * mirror's generation has moved, so the fenced write answers `stale` and
   * changes nothing.
   */
  private async handlePoolTierWebhook(
    event: MockWebhookEvent,
    accountType: AccountType,
    userId: string,
  ): Promise<ServiceResult<void>> {
    if (!event.pool_id || !event.from_plan_id) return failure('BAD_REQUEST');
    const amount = event.amount;
    if (
      typeof amount !== 'number' ||
      !Number.isSafeInteger(amount) ||
      amount < 0 ||
      amount > 2_147_483_647
    ) {
      return failure('BAD_REQUEST');
    }

    const ownerResult = await this.resolvePoolBillingOwner(event, accountType, userId);
    if (isFailure(ownerResult)) return ownerResult;
    const owner = ownerResult.data;

    const targetResult = await resolvePurchasablePoolPlan(this.rules, event.plan_id);
    if (isFailure(targetResult)) return targetResult;
    const target = targetResult.data;

    const fromResult = await this.rules.getPlan(event.from_plan_id);
    if (isFailure(fromResult)) return fromResult;
    const from = fromResult.data;
    if (!from || from.key === target.key) return failure('BAD_REQUEST');

    // The event must name this organization's own pool, on the tier it claims
    // to move from. A replay after the move finds the pool on the target tier
    // and is a no-op, not a second rekey.
    const pool = await this.rules.getSeatPool(owner.orgId, from.key);
    if (isFailure(pool)) return pool;
    if (pool.data?.id !== event.pool_id) {
      const moved = await this.rules.getSeatPool(owner.orgId, target.key);
      if (isFailure(moved)) return moved;
      return moved.data?.id === event.pool_id ? success(undefined) : failure('NOT_FOUND');
    }

    const mirror = await this.quantities.findPoolSubscription(owner.orgId, pool.data.id, false);
    if (isFailure(mirror)) return mirror;
    if (mirror.data && mirror.data.planKey !== from.key) return failure('BAD_REQUEST');

    const quantity = mirror.data?.quantity ?? pool.data.total;
    const expected = Math.max(0, target.priceMonthly - from.priceMonthly) * quantity;
    if (amount !== expected) return failure('BAD_REQUEST');

    if (mirror.data) {
      const applied = await this.quantities.applySeatPoolTier({
        poolId: pool.data.id,
        subscriptionId: mirror.data.subscriptionId,
        expectedGeneration: mirror.data.snapshotGeneration,
        targetPlanKey: target.key,
        targetPriceId: `mock_price_${target.key}`,
        total: quantity,
      });
      if (isFailure(applied)) return applied;
      if (applied.data === 'taken') return failure('CONFLICT');
      if (applied.data === 'missing') return failure('NOT_FOUND');
      // `applied` and a replayed `stale` are both a settled move.
      return success(undefined);
    }

    const written = await this.quantities.setPoolPlanKey(pool.data.id, target.key);
    if (isFailure(written)) return written;
    if (written.data === 'taken') return failure('CONFLICT');
    if (written.data === 'missing') return failure('NOT_FOUND');
    return success(undefined);
  }

  /**
   * The organization that pays for a simulated pool event. The same rule as the
   * real checkout: the caller's identity is the authenticated context, and the
   * event only names which organization.
   */
  private async resolvePoolBillingOwner(
    event: MockWebhookEvent,
    accountType: AccountType,
    userId: string,
  ): Promise<
    ServiceResult<{ type: 'org'; orgId: string; userId: string; accountType: AccountType }>
  > {
    const ownerResult = await resolvePoolOwner(this.rules, { userId, accountType }, event.org_id);
    if (isFailure(ownerResult)) return ownerResult;
    if (ownerResult.data.type !== 'org') return failure('INTERNAL_SERVER');
    return success(ownerResult.data);
  }

  /**
   * Append one purchase row and refuse a session id that already names another
   * purchase. `duplicate` only proves the key exists, so the stored identity is
   * compared before any domain write; a genuine replay is a no-op.
   */
  private async recordPurchase(input: {
    userId: string;
    organizationId: string | null;
    planKey: string;
    planName: string;
    amount: number;
    currency: string;
    sessionId: string;
  }): Promise<ServiceResult<void>> {
    const payment = await this.payments.record({
      provider: 'mock',
      ...input,
    });
    if (isFailure(payment)) return payment;

    if (payment.data.outcome === 'duplicate' && !isSamePurchase(payment.data.existing, input)) {
      return failure('CONFLICT');
    }

    return success(undefined);
  }
}
export const mockStripeService = wrapService(new MockStripeService(), 'mock-stripe.service');
