import { type RequestContext, SALES_CHANNEL_SEAT_POOL } from '@studiq/authz';
import { warn as logWarn } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { getPaymentGateway } from '@studiq/server/lib/payment/payment-gateway.factory';
import type {
  ChangePlanPreview,
  ChangeQuantityResult,
  ChangeQuantitySelection,
  PaymentGateway,
  PaymentOwner,
} from '@studiq/server/lib/payment/payment-gateway';
import { changeQuantityIdempotencyKey } from '@studiq/server/lib/payment/checkout-timing';
import {
  type PoolSubscription,
  type SeatPoolQuantityRepository,
  seatPoolQuantityRepository,
} from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import {
  type StripeBillingRepository,
  stripeBillingRepository,
} from '@studiq/server/lib/payment/stripe-repository';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { dbNested, dbRows } from '@studiq/server/lib/supabase/rows';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import {
  type ChangePoolQuantityInput,
  type CreateAssignmentInput,
  type CreatePoolInput,
  MAX_SEAT_POOL_TOTAL,
} from '@studiq/server/models/seat.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ZodIssue } from 'zod';
import { AI_TOKENS_LIMIT_KEY } from '@studiq/server/services/limits';
import type { Database } from '../types/database';

/** `total` below `assigned` would leave assignments that no longer fit the pool. */
function totalTooSmallDetails(): ZodIssue[] {
  return [{ code: 'custom', message: ValidationErrorCode.TOO_SMALL, path: ['total'] }];
}

/** One pool's API shape, as every pool read returns it. */
export interface SeatPoolView {
  id: string;
  planKey: string;
  total: number;
  assigned: number;
  /** What the provider bills; `total` is the product truth. */
  quantity: number;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /**
   * The paid count that matches the assignments, or `null` when there is nothing
   * to right-size. A zero target is a cancellation, not a right-size, so an
   * empty pool never proposes one; a reduction already scheduled for that count
   * is not a new proposal either.
   */
  rightSizeTarget: number | null;
  /** The provider bills fewer seats than are assigned. */
  overAssigned: boolean;
  /**
   * A reduction scheduled for `pendingQuantityAt` (display only; the provider
   * schedule owns the boundary). Null when no reduction is pending.
   */
  pendingQuantity: number | null;
  pendingQuantityAt: string | null;
}

/** The API shape of one pool row, shared by every read/write path below. */
function poolView(
  data: { id: string; plan_key: string; total: number; assigned: number },
  mirror: PoolSubscription | null | undefined,
): SeatPoolView {
  const quantity = mirror?.quantity ?? data.total;
  const pendingQuantity = mirror?.pendingQuantity ?? null;
  const rightSizeTarget = data.assigned > 0 && data.assigned < data.total ? data.assigned : null;
  return {
    id: data.id,
    planKey: data.plan_key,
    total: data.total,
    assigned: data.assigned,
    quantity,
    currentPeriodEnd: mirror?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: mirror?.cancelAtPeriodEnd ?? false,
    // A reduction already scheduled for the proposed count is not a new
    // proposal; the page states the pending date instead of offering it again.
    rightSizeTarget:
      rightSizeTarget !== null && rightSizeTarget === pendingQuantity ? null : rightSizeTarget,
    overAssigned: quantity < data.assigned,
    pendingQuantity,
    pendingQuantityAt: mirror?.pendingQuantityAt ?? null,
  };
}

export class SeatService {
  constructor(
    private clientFactory: () => Promise<SupabaseClient<Database>>,
    /**
     * Resolved lazily: constructing the Stripe gateway at import time would
     * make `next build` require production provider secrets. The gateway owns
     * the provider call; this service owns the pool write.
     */
    private readonly gateway: () => PaymentGateway = getPaymentGateway,
    /** The provider-side pool rows, read and written on the service client. */
    private readonly quantities: SeatPoolQuantityRepository = seatPoolQuantityRepository,
    /** The Stripe customer mapping a quantity change needs. */
    private readonly billing: Pick<
      StripeBillingRepository,
      'findCustomer'
    > = stripeBillingRepository,
    /**
     * The paid-count writes. `total` is money and only the API writes it, so
     * these run on the service client: client roles have `select` alone on
     * `org_seat_pools` (#1511 PR4).
     */
    private readonly serviceClient: () => SupabaseClient<Database> = createServiceClient,
  ) {}

  async listPools(ctx: RequestContext): Promise<ServiceResult<SeatPoolView[]>> {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');

    const supabase = await this.clientFactory();
    const { data, error } = await supabase
      .from('org_seat_pools')
      .select('id, plan_key, total, assigned')
      .eq('organization_id', ctx.activeOrgId)
      // A cancelled pool keeps its row as history: `total = 0` with no
      // assignments grants nothing and is not current state (#1511 PR3). The
      // page's "already purchased" lock keys on this read, so hiding the row is
      // what makes the tier buyable again.
      .or('total.neq.0,assigned.neq.0')
      .order('plan_key');

    if (error) return toDbFailure(error);

    const pools = dbRows(data);
    // The mirror is visible only to the billing manager, and a seat manager must
    // still see a quantity mismatch, so the provider quantity comes from the
    // service client scoped to this organization (#1511 §4.1).
    const mirrors = await this.quantities.findPoolSubscriptions(
      ctx.activeOrgId,
      pools.map((pool) => pool.id),
      this.gateway().livemode,
    );
    if (isFailure(mirrors)) return mirrors;

    return success(pools.map((pool) => poolView(pool, mirrors.data.get(pool.id))));
  }

  async addPool(ctx: RequestContext, input: CreatePoolInput): Promise<ServiceResult<SeatPoolView>> {
    // A direct write creates a paid pool without a provider charge. That is a
    // mock/service-role affordance only: with Stripe the manager must buy the
    // seats through checkout (#1511 §4.1 step 6).
    if (this.gateway().driver === 'stripe') {
      logWarn('billing.pool_direct_write_refused', {
        planKey: input.planKey,
        userId: ctx.userId,
      });
      return failure('SERVICE_UNAVAILABLE');
    }

    // The licence check is catalog truth in one query (D15/D33): the plan must
    // exist, be active, be `scope='personal'`, be sold on the `seat_pool`
    // channel (#1511), and every entitlement key it carries must be
    // `seatEligible` in the live `entitlement_catalog` — a plan with no
    // entitlements is not a licence. Refuse before writing anything, with the
    // same field-error shape as the old tier-map refusal.
    if (!ctx.activeOrgId) return failure('FORBIDDEN');

    const supabase = await this.clientFactory();
    // The pool read is RLS-scoped to the manager; the paid-count write runs on
    // the service client, scoped here by `organization_id`.
    const writer = this.serviceClient();

    const { data: plan, error: planError } = await supabase
      .from('subscription_plans')
      .select(
        'key, is_active, scope, sales_channels, plan_entitlements(entitlement_key, entitlement_catalog(seat_eligible))',
      )
      .eq('key', input.planKey)
      .maybeSingle();

    if (planError) return toDbFailure(planError);

    const entitlements = dbRows(plan?.plan_entitlements);
    const isLicence =
      !!plan &&
      !!plan.is_active &&
      plan.scope === 'personal' &&
      plan.sales_channels.includes(SALES_CHANNEL_SEAT_POOL) &&
      entitlements.length > 0 &&
      entitlements.every((row) => !!dbNested(row.entitlement_catalog)?.seat_eligible);
    if (!isLicence) {
      return failure('UNPROCESSABLE_ENTITY', [
        { code: 'custom', message: ValidationErrorCode.INVALID_INPUT, path: ['planKey'] },
      ]);
    }

    // Upsert: if a pool for this plan already exists, increment its total.
    const { data: existing } = await supabase
      .from('org_seat_pools')
      .select('id, total')
      .eq('organization_id', ctx.activeOrgId)
      .eq('plan_key', input.planKey)
      .maybeSingle();

    if (existing) {
      // Each value fits int4 on its own (the schema enforces that), but the sum
      // can still exceed `org_seat_pools.total`'s domain and raise 22003. Reject
      // it as 422 before writing instead of letting it surface as a 500.
      const nextTotal = existing.total + input.quantity;
      if (nextTotal > MAX_SEAT_POOL_TOTAL) {
        return failure('UNPROCESSABLE_ENTITY', [
          { code: 'custom', message: ValidationErrorCode.TOO_BIG, path: ['quantity'] },
        ]);
      }

      const { data, error } = await writer
        .from('org_seat_pools')
        .update({ total: nextTotal })
        .eq('id', existing.id)
        .eq('organization_id', ctx.activeOrgId)
        .select('id, plan_key, total, assigned')
        .maybeSingle();

      if (error) return toDbFailure(error);
      if (!data) return failure('INTERNAL_SERVER');

      return success(poolView(data, null));
    }

    const { data, error } = await writer
      .from('org_seat_pools')
      .insert({
        organization_id: ctx.activeOrgId,
        plan_key: input.planKey,
        total: input.quantity,
      })
      .select('id, plan_key, total, assigned')
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return failure('INTERNAL_SERVER');

    return success(poolView(data, null));
  }

  /**
   * Read-only amount/date preview of a paid seat-count change (#1511 PR4). An
   * increase answers the provider's prorated amount due today; a decrease
   * answers zero and the period end, because the higher count stays until the
   * renewal. Nothing is written here.
   */
  async previewPoolQuantity(
    ctx: RequestContext,
    poolId: string,
    input: ChangePoolQuantityInput,
  ): Promise<ServiceResult<ChangePlanPreview>> {
    const resolved = await this.resolveQuantityChange(ctx, poolId, input);
    if (isFailure(resolved)) return resolved;

    return this.gateway().previewQuantity(resolved.data.selection);
  }

  /**
   * Start a paid seat-count change (#1511 PR4).
   *
   * An increase creates hosted Checkout for the prorated delta and writes
   * nothing here; the payment completion path (return reconcile or webhook)
   * applies the provider quantity with `proration_behavior: 'none'` and the
   * fenced pool write. A decrease schedules the reduction for the period end
   * and only records the display marker; `total` keeps the higher count until
   * the provider reports the new quantity.
   */
  async changePoolQuantity(
    ctx: RequestContext,
    poolId: string,
    input: ChangePoolQuantityInput,
  ): Promise<ServiceResult<ChangeQuantityResult>> {
    const resolved = await this.resolveQuantityChange(ctx, poolId, input);
    if (isFailure(resolved)) return resolved;
    const { pool, mirror, selection } = resolved.data;

    const changed = await this.gateway().changeQuantity({
      ...selection,
      idempotencyKey: changeQuantityIdempotencyKey(
        selection.subscriptionId,
        selection.targetQuantity,
        selection.currentPeriodEnd,
        mirror?.snapshotGeneration ?? 0,
      ),
    });
    if (isFailure(changed)) return changed;

    if (changed.data.status === 'payment_required') {
      // The provider still owns the pending schedule: it is released only when
      // the payment completes. Abandoning this checkout must leave the
      // scheduled reduction (and its marker) exactly as it was (#1511 PR4).
      return changed;
    }

    if (changed.data.status === 'scheduled') {
      if (mirror) {
        const effectiveAt = changed.data.effectiveAt ?? selection.currentPeriodEnd;
        if (effectiveAt === null) {
          // The marker's two columns move together; a reduction with no date
          // would render as "until null". Undo the schedule it just created.
          await this.releaseQuantitySchedule(selection);
          return failure('SERVICE_UNAVAILABLE');
        }

        const marker = await this.quantities.setScheduledPendingQuantity({
          poolId: pool.id,
          subscriptionId: mirror.subscriptionId,
          quantity: selection.targetQuantity,
          at: effectiveAt,
        });
        if (isFailure(marker)) {
          // The provider schedule already exists. Without its display marker the
          // page would not name the reduction, so undo the schedule and report a
          // retryable failure instead of a half-applied state.
          logWarn('billing.pool_pending_quantity_marker_failed', {
            subscriptionId: mirror.subscriptionId,
          });
          await this.releaseQuantitySchedule(selection);
          return failure('SERVICE_UNAVAILABLE');
        }
        if (marker.data === 'below_assigned') {
          // An assignment committed between the schedule and this write, so the
          // pool now holds more seats than the provider will bill at the
          // renewal. Release the schedule it just created and refuse the change.
          logWarn('billing.pool_pending_quantity_below_assigned', {
            subscriptionId: mirror.subscriptionId,
            targetQuantity: selection.targetQuantity,
          });
          await this.releaseQuantitySchedule(selection);
          return failure('UNPROCESSABLE_ENTITY', totalTooSmallDetails());
        }
        if (marker.data === 'missing') {
          await this.releaseQuantitySchedule(selection);
          return failure('NOT_FOUND');
        }
      }
      return changed;
    }

    if (!mirror) {
      // A mock/development pool has no provider subscription; its row is the
      // paid count. Stripe mode refused this case in the resolver, so this arm
      // cannot sell seats the provider never charged for.
      const written = await this.quantities.setTotal(pool.id, selection.targetQuantity);
      if (isFailure(written)) return written;
      if (written.data === 'below_assigned') {
        return failure('UNPROCESSABLE_ENTITY', totalTooSmallDetails());
      }
      if (written.data === 'missing') return failure('NOT_FOUND');
      return changed;
    }

    const applied = await this.quantities.applyQuantity({
      poolId: pool.id,
      subscriptionId: mirror.subscriptionId,
      expectedGeneration: mirror.snapshotGeneration,
      quantity: selection.targetQuantity,
    });
    if (isFailure(applied)) return applied;

    if (applied.data === 'below_assigned') {
      // A concurrent assignment claimed a seat between the read and the write;
      // the table's check rejected the smaller total.
      return failure('UNPROCESSABLE_ENTITY', totalTooSmallDetails());
    }
    if (applied.data === 'stale') {
      // A webhook wrote a newer provider snapshot while the change was in
      // flight. That snapshot already carries the quantity the provider now
      // bills, so the pool stays consistent; report the change as unsettled.
      logWarn('billing.pool_quantity_fence_lost', {
        poolId: pool.id,
        subscriptionId: mirror.subscriptionId,
      });
      return failure('CONFLICT');
    }

    // The provider no longer schedules the reduction this marker described. An
    // `applied` change only clears a marker when it actually released the
    // schedule; leaving an untouched schedule in place must leave its marker
    // visible (#1511 PR4 review).
    if (changed.data.releasedSchedule) await this.clearPendingReduction(mirror);

    return changed;
  }

  /**
   * Detach the provider schedule a refused change just created. A failed
   * release is logged: the refusal itself is the answer the caller needs, and a
   * schedule left behind is a provider-side cleanup, not a second seat write.
   */
  private async releaseQuantitySchedule(selection: ChangeQuantitySelection): Promise<void> {
    const released = await this.gateway().releaseQuantitySchedule({
      customerId: selection.customerId,
      subscriptionId: selection.subscriptionId,
    });
    if (isFailure(released)) {
      logWarn('billing.pool_pending_quantity_release_failed', {
        subscriptionId: selection.subscriptionId,
      });
    }
  }

  /** Drop the display marker of a reduction the provider no longer schedules. */
  private async clearPendingReduction(mirror: PoolSubscription): Promise<void> {
    if (mirror.pendingQuantity === null) return;

    // Compare-and-clear on the value this call read, so a concurrent newer
    // scheduled target is never discarded.
    const cleared = await this.quantities.clearPendingQuantityIfApplied(
      mirror.subscriptionId,
      mirror.pendingQuantity,
    );
    if (isFailure(cleared)) {
      logWarn('billing.pool_pending_quantity_clear_failed', {
        subscriptionId: mirror.subscriptionId,
      });
    }
  }

  /**
   * The pool, its licence plan and its provider row, resolved the same way for
   * the preview and the confirmed change. A pool whose provider bills fewer
   * seats than are assigned is refused: the manager must unassign first, so the
   * mismatch cannot be hidden behind a quantity change.
   */
  private async resolveQuantityChange(
    ctx: RequestContext,
    poolId: string,
    input: ChangePoolQuantityInput,
  ): Promise<
    ServiceResult<{
      organizationId: string;
      pool: { id: string; planKey: string; total: number; assigned: number };
      mirror: PoolSubscription | null;
      selection: ChangeQuantitySelection;
    }>
  > {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');
    const organizationId = ctx.activeOrgId;
    const gateway = this.gateway();
    const total = input.total;

    const supabase = await this.clientFactory();
    const { data: pool, error } = await supabase
      .from('org_seat_pools')
      .select('id, plan_key, total, assigned')
      .eq('id', poolId)
      .eq('organization_id', organizationId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!pool) return failure('NOT_FOUND');

    // `assigned` is the floor: a smaller `total` orphans seats and leaves the
    // pool permanently full (#1068). The table's check is the race-safe
    // backstop; this is the field error the caller sees.
    if (total < pool.assigned) {
      return failure('UNPROCESSABLE_ENTITY', totalTooSmallDetails());
    }

    const { data: plan, error: planError } = await supabase
      .from('subscription_plans')
      .select('key, name, price_monthly, currency')
      .eq('key', pool.plan_key)
      .maybeSingle();
    if (planError) return toDbFailure(planError);
    if (plan?.price_monthly == null) return failure('SERVICE_UNAVAILABLE');

    const mirrorResult = await this.quantities.findPoolSubscription(
      organizationId,
      poolId,
      gateway.livemode,
    );
    if (isFailure(mirrorResult)) return mirrorResult;
    const mirror = mirrorResult.data;

    const quantity = mirror?.quantity ?? pool.total;
    if (quantity < pool.assigned) return failure('CONFLICT');

    // With Stripe the pool is only real when a subscription bills it; a row
    // without one would let a quantity change write a paid count nobody charges.
    if (gateway.driver === 'stripe' && !mirror) return failure('CONFLICT');

    const owner: PaymentOwner = {
      type: 'org',
      orgId: organizationId,
      userId: ctx.userId,
      accountType: ctx.accountType,
    };
    let customerId = '';
    if (mirror) {
      const customer = await this.billing.findCustomer(owner, gateway.livemode);
      if (isFailure(customer)) return customer;
      if (!customer.data) {
        if (gateway.driver === 'stripe') return failure('CONFLICT');
      } else {
        customerId = customer.data.stripeCustomerId;
      }
    }

    return success({
      organizationId,
      pool: {
        id: pool.id,
        planKey: pool.plan_key,
        total: pool.total,
        assigned: pool.assigned,
      },
      mirror,
      selection: {
        owner,
        customerId,
        subscriptionId: mirror?.subscriptionId ?? '',
        poolId: pool.id,
        planKey: pool.plan_key,
        planName: plan.name,
        currentPriceId: mirror?.priceId ?? '',
        currentQuantity: quantity,
        targetQuantity: total,
        unitAmount: plan.price_monthly,
        currency: plan.currency,
        currentPeriodEnd: mirror?.currentPeriodEnd ?? null,
        snapshotGeneration: mirror?.snapshotGeneration ?? 0,
        locale: input.locale ?? 'pl',
      },
    });
  }

  async listAssignments(ctx: RequestContext): Promise<
    ServiceResult<
      {
        id: string;
        userId: string;
        poolId: string;
        planKey: string;
        userEmail: string;
        userFullName: string | null;
        /** Nullable column (`DEFAULT now()`): an assignment can lack it. */
        assignedAt: string | null;
        /** The member's AI tokens today, from `user_daily_activity`. */
        tokensToday: number;
        /** The member's AI tokens this calendar month (UTC). */
        tokensThisMonth: number;
        /** The seat plan's own daily token quota; `null` when it defines none. */
        quota: number | null;
      }[]
    >
  > {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');

    const supabase = await this.clientFactory();
    const { data, error } = await supabase
      .from('org_seat_assignments')
      .select(
        `
        id, user_id, pool_id, assigned_at,
        pool:org_seat_pools!inner(plan_key, subscription_plans(plan_limits(limit_key, limit_value))),
        profile:profiles(email, full_name)
      `,
      )
      .eq('organization_id', ctx.activeOrgId)
      .order('assigned_at', { ascending: false });

    if (error) return toDbFailure(error);

    const rows = dbRows(data);
    // The roster is one authenticated read: `user_daily_activity` already
    // allows the same-org read, so the columns need no RPC and no policy.
    const usage = await this.aiTokenUsage(rows.map((row) => row.user_id));
    if (isFailure(usage)) return usage;

    return success(
      rows.map((a) => {
        // Left join: `profiles` is RLS-narrowed to the caller's own row and the
        // rows of users who share an organization with them. An assignment that
        // outlived the membership (historical removals) must still be listed so
        // a manager can free the seat, so `profile` may be null here.
        const profile = dbNested(a.profile);
        const plan = dbNested(a.pool.subscription_plans);
        const quota = dbRows(plan?.plan_limits).find(
          (limit) => limit.limit_key === AI_TOKENS_LIMIT_KEY,
        );
        return {
          id: a.id,
          userId: a.user_id,
          poolId: a.pool_id,
          planKey: a.pool.plan_key,
          userEmail: profile?.email ?? '',
          userFullName: profile?.full_name ?? null,
          assignedAt: a.assigned_at,
          tokensToday: usage.data.get(a.user_id)?.today ?? 0,
          tokensThisMonth: usage.data.get(a.user_id)?.month ?? 0,
          quota: quota?.limit_value ?? null,
        };
      }),
    );
  }

  /**
   * AI tokens per assigned member for today and for the current month, summed
   * from the daily rows. A member with no row has spent nothing.
   */
  private async aiTokenUsage(
    userIds: readonly string[],
  ): Promise<ServiceResult<Map<string, { today: number; month: number }>>> {
    const byUser = new Map<string, { today: number; month: number }>();
    if (userIds.length === 0) return success(byUser);

    const today = new Date().toISOString().slice(0, 10);
    const monthStart = `${today.slice(0, 7)}-01`;

    const supabase = await this.clientFactory();
    const { data, error } = await supabase
      .from('user_daily_activity')
      .select('user_id, date, ai_input_tokens, ai_output_tokens')
      .in('user_id', userIds)
      .gte('date', monthStart);

    if (error) return toDbFailure(error);

    for (const row of dbRows(data)) {
      const total = row.ai_input_tokens + row.ai_output_tokens;
      const entry = byUser.get(row.user_id) ?? { today: 0, month: 0 };
      entry.month += total;
      if (row.date === today) entry.today = total;
      byUser.set(row.user_id, entry);
    }

    return success(byUser);
  }

  async assignSeat(
    ctx: RequestContext,
    input: CreateAssignmentInput,
  ): Promise<
    ServiceResult<{
      id: string;
      userId: string;
      poolId: string;
      planKey: string;
      userEmail: string;
      /** Nullable column (`DEFAULT now()`): an assignment can lack it. */
      assignedAt: string | null;
    }>
  > {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');

    const supabase = await this.clientFactory();

    // Verify pool belongs to active org.
    const { data: pool, error: poolErr } = await supabase
      .from('org_seat_pools')
      .select('id, plan_key, total, assigned')
      .eq('id', input.poolId)
      .eq('organization_id', ctx.activeOrgId)
      .maybeSingle();

    if (poolErr) return toDbFailure(poolErr);
    if (!pool) return failure('NOT_FOUND');

    // A seat is a per-member licence, independent of role (#1146). The pool is
    // offerable to any member of the organization, and only to a member: the
    // `org_members` row is the membership proof, and the profile embed supplies
    // the email the response returns. A non-member is `NOT_FOUND`, never a
    // write that an unrelated user's seat row would legitimise.
    const { data: member, error: memberErr } = await supabase
      .from('org_members')
      .select('user_id, profiles(email)')
      .eq('organization_id', ctx.activeOrgId)
      .eq('user_id', input.userId)
      .maybeSingle();

    if (memberErr) return toDbFailure(memberErr);
    const profile = dbNested(member?.profiles);
    if (!member || !profile) return failure('NOT_FOUND');

    // Check if user already has a seat in this org (will be caught by unique constraint, but let's be explicit)
    const { data: existing } = await supabase
      .from('org_seat_assignments')
      .select('id')
      .eq('organization_id', ctx.activeOrgId)
      .eq('user_id', input.userId)
      .maybeSingle();

    if (existing) {
      return failure('USAGE_LIMIT_EXCEEDED');
    }

    // The same cap the trigger enforces: a scheduled reduction already lowers
    // the billed count at the renewal, so assigning past it would leave a seat
    // the provider never bills. The read is the service client's, scoped to
    // this organization (#1511 PR4).
    const mirror = await this.quantities.findPoolSubscription(
      ctx.activeOrgId,
      pool.id,
      this.gateway().livemode,
    );
    if (isFailure(mirror)) return mirror;
    const scheduled = mirror.data?.pendingQuantity ?? null;
    const capacity = Math.min(pool.total, scheduled ?? pool.total);
    if (pool.assigned >= capacity) {
      // One code for both causes: the page explains the scheduled reduction
      // from the pool read it already holds (`pendingQuantityAt`), so the
      // refusal needs no detail a consumer would have to parse.
      return failure('USAGE_LIMIT_EXCEEDED');
    }

    // Insert assignment (trigger checks pool capacity + increments assigned count)
    const { data, error } = await supabase
      .from('org_seat_assignments')
      .insert({
        organization_id: ctx.activeOrgId,
        pool_id: input.poolId,
        user_id: input.userId,
      })
      .select('id, user_id, pool_id, assigned_at')
      .maybeSingle();

    if (error) {
      // Check for SEAT_POOL_FULL from trigger
      if (error.message.includes('SEAT_POOL_FULL') || error.code === '23514') {
        return failure('USAGE_LIMIT_EXCEEDED');
      }
      return toDbFailure(error);
    }

    if (!data) return failure('INTERNAL_SERVER');

    return success({
      id: data.id,
      userId: data.user_id,
      poolId: data.pool_id,
      planKey: pool.plan_key,
      userEmail: profile.email,
      assignedAt: data.assigned_at,
    });
  }

  async unassignSeat(ctx: RequestContext, assignmentId: string): Promise<ServiceResult<void>> {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');

    const supabase = await this.clientFactory();

    const { error } = await supabase
      .from('org_seat_assignments')
      .delete()
      .eq('id', assignmentId)
      .eq('organization_id', ctx.activeOrgId);

    if (error) return toDbFailure(error);

    return success(undefined);
  }
}
export const seatService = wrapService(new SeatService(createClient), 'seat.service');
