import { AccountType, type RequestContext } from '@studiq/authz';
import {
  MockPaymentGateway,
  type MockStripePort,
} from '@studiq/server/lib/payment/mock-payment.gateway';
import { success } from '@studiq/server/lib/service-result';
import { beforeEach, describe, expect, it, vi } from 'vitest';

function createPort(): MockStripePort {
  return {
    handleWebhook: vi.fn(),
  };
}

const ctx: RequestContext = {
  traceId: 'test',
  userId: 'u-1',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '',
  method: 'POST',
  groupIds: [],
  permissionScopes: {},
};

describe('MockPaymentGateway', () => {
  let port: MockStripePort;
  let gateway: MockPaymentGateway;

  beforeEach(() => {
    vi.clearAllMocks();
    port = createPort();
    gateway = new MockPaymentGateway(port);
  });

  it('reports the mock driver', () => {
    expect(gateway.driver).toBe('mock');
    expect(gateway.livemode).toBe(false);
  });

  it('builds a local checkout URL for a personal plan', async () => {
    const result = await gateway.createCheckoutSession({
      owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      planKey: 'plus',
      planName: 'StudiQ Plus',
      amount: 999,
      currency: 'PLN',
      billingCycle: 'monthly',
      idempotencyKey: 'checkout-key',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const url = new URL(result.data.url);
    expect(url.pathname).toBe('/checkout');
    expect(url.searchParams.get('plan_id')).toBe('plus');
    expect(url.searchParams.get('session_id')).toBe(result.data.sessionId);
    expect(url.searchParams.get('org_id')).toBeNull();
    // The provider-only adapter performs no domain validation or DB write.
    expect(port.handleWebhook).not.toHaveBeenCalled();
  });

  it('carries the paid seat count to the mock pool form (#1511)', async () => {
    const result = await gateway.createCheckoutSession({
      owner: {
        type: 'org',
        orgId: 'org-1',
        userId: 'u-9',
        accountType: AccountType.MANAGER,
      },
      planKey: 'ai_lite',
      planName: 'StudiQ AI Lite',
      amount: 1999,
      currency: 'PLN',
      billingCycle: 'monthly',
      quantity: 3,
      purpose: 'seat_pool',
      idempotencyKey: 'checkout-key',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const url = new URL(result.data.url);
    expect(url.pathname).toBe('/checkout');
    expect(url.searchParams.get('kind')).toBe('pool');
    expect(url.searchParams.get('plan_id')).toBe('ai_lite');
    expect(url.searchParams.get('quantity')).toBe('3');
    expect(url.searchParams.get('org_id')).toBe('org-1');
    expect(url.searchParams.get('session_id')).toBe(result.data.sessionId);
  });

  it('carries the organization id for an org plan', async () => {
    const result = await gateway.createCheckoutSession({
      owner: {
        type: 'org',
        orgId: 'org-1',
        userId: 'u-1',
        accountType: AccountType.MANAGER,
      },
      planKey: 'hub',
      planName: 'StudiQ Hub',
      amount: 29900,
      currency: 'PLN',
      billingCycle: 'monthly',
      idempotencyKey: 'checkout-key',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const url = new URL(result.data.url);
    expect(url.searchParams.get('plan_id')).toBe('hub');
    expect(url.searchParams.get('org_id')).toBe('org-1');
  });

  it('returns the account-type-aware local page as the mock portal', async () => {
    const result = await gateway.createPortalSession({
      owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
      returnUrl: 'http://localhost:3000/app/billing',
      locale: 'pl',
    });

    expect(result).toEqual(success({ url: 'http://localhost:3000/app/billing' }));
  });

  it('maps a mock webhook envelope onto the authenticated service call', async () => {
    const event = {
      type: 'checkout.session.completed',
      session_id: 's-1',
      plan_id: 'plus',
    };
    vi.mocked(port.handleWebhook).mockResolvedValueOnce(success(undefined));

    const result = await gateway.handleWebhook({ kind: 'mock', ctx, event });

    expect(result).toEqual(success({ received: true }));
    expect(port.handleWebhook).toHaveBeenCalledWith(event, AccountType.STUDENT, 'u-1');
  });

  it('refuses a Stripe envelope without touching the mock service', async () => {
    const result = await gateway.handleWebhook({
      kind: 'stripe',
      rawBody: '{}',
      signature: 't=1,v1=abc',
    });

    expect(result).toEqual({ success: false, error: 'BAD_REQUEST' });
    expect(port.handleWebhook).not.toHaveBeenCalled();
  });

  it('prices a seat increase from the catalog and a decrease as zero (#1511 PR4)', async () => {
    const base = {
      owner: {
        type: 'org' as const,
        orgId: 'org-1',
        userId: 'u-9',
        accountType: AccountType.MANAGER,
      },
      customerId: '',
      subscriptionId: '',
      poolId: 'pool-1',
      planKey: 'ai_lite',
      planName: 'StudiQ AI Lite',
      currentPriceId: '',
      currentQuantity: 5,
      unitAmount: 1999,
      currency: 'PLN',
      currentPeriodEnd: '2027-02-14T08:00:00.000Z',
    };

    const decrease = await gateway.previewQuantity({ ...base, targetQuantity: 3 });
    expect(decrease).toMatchObject({
      success: true,
      data: { direction: 'downgrade', amountDue: 0, targetQuantity: 3 },
    });
    if (decrease.success) {
      // The simulation has no renewal boundary: a decrease applies now, so the
      // dialog says "applied now" instead of naming a date that never comes.
      expect(Date.parse(decrease.data.effectiveAt)).toBeLessThanOrEqual(Date.now());
      expect(decrease.data.effectiveAt).not.toBe(base.currentPeriodEnd);
    }

    const increase = await gateway.previewQuantity({ ...base, targetQuantity: 6 });
    expect(increase).toMatchObject({
      success: true,
      data: { direction: 'upgrade', amountDue: 1999, targetQuantity: 6 },
    });
  });

  it('sends an increase to the mock form and applies a decrease immediately', async () => {
    const base = {
      owner: {
        type: 'org' as const,
        orgId: 'org-1',
        userId: 'u-9',
        accountType: AccountType.MANAGER,
      },
      customerId: '',
      subscriptionId: '',
      poolId: 'pool-1',
      planKey: 'ai_lite',
      planName: 'StudiQ AI Lite',
      currentPriceId: '',
      currentQuantity: 5,
      unitAmount: 1999,
      currency: 'PLN',
      currentPeriodEnd: null,
      idempotencyKey: 'quantity-key',
    };

    const increase = await gateway.changeQuantity({ ...base, targetQuantity: 6 });
    expect(increase).toMatchObject({
      success: true,
      data: { status: 'payment_required' },
    });
    if (!increase.success) return;
    expect(increase.data.checkoutUrl).toContain('/checkout?kind=pool_quantity');
    expect(increase.data.checkoutUrl).toContain('pool_id=pool-1');
    expect(increase.data.checkoutUrl).toContain('total=6');
    expect(increase.data.checkoutUrl).toContain('amount=1999');

    const decrease = await gateway.changeQuantity({ ...base, targetQuantity: 3 });
    expect(decrease).toEqual(success({ status: 'applied' }));
    // The simulation has no provider to call.
    expect(port.handleWebhook).not.toHaveBeenCalled();
  });

  it('reports NOT_FOUND for reconcile (the mock has no Checkout Session)', async () => {
    await expect(
      gateway.reconcileCheckout({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        sessionId: 'cs_1',
      }),
    ).resolves.toEqual({ success: false, error: 'NOT_FOUND' });
  });

  it('reports NOT_FOUND for change plan and cancel (the mock has no subscription)', async () => {
    await expect(
      gateway.changePlan({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
        currentPlanKey: 'plus',
        targetPlanKey: 'pro',
        targetPriceId: 'price_pro',
        direction: 'upgrade',
        resume: false,
        pendingPlanKey: null,
        idempotencyKey: 'change-key',
      }),
    ).resolves.toEqual({ success: false, error: 'NOT_FOUND' });

    await expect(
      gateway.previewChange({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
        currentPlanKey: 'spark',
        targetPlanKey: 'ace',
        targetPriceId: 'price_ace',
        direction: 'upgrade',
        resume: false,
        pendingPlanKey: null,
      }),
    ).resolves.toEqual({ success: false, error: 'NOT_FOUND' });

    await expect(
      gateway.cancelAtPeriodEnd({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
        cancel: true,
      }),
    ).resolves.toEqual({ success: false, error: 'NOT_FOUND' });

    await expect(
      gateway.releaseScheduledPlan({
        owner: { type: 'user', userId: 'u-1', accountType: AccountType.STUDENT },
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
        currentPlanKey: 'plus',
      }),
    ).resolves.toEqual({ success: false, error: 'NOT_FOUND' });
  });
});
