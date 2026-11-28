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
import type { StripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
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
  /** A seat-pool purchase instead of a plan purchase (#1511). */
  kind?: 'pool';
  /** Paid seats; required for a pool. */
  quantity?: number;
};

type MockCheckoutRules = Pick<
  StripeBillingRepository,
  'getPlan' | 'canManageBilling' | 'planIsAssignedToOrg'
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

    // The assignment guard is the same one checkout and change-plan use (B3),
    // so a forged event cannot pin an unlisted plan to another organization.
    const assignment = await resolvePlanAssignment(this.rules, applicable.data.plan, owner.data);
    if (isFailure(assignment)) return assignment;

    const organizationId = owner.data.type === 'org' ? owner.data.orgId : null;
    const plan = applicable.data.plan;

    if (plan.priceMonthly > 0) {
      // Append-only purchase log for "Historia płatności" (#392), through the
      // same writer the Stripe `invoice.paid` handler uses.
      const payment = await this.recordPurchase({
        userId,
        organizationId,
        planKey: plan.key,
        planName: plan.name,
        amount: plan.priceMonthly,
        currency: plan.currency,
        sessionId: event.session_id,
      });
      if (isFailure(payment)) return payment;
    }

    // The only entitlement writer (#662 §6.6). Absolute writes make a genuine
    // replay harmless; an org purchase never touches the buyer's personal plan.
    const entitlement = await this.entitlements.applyPlan(
      owner.data.type === 'org'
        ? { type: 'org', orgId: owner.data.orgId }
        : { type: 'user', userId: owner.data.userId },
      plan.key,
    );
    if (isFailure(entitlement)) return entitlement;

    return success(undefined);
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

    const ownerResult = await resolvePoolOwner(this.rules, { userId, accountType }, event.org_id);
    if (isFailure(ownerResult)) return ownerResult;
    const owner = ownerResult.data;
    if (owner.type !== 'org') return failure('INTERNAL_SERVER');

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
