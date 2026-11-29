import { failure, success, type ServiceResult } from '@studiq/server/lib/service-result';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The simulated provider's pool write (#1511 §4.1 step 5).
 *
 * A mock purchase has no Stripe Customer or Subscription, so the mirror needs
 * synthetic provider ids. The customer id is deterministic from the org, and the
 * subscription id is the checkout session: a replayed completion updates the
 * same rows, while a fresh purchase is a new provider subscription and leaves a
 * cancelled row as history. `billing_customers` and `billing_subscriptions` are
 * service-role tables; the mock runs here, never through a user session.
 *
 * `total` is the product truth (paid seats) and is written with the same value
 * as the mirror's `quantity`. `assigned` is never touched.
 */
export interface SeatPoolPurchaseInput {
  organizationId: string;
  purchaserUserId: string;
  planKey: string;
  quantity: number;
  /** The mock Checkout Session id, reused by a retry. */
  sessionId: string;
  livemode: boolean;
}

export interface SeatPoolPurchaseWriter {
  recordPoolPurchase(input: SeatPoolPurchaseInput): Promise<ServiceResult<{ poolId: string }>>;
}

function inOneMonth(now: Date): Date {
  const end = new Date(now);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return end;
}

export class SupabaseSeatPoolPurchaseWriter implements SeatPoolPurchaseWriter {
  constructor(
    private readonly createAdminClient: () => SupabaseClient<Database> = createServiceClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async recordPoolPurchase(
    input: SeatPoolPurchaseInput,
  ): Promise<ServiceResult<{ poolId: string }>> {
    const supabase = this.createAdminClient();

    const customer = await this.findOrCreateCustomer(supabase, input);
    if (!customer.success) return customer;

    const pool = await supabase
      .from('org_seat_pools')
      .upsert(
        {
          organization_id: input.organizationId,
          plan_key: input.planKey,
          total: input.quantity,
        },
        { onConflict: 'organization_id,plan_key' },
      )
      .select('id')
      .maybeSingle();
    if (pool.error) return toDbFailure(pool.error);
    if (!pool.data) return failure('INTERNAL_SERVER');

    const now = this.now();
    const mirror = await supabase
      .from('billing_subscriptions')
      .upsert(
        {
          stripe_subscription_id: `mock_pool_${input.sessionId}`,
          billing_customer_id: customer.data.id,
          user_id: null,
          organization_id: input.organizationId,
          purchaser_user_id: input.purchaserUserId,
          checkout_session_id: input.sessionId,
          plan_key: input.planKey,
          price_id: `mock_price_${input.planKey}`,
          billing_cycle: 'monthly',
          status: 'active',
          current_period_start: now.toISOString(),
          current_period_end: inOneMonth(now).toISOString(),
          cancel_at_period_end: false,
          cancel_at: null,
          canceled_at: null,
          pending_plan_key: null,
          licence_pool_id: pool.data.id,
          quantity: input.quantity,
          last_event_created: 0,
          snapshot_generation: 1,
          livemode: input.livemode,
        },
        { onConflict: 'stripe_subscription_id' },
      )
      .select('id')
      .maybeSingle();
    if (mirror.error) return toDbFailure(mirror.error);
    if (!mirror.data) return failure('INTERNAL_SERVER');

    return success({ poolId: pool.data.id });
  }

  private async findOrCreateCustomer(
    supabase: SupabaseClient<Database>,
    input: SeatPoolPurchaseInput,
  ): Promise<ServiceResult<{ id: string }>> {
    const existing = await supabase
      .from('billing_customers')
      .select('id')
      .eq('organization_id', input.organizationId)
      .eq('livemode', input.livemode)
      .maybeSingle();
    if (existing.error) return toDbFailure(existing.error);
    if (existing.data) return success({ id: existing.data.id });

    const inserted = await supabase
      .from('billing_customers')
      .insert({
        user_id: null,
        organization_id: input.organizationId,
        stripe_customer_id: `mock_customer_${input.organizationId}`,
        livemode: input.livemode,
      })
      .select('id')
      .maybeSingle();

    if (!inserted.error && inserted.data) return success({ id: inserted.data.id });
    if (!inserted.error) return failure('INTERNAL_SERVER');
    if (inserted.error.code !== '23505') return toDbFailure(inserted.error);

    // A concurrent completion created the mapping first; reuse it.
    const raced = await supabase
      .from('billing_customers')
      .select('id')
      .eq('organization_id', input.organizationId)
      .eq('livemode', input.livemode)
      .maybeSingle();
    if (raced.error) return toDbFailure(raced.error);
    if (!raced.data) return failure('INTERNAL_SERVER');
    return success({ id: raced.data.id });
  }
}

export const seatPoolPurchaseWriter = new SupabaseSeatPoolPurchaseWriter();
