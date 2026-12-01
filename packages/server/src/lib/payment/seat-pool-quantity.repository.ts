import { failure, success, type ServiceResult } from '@studiq/server/lib/service-result';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The provider side of one paid seat pool (#1511 §4.1).
 *
 * `billing_subscriptions` is visible only to the billing manager, and a seat
 * manager must still see a quantity mismatch, so every read here runs on the
 * service client scoped to the organization. `quantity` is what the provider
 * bills; `org_seat_pools.total` is the product truth the webhook keeps in step.
 */
export interface PoolSubscription {
  subscriptionId: string;
  quantity: number;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Read before a provider call; the apply only lands on this generation. */
  snapshotGeneration: number;
  priceId: string;
  planKey: string;
  /**
   * A reduction scheduled for `pendingQuantityAt` (display only; the provider
   * schedule owns the boundary). Null when no reduction is pending.
   */
  pendingQuantity: number | null;
  pendingQuantityAt: string | null;
  /**
   * A tier move scheduled for the period boundary (display only; the provider
   * schedule owns the boundary). Null when no tier move is pending.
   */
  pendingPlanKey: string | null;
}

export interface ApplyPoolQuantityInput {
  poolId: string;
  subscriptionId: string;
  expectedGeneration: number;
  quantity: number;
}

export interface ApplyPoolTierInput {
  poolId: string;
  subscriptionId: string;
  expectedGeneration: number;
  targetPlanKey: string;
  targetPriceId: string;
  /** The live provider quantity; a tier move never changes it. */
  total: number;
}

/**
 * What `apply_seat_pool_quantity` did. `stale` lost the generation fence (a
 * webhook wrote a newer provider snapshot while the change was in flight) and
 * `below_assigned` hit `org_seat_pools_total_not_below_assigned`; both leave
 * every row untouched, because the function is one statement.
 */
export type ApplyQuantityOutcome = 'applied' | 'stale' | 'below_assigned';

/** What `set_seat_pool_pending_quantity` did. */
export type SetPendingQuantityOutcome = 'applied' | 'below_assigned' | 'missing';

/**
 * What `apply_seat_pool_tier` did. `taken` means another pool of the
 * organization already holds the target key, so the rekey was refused and
 * nothing was written; `stale` lost the generation fence; `missing` means the
 * pool row is gone. All three leave both rows untouched.
 */
export type ApplyTierOutcome = 'applied' | 'stale' | 'taken' | 'missing';

const TOTAL_FLOOR_CONSTRAINT = 'org_seat_pools_total_not_below_assigned';

/**
 * The table's `total >= assigned` check. PostgREST reports a check violation as
 * `23514` without naming the constraint in a field of its own; the name is in
 * the message, which is the only way to tell this one from the next CHECK added
 * to the table.
 */
export function isTotalFloorViolation(error: { code: string; message: string }): boolean {
  return error.code === '23514' && error.message.includes(TOTAL_FLOOR_CONSTRAINT);
}

export interface SeatPoolQuantityRepository {
  /** The live mirror row for one pool, or `null` when the provider bills nothing. */
  findPoolSubscription(
    organizationId: string,
    poolId: string,
    livemode: boolean,
  ): Promise<ServiceResult<PoolSubscription | null>>;
  /** The live mirror rows for a whole read, keyed by pool id. */
  findPoolSubscriptions(
    organizationId: string,
    poolIds: readonly string[],
    livemode: boolean,
  ): Promise<ServiceResult<Map<string, PoolSubscription>>>;
  /**
   * The pool total and the mirror's quantity in one statement, fenced on the
   * generation read before the provider call. `stale` means a newer snapshot
   * owns the row and nothing was written.
   */
  applyQuantity(input: ApplyPoolQuantityInput): Promise<ServiceResult<ApplyQuantityOutcome>>;
  /**
   * The display marker of a scheduled reduction. `null` clears it (an increase
   * releases the schedule before the checkout).
   */
  setPendingQuantity(
    subscriptionId: string,
    quantity: number | null,
    at: string | null,
  ): Promise<ServiceResult<void>>;
  /**
   * The display marker of a reduction that was just scheduled, written under the
   * pool row lock. `below_assigned` means an assignment committed between the
   * provider schedule and this write, so the schedule must be released instead
   * of recorded; `missing` means the pool or its mirror row is gone.
   */
  setScheduledPendingQuantity(input: {
    poolId: string;
    subscriptionId: string;
    quantity: number;
    at: string;
  }): Promise<ServiceResult<SetPendingQuantityOutcome>>;
  /**
   * Clear the marker only when the provider's quantity reached it, so a newer
   * scheduled target is never discarded.
   */
  clearPendingQuantityIfApplied(
    subscriptionId: string,
    quantity: number,
  ): Promise<ServiceResult<void>>;
  /**
   * Write the paid count when no provider bills the pool (mock/development).
   * The table's `total >= assigned` check answers `below_assigned`.
   */
  setTotal(
    poolId: string,
    quantity: number,
  ): Promise<ServiceResult<'applied' | 'below_assigned' | 'missing'>>;
  /**
   * Rekey the pool and the mirror in one fenced statement (#1511 PR5). `taken`
   * means another pool of the organization already holds the target key and
   * nothing was written.
   */
  applySeatPoolTier(input: ApplyPoolTierInput): Promise<ServiceResult<ApplyTierOutcome>>;
  /**
   * Rekey a pool no provider bills (mock/development). `taken` means another
   * pool already holds the target key.
   */
  setPoolPlanKey(
    poolId: string,
    planKey: string,
  ): Promise<ServiceResult<'applied' | 'taken' | 'missing'>>;
  /** The display marker of a scheduled tier move. `null` clears it. */
  setPendingPlanKey(subscriptionId: string, planKey: string | null): Promise<ServiceResult<void>>;
  /**
   * Clear the tier-move marker only when the provider reached it, so a newer
   * scheduled target is never discarded.
   */
  clearPendingPlanKeyIfApplied(
    subscriptionId: string,
    planKey: string,
  ): Promise<ServiceResult<void>>;
}

/** The statuses a pool subscription must hold to bill seats (#1511 §4.1). */
const ENTITLING_STATUSES = ['active', 'trialing', 'past_due'] as const;

const POOL_SUBSCRIPTION_COLUMNS =
  'stripe_subscription_id, quantity, current_period_end, cancel_at_period_end, snapshot_generation, price_id, plan_key, licence_pool_id, pending_quantity, pending_quantity_at, pending_plan_key';

type PoolSubscriptionRow = {
  stripe_subscription_id: string;
  quantity: number;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  snapshot_generation: number;
  price_id: string;
  plan_key: string;
  licence_pool_id: string | null;
  pending_quantity: number | null;
  pending_quantity_at: string | null;
  pending_plan_key: string | null;
};

function mapPoolSubscription(row: PoolSubscriptionRow): PoolSubscription {
  return {
    subscriptionId: row.stripe_subscription_id,
    quantity: row.quantity,
    currentPeriodEnd: row.current_period_end,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    snapshotGeneration: row.snapshot_generation,
    priceId: row.price_id,
    planKey: row.plan_key,
    pendingQuantity: row.pending_quantity,
    pendingQuantityAt: row.pending_quantity_at,
    pendingPlanKey: row.pending_plan_key,
  };
}

export class SupabaseSeatPoolQuantityRepository implements SeatPoolQuantityRepository {
  constructor(
    private readonly createAdminClient: () => SupabaseClient<Database> = createServiceClient,
  ) {}

  async findPoolSubscription(
    organizationId: string,
    poolId: string,
    livemode: boolean,
  ): Promise<ServiceResult<PoolSubscription | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('billing_subscriptions')
      .select(POOL_SUBSCRIPTION_COLUMNS)
      .eq('organization_id', organizationId)
      .eq('licence_pool_id', poolId)
      .eq('livemode', livemode)
      .in('status', ENTITLING_STATUSES)
      .order('snapshot_generation', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return success(null);
    return success(mapPoolSubscription(data));
  }

  async findPoolSubscriptions(
    organizationId: string,
    poolIds: readonly string[],
    livemode: boolean,
  ): Promise<ServiceResult<Map<string, PoolSubscription>>> {
    if (poolIds.length === 0) return success(new Map());

    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('billing_subscriptions')
      .select(POOL_SUBSCRIPTION_COLUMNS)
      .eq('organization_id', organizationId)
      .in('licence_pool_id', poolIds)
      .eq('livemode', livemode)
      .in('status', ENTITLING_STATUSES)
      .order('snapshot_generation', { ascending: false });

    if (error) return toDbFailure(error);

    const byPool = new Map<string, PoolSubscription>();
    for (const row of data) {
      // Highest generation wins: the unique index allows one live row per pool
      // and livemode, and the order above makes a leftover row deterministic.
      if (!row.licence_pool_id || byPool.has(row.licence_pool_id)) continue;
      byPool.set(row.licence_pool_id, mapPoolSubscription(row));
    }
    return success(byPool);
  }

  async applyQuantity(input: ApplyPoolQuantityInput): Promise<ServiceResult<ApplyQuantityOutcome>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase.rpc('apply_seat_pool_quantity', {
      p_pool_id: input.poolId,
      p_subscription_id: input.subscriptionId,
      p_expected_generation: input.expectedGeneration,
      p_quantity: input.quantity,
    });

    // The statement rolls back whole on the check, so the mirror keeps the
    // generation the caller read and a retry sees the same conflict.
    if (error) return isTotalFloorViolation(error) ? success('below_assigned') : toDbFailure(error);
    if (typeof data !== 'boolean') return failure('INTERNAL_SERVER');
    return success(data ? 'applied' : 'stale');
  }

  async setPendingQuantity(
    subscriptionId: string,
    quantity: number | null,
    at: string | null,
  ): Promise<ServiceResult<void>> {
    const supabase = this.createAdminClient();
    const { error } = await supabase
      .from('billing_subscriptions')
      .update({ pending_quantity: quantity, pending_quantity_at: at })
      .eq('stripe_subscription_id', subscriptionId);

    if (error) return toDbFailure(error);
    return success(undefined);
  }

  async setScheduledPendingQuantity(input: {
    poolId: string;
    subscriptionId: string;
    quantity: number;
    at: string;
  }): Promise<ServiceResult<SetPendingQuantityOutcome>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase.rpc('set_seat_pool_pending_quantity', {
      p_pool_id: input.poolId,
      p_subscription_id: input.subscriptionId,
      p_quantity: input.quantity,
      p_at: input.at,
    });

    if (error) return toDbFailure(error);
    if (data === 'applied' || data === 'below_assigned' || data === 'missing') {
      return success(data);
    }
    return failure('INTERNAL_SERVER');
  }

  async clearPendingQuantityIfApplied(
    subscriptionId: string,
    quantity: number,
  ): Promise<ServiceResult<void>> {
    const supabase = this.createAdminClient();
    const { error } = await supabase
      .from('billing_subscriptions')
      .update({ pending_quantity: null, pending_quantity_at: null })
      .eq('stripe_subscription_id', subscriptionId)
      .eq('pending_quantity', quantity);

    if (error) return toDbFailure(error);
    return success(undefined);
  }

  async setTotal(
    poolId: string,
    quantity: number,
  ): Promise<ServiceResult<'applied' | 'below_assigned' | 'missing'>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('org_seat_pools')
      .update({ total: quantity })
      .eq('id', poolId)
      .select('id')
      .maybeSingle();

    if (error) {
      return isTotalFloorViolation(error) ? success('below_assigned') : toDbFailure(error);
    }
    // The service client bypasses RLS, so zero rows means the pool is gone: a
    // deleted row must not be reported as an applied change.
    return success(data ? 'applied' : 'missing');
  }

  async applySeatPoolTier(input: ApplyPoolTierInput): Promise<ServiceResult<ApplyTierOutcome>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase.rpc('apply_seat_pool_tier', {
      p_pool_id: input.poolId,
      p_subscription_id: input.subscriptionId,
      p_expected_generation: input.expectedGeneration,
      p_target_plan_key: input.targetPlanKey,
      p_target_price_id: input.targetPriceId,
      p_total: input.total,
    });

    // The statement rolls back whole on the check or the unique key, so both
    // rows keep the values the caller read.
    if (error) return toDbFailure(error);
    if (data === 'applied' || data === 'stale' || data === 'taken' || data === 'missing') {
      return success(data);
    }
    return failure('INTERNAL_SERVER');
  }

  async setPoolPlanKey(
    poolId: string,
    planKey: string,
  ): Promise<ServiceResult<'applied' | 'taken' | 'missing'>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('org_seat_pools')
      .update({ plan_key: planKey })
      .eq('id', poolId)
      .select('id')
      .maybeSingle();

    // A concurrent row for the target tier is the same guarded race the RPC
    // answers with `taken`, not a retryable database fault.
    if (error?.code === '23505') return success('taken');
    if (error) return toDbFailure(error);
    return success(data ? 'applied' : 'missing');
  }

  async setPendingPlanKey(
    subscriptionId: string,
    planKey: string | null,
  ): Promise<ServiceResult<void>> {
    const supabase = this.createAdminClient();
    const { error } = await supabase
      .from('billing_subscriptions')
      .update({ pending_plan_key: planKey })
      .eq('stripe_subscription_id', subscriptionId);

    if (error) return toDbFailure(error);
    return success(undefined);
  }

  async clearPendingPlanKeyIfApplied(
    subscriptionId: string,
    planKey: string,
  ): Promise<ServiceResult<void>> {
    const supabase = this.createAdminClient();
    const { error } = await supabase
      .from('billing_subscriptions')
      .update({ pending_plan_key: null })
      .eq('stripe_subscription_id', subscriptionId)
      .eq('pending_plan_key', planKey);

    if (error) return toDbFailure(error);
    return success(undefined);
  }
}

export const seatPoolQuantityRepository = new SupabaseSeatPoolQuantityRepository();
