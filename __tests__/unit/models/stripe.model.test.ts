import { MockWebhookEventSchema } from '@studiq/server/models/stripe.model';
import { describe, expect, it } from 'vitest';

const session = {
  type: 'checkout.session.completed',
  session_id: 'cs_1',
  plan_id: 'ai_pro',
  user_id: 'u-1',
  org_id: '00000000-0000-4000-8000-000000000001',
};

describe('MockWebhookEventSchema (#1511 PR4)', () => {
  it('accepts the seat-increase completion the mock Checkout form posts', () => {
    const result = MockWebhookEventSchema.safeParse({
      ...session,
      kind: 'pool_quantity',
      pool_id: '00000000-0000-4000-8000-000000000002',
      target_quantity: 2,
    });

    // Without this the form's payment is a 400 and the paid count never moves.
    expect(result.success).toBe(true);
  });

  it('requires the pool and the target of an increase', () => {
    const result = MockWebhookEventSchema.safeParse({ ...session, kind: 'pool_quantity' });

    expect(result.success).toBe(false);
  });

  it('still requires the paid seats of a pool purchase', () => {
    const result = MockWebhookEventSchema.safeParse({ ...session, kind: 'pool' });

    expect(result.success).toBe(false);
  });

  it('accepts a plan completion with neither seat field', () => {
    expect(MockWebhookEventSchema.safeParse(session).success).toBe(true);
  });
});

describe('MockWebhookEventSchema plan change (#1610)', () => {
  const change = {
    ...session,
    kind: 'plan_change',
    from_plan_id: 'team',
    amount: 20000,
  };

  it('accepts the plan-change completion the mock Checkout form posts', () => {
    const result = MockWebhookEventSchema.safeParse(change);

    // Without this the form's payment is a 400 and the difference never applies.
    expect(result.data).toMatchObject({
      kind: 'plan_change',
      from_plan_id: 'team',
      amount: 20000,
    });
  });

  it('requires the plan the change moved from', () => {
    const { from_plan_id: _fromPlanId, ...withoutFrom } = change;

    expect(MockWebhookEventSchema.safeParse(withoutFrom).success).toBe(false);
  });

  it('requires the paid difference', () => {
    const { amount: _amount, ...withoutAmount } = change;

    expect(MockWebhookEventSchema.safeParse(withoutAmount).success).toBe(false);
  });

  it.each([
    ['negative', -1],
    ['fractional', 19.99],
  ])('rejects a %s difference', (_label, amount) => {
    expect(MockWebhookEventSchema.safeParse({ ...change, amount }).success).toBe(false);
  });
});
