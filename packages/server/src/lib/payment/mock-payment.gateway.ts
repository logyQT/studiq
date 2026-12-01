import type {
  CancelAtPeriodEndInput,
  ChangePlanInput,
  ChangePlanPreview,
  ChangePlanResult,
  ChangePoolTierInput,
  ChangeQuantityInput,
  ChangeQuantityResult,
  CreateCheckoutSessionInput,
  CreatePortalSessionInput,
  PaymentGateway,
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
import { getSiteUrl } from '@studiq/server/lib/site-url';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import {
  type MockStripeService,
  mockStripeService,
} from '@studiq/server/services/mock-stripe.service';

/**
 * Minimal surface of the simulated provider used by the gateway. The checkout
 * URL is provider I/O and lives here; completion (domain writes) stays in
 * `MockStripeService`.
 */
export type MockStripePort = Pick<MockStripeService, 'handleWebhook'>;

/**
 * The simulation adapter. Behaviour is intentionally identical to the old
 * controller → `MockStripeService` path: the fake checkout URL, and an
 * authenticated webhook whose downstream domain behaviour matches Stripe.
 *
 * Domain validation (purchasable plan, org admin) already ran in
 * `BillingService.startCheckout` through the shared checkout rules, so this
 * adapter never re-implements it.
 *
 * The Billing Portal is not simulated: `BillingService` builds the
 * account-type-aware local billing page and the adapter returns it unchanged.
 * Plan changes and cancellation only exist once a real provider owns a
 * subscription, so the mock reports `NOT_FOUND` rather than pretending.
 */
export class MockPaymentGateway implements PaymentGateway {
  readonly driver = 'mock' as const;
  readonly livemode = false;

  constructor(
    private readonly purchases: MockStripePort = mockStripeService,
    private readonly siteUrl: () => string = getSiteUrl,
  ) {}

  createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<ServiceResult<{ url: string; sessionId: string }>> {
    const sessionId = crypto.randomUUID();
    const orgParam = input.owner.type === 'org' ? `&org_id=${input.owner.orgId}` : '';

    if (input.purpose === 'seat_pool') {
      return Promise.resolve(
        success({
          url: `${this.siteUrl()}/checkout?kind=pool&session_id=${sessionId}&plan_id=${input.planKey}&quantity=${
            input.quantity ?? 1
          }${orgParam}`,
          sessionId,
        }),
      );
    }

    return Promise.resolve(
      success({
        url: `${this.siteUrl()}/checkout?session_id=${sessionId}&plan_id=${input.planKey}${orgParam}`,
        sessionId,
      }),
    );
  }

  createPortalSession(
    input: CreatePortalSessionInput,
  ): Promise<ServiceResult<PortalSessionResult>> {
    // There is no hosted portal in the simulation. `BillingService` already
    // built the account-type-aware page, so the mock "portal" is that page.
    return Promise.resolve(success({ url: input.returnUrl }));
  }

  /**
   * The simulation has no subscription to update.
   *
   * - An increase returns a mock Checkout URL for the catalog difference. The
   *   form completes it through `MockStripeService`, which applies the target
   *   through the same resolve/owner/assignment path a purchase uses.
   * - A decrease applies at once, because the simulated provider keeps no
   *   renewal boundary. Stripe keeps the current plan until `current_period_end`.
   */
  async changePlan(input: ChangePlanInput): Promise<ServiceResult<ChangePlanResult>> {
    if (input.direction === 'downgrade') {
      // No renewal boundary to schedule against, so the completion command runs
      // here with a zero delta: the plan moves now and no payment row is written.
      const applied = await this.purchases.handleWebhook(
        {
          type: 'checkout.session.completed',
          session_id: crypto.randomUUID(),
          plan_id: input.targetPlanKey,
          from_plan_id: input.currentPlanKey,
          kind: 'plan_change',
          amount: 0,
          ...(input.owner.type === 'org' ? { org_id: input.owner.orgId } : {}),
        },
        input.owner.accountType,
        input.owner.userId,
      );
      if (!applied.success) return applied;

      return success({ status: 'applied' });
    }

    const sessionId = crypto.randomUUID();
    const delta = Math.max(0, input.targetAmount - input.currentAmount);
    const orgParam = input.owner.type === 'org' ? `&org_id=${input.owner.orgId}` : '';
    const url = `${this.siteUrl()}/checkout?kind=plan_change&session_id=${sessionId}&plan_id=${
      input.targetPlanKey
    }&from=${input.currentPlanKey}&amount=${delta}${orgParam}`;

    return success({ status: 'payment_required', checkoutUrl: url, sessionId });
  }

  /**
   * The simulation prices a seat increase from the catalog itself: the delta
   * times the plan's monthly price (there is no provider proration to ask). A
   * decrease costs nothing and takes effect now, because the simulated provider
   * keeps no renewal boundary; Stripe keeps the higher count to the period end.
   */
  previewQuantity(input: PreviewQuantityInput): Promise<ServiceResult<ChangePlanPreview>> {
    const delta = input.targetQuantity - input.currentQuantity;
    const now = new Date().toISOString();

    return Promise.resolve(
      success({
        direction: delta < 0 ? 'downgrade' : 'upgrade',
        currentPlanKey: input.planKey,
        targetPlanKey: input.planKey,
        amountDue: delta > 0 ? delta * input.unitAmount : 0,
        currency: input.currency,
        // The simulation applies a decrease immediately, so the dialog says
        // "applied now" rather than naming a renewal that does not exist.
        effectiveAt: now,
        targetQuantity: input.targetQuantity,
        resumesAtPeriodEnd: false,
        replacesPendingPlanKey: null,
        blockedBySchedule: false,
      }),
    );
  }

  /**
   * The simulation has no subscription to update.
   *
   * - An increase returns a mock Checkout URL. The form completes the purchase
   *   through `MockStripeService`, which applies the target to the pool and the
   *   mirror (the same database path, with no provider call).
   * - A decrease applies immediately and the caller writes the new total, so
   *   the flow is walkable without a provider schedule. This is the simulation;
   *   Stripe schedules the reduction at the period end.
   */
  changeQuantity(input: ChangeQuantityInput): Promise<ServiceResult<ChangeQuantityResult>> {
    if (input.targetQuantity < input.currentQuantity) {
      return Promise.resolve(success({ status: 'applied' }));
    }

    const sessionId = crypto.randomUUID();
    const delta = input.targetQuantity - input.currentQuantity;
    const orgParam = input.owner.type === 'org' ? `&org_id=${input.owner.orgId}` : '';
    const url = `${this.siteUrl()}/checkout?kind=pool_quantity&session_id=${sessionId}&plan_id=${
      input.planKey
    }&pool_id=${input.poolId}&total=${input.targetQuantity}&from=${input.currentQuantity}&amount=${
      delta * input.unitAmount
    }${orgParam}`;

    return Promise.resolve(success({ status: 'payment_required', checkoutUrl: url, sessionId }));
  }

  /**
   * The simulation prices a plan change from the catalog: the monthly target
   * minus the monthly current plan, floored at zero. There is no proration to
   * ask a provider, and the direction is the one the shared rules resolved.
   */
  previewChange(input: PreviewChangeInput): Promise<ServiceResult<ChangePlanPreview>> {
    return Promise.resolve(
      success({
        direction: input.direction,
        currentPlanKey: input.currentPlanKey,
        targetPlanKey: input.targetPlanKey,
        amountDue: Math.max(0, input.targetAmount - input.currentAmount),
        currency: input.currency,
        // The simulation applies a decrease immediately, so the dialog says
        // "applies now" rather than naming a renewal that does not exist. The
        // dialog labels the simulation from this flag, not from the date.
        effectiveAt: new Date().toISOString(),
        simulated: true,
        resumesAtPeriodEnd: false,
        replacesPendingPlanKey: null,
        blockedBySchedule: false,
      }),
    );
  }

  /**
   * The simulation prices a tier move from the catalog: the target's monthly
   * price minus the source's, times the pool's seats, floored at zero. A
   * decrease applies at once, because the simulated provider keeps no renewal
   * boundary; Stripe keeps the current tier until the period end.
   */
  previewPoolTier(input: PreviewPoolTierInput): Promise<ServiceResult<ChangePlanPreview>> {
    const delta = Math.max(0, input.unitAmount - input.currentUnitAmount) * input.quantity;
    return Promise.resolve(
      success({
        direction: input.direction,
        currentPlanKey: input.fromPlanKey,
        targetPlanKey: input.targetPlanKey,
        amountDue: input.direction === 'upgrade' ? delta : 0,
        currency: input.currency,
        effectiveAt: new Date().toISOString(),
        targetQuantity: input.quantity,
        simulated: true,
        resumesAtPeriodEnd: false,
        replacesPendingPlanKey: null,
        blockedBySchedule: false,
      }),
    );
  }

  /**
   * The simulation has no subscription to update. An increase returns a mock
   * Checkout URL for the catalog difference, and the form completes it through
   * `MockStripeService`; a decrease applies at once and the caller rekeys the
   * pool.
   */
  changePoolTier(input: ChangePoolTierInput): Promise<ServiceResult<ChangePlanResult>> {
    if (input.direction === 'downgrade') {
      return Promise.resolve(success({ status: 'applied' }));
    }

    const sessionId = crypto.randomUUID();
    const delta = Math.max(0, input.unitAmount - input.currentUnitAmount) * input.quantity;
    const orgParam = input.owner.type === 'org' ? `&org_id=${input.owner.orgId}` : '';
    const url = `${this.siteUrl()}/checkout?kind=pool_tier&session_id=${sessionId}&plan_id=${
      input.targetPlanKey
    }&from=${input.fromPlanKey}&pool_id=${input.poolId}&quantity=${
      input.quantity
    }&amount=${delta}${orgParam}`;

    return Promise.resolve(success({ status: 'payment_required', checkoutUrl: url, sessionId }));
  }

  cancelAtPeriodEnd(
    _input: CancelAtPeriodEndInput,
  ): Promise<ServiceResult<{ cancelAtPeriodEnd: boolean; releasedSchedule: boolean }>> {
    return Promise.resolve(failure('NOT_FOUND'));
  }

  releaseScheduledPlan(
    _input: ReleaseScheduledPlanInput,
  ): Promise<ServiceResult<ReleaseScheduledPlanResult>> {
    // The simulation has no provider schedule to release.
    return Promise.resolve(failure('NOT_FOUND'));
  }

  releaseQuantitySchedule(
    _input: ReleaseQuantityScheduleInput,
  ): Promise<ServiceResult<ReleaseQuantityScheduleResult>> {
    // A decrease applies immediately here, so no reduction is ever pending.
    return Promise.resolve(success({ released: false }));
  }

  reconcileCheckout(
    _input: ReconcileCheckoutInput,
  ): Promise<ServiceResult<ReconcileCheckoutResult>> {
    // The simulation never creates a Stripe Checkout Session.
    return Promise.resolve(failure('NOT_FOUND'));
  }

  async handleWebhook(envelope: PaymentWebhookEnvelope): Promise<ServiceResult<WebhookOutcome>> {
    if (envelope.kind !== 'mock') {
      // The route only builds a mock envelope behind `withAuth`; a Stripe
      // envelope on the mock driver is a wiring bug, not a webhook.
      return failure('BAD_REQUEST');
    }

    const result = await this.purchases.handleWebhook(
      envelope.event,
      envelope.ctx.accountType,
      envelope.ctx.userId,
    );

    if (!result.success) return result;

    return success({ received: true });
  }
}

export const mockPaymentGateway = new MockPaymentGateway();
