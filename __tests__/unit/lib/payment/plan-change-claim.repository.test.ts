import { SupabaseStripeWebhookRepository } from '@studiq/server/lib/payment/stripe-webhook.repository';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import { asJson } from '#test/helpers/json';
import { firstCall } from '#test/mocks/recorded';
import { describe, expect, it, vi } from 'vitest';

/**
 * #1610: the plan-change claim is a conditional UPDATE, so the database — not a
 * JavaScript read-then-write — decides who may move the subscription. These
 * tests pin the three replaceable states and the release condition; the row
 * behaviour itself needs a live database.
 */
type ClaimPayload = {
  plan_change_claim_session_id: string | null;
  plan_change_claim_at: string | null;
};

interface QueryDouble {
  update: ReturnType<typeof vi.fn<(payload: ClaimPayload) => void>>;
  eq: ReturnType<typeof vi.fn<(column: string, value: string | null) => void>>;
  or: ReturnType<typeof vi.fn<(filter: string) => void>>;
  select: ReturnType<typeof vi.fn<(columns: string) => void>>;
  then: (resolve: (value: { data: unknown; error: unknown }) => unknown) => unknown;
}

function createQuery(result: { data: unknown; error: unknown }): QueryDouble {
  const query: QueryDouble = {
    update: vi.fn(),
    eq: vi.fn(),
    or: vi.fn(),
    select: vi.fn(),
    then: (resolve) => resolve(result),
  };
  for (const method of ['update', 'eq', 'or', 'select'] as const) {
    query[method].mockReturnValue(query);
  }
  return query;
}

function createClient(query: QueryDouble) {
  return asJson<SupabaseClient<Database>>({ from: vi.fn().mockReturnValue(query) });
}

describe('plan change claim (#1610)', () => {
  it('claims only a free, own or stale claim', async () => {
    const query = createQuery({ data: [{ stripe_subscription_id: 'sub_1' }], error: null });
    const repository = new SupabaseStripeWebhookRepository(() => createClient(query));

    const result = await repository.claimPlanChange('sub_1', 'cs_1', '2026-11-01T09:50:00.000Z');

    expect(result).toEqual({ success: true, data: true });
    const [payload] = firstCall(query.update);
    expect(payload.plan_change_claim_session_id).toBe('cs_1');
    expect(payload.plan_change_claim_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(query.eq).toHaveBeenCalledWith('stripe_subscription_id', 'sub_1');
    expect(query.or).toHaveBeenCalledWith(
      expect.stringContaining('plan_change_claim_session_id.is.null'),
    );
    expect(query.or).toHaveBeenCalledWith(
      expect.stringContaining('plan_change_claim_session_id.eq.cs_1'),
    );
    expect(query.or).toHaveBeenCalledWith(
      expect.stringContaining('plan_change_claim_at.lt.2026-11-01T09:50:00.000Z'),
    );
  });

  it('reports a lost claim when the conditional update matched no row', async () => {
    const query = createQuery({ data: [], error: null });
    const repository = new SupabaseStripeWebhookRepository(() => createClient(query));

    const result = await repository.claimPlanChange('sub_1', 'cs_1', '2026-11-01T09:50:00.000Z');

    expect(result).toEqual({ success: true, data: false });
  });

  it('releases the claim only when this session still holds it', async () => {
    const query = createQuery({ data: null, error: null });
    const repository = new SupabaseStripeWebhookRepository(() => createClient(query));

    const result = await repository.releasePlanChangeClaim('sub_1', 'cs_1');

    expect(result).toEqual({ success: true, data: undefined });
    expect(query.update).toHaveBeenCalledWith({
      plan_change_claim_session_id: null,
      plan_change_claim_at: null,
    });
    expect(query.eq).toHaveBeenCalledWith('stripe_subscription_id', 'sub_1');
    expect(query.eq).toHaveBeenCalledWith('plan_change_claim_session_id', 'cs_1');
  });

  it('marks the session applied through the locked claim function', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    const repository = new SupabaseStripeWebhookRepository(() =>
      asJson<SupabaseClient<Database>>({ rpc }),
    );

    const result = await repository.markPlanChangeApplied('sub_1', 'cs_1');

    expect(result).toEqual({ success: true, data: true });
    expect(rpc).toHaveBeenCalledWith('mark_plan_change_applied', {
      p_subscription_id: 'sub_1',
      p_session_id: 'cs_1',
    });
  });

  it('reports a lost claim when the locked function answers false', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: false, error: null });
    const repository = new SupabaseStripeWebhookRepository(() =>
      asJson<SupabaseClient<Database>>({ rpc }),
    );

    const result = await repository.markPlanChangeApplied('sub_1', 'cs_1');

    expect(result).toEqual({ success: true, data: false });
  });
});
