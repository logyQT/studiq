import { type RequestContext, SALES_CHANNEL_SEAT_POOL } from '@studiq/authz';
import { warn as logWarn } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { getPaymentGateway } from '@studiq/server/lib/payment/payment-gateway.factory';
import type {
  ChangePlanPreview,
  ChangePlanResult,
  ChangePoolTierSelection,
  ChangeQuantityResult,
  ChangeQuantitySelection,
  PaymentGateway,
  PaymentOwner,
} from '@studiq/server/lib/payment/payment-gateway';
import {
  changePoolTierIdempotencyKey,
  changeQuantityIdempotencyKey,
} from '@studiq/server/lib/payment/checkout-timing';
import {
  type PoolSubscription,
  type SeatPoolQuantityRepository,
  seatPoolQuantityRepository,
} from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import {
  type StripeBillingRepository,
  stripeBillingRepository,
  validateListedPrice,
} from '@studiq/server/lib/payment/stripe-repository';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { dbNested, dbRows } from '@studiq/server/lib/supabase/rows';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import {
  type ChangePoolQuantityInput,
  type ChangePoolTierInput,
  type CreateAssignmentInput,
  type CreatePoolInput,
  MAX_SEAT_POOL_TOTAL,
} from '@studiq/server/models/seat.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ZodIssue } from 'zod';
import {
  AI_WINDOW_ORDER,
  aiBindingWindow,
  aiWindowLimit,
  type AiWindowKind,
  type AiWindowReading,
  type AiWindowReadings,
} from '@studiq/server/lib/limit-windows';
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
  /**
   * The tier a scheduled move will bill from `pendingQuantityAt`'s boundary
   * (display only; the provider schedule owns the boundary). Null when no tier
   * move is pending.
   */
  pendingPlanKey: string | null;
}

/**
 * The licence's AI usage for the current billing period (#1721), read with the
 * pool list. The pool aggregate is the cost bound: each window counts every
 * member's streams charged to the pool, plus the holds of streams still in
 * flight, whatever the membership churn. It carries the same meaning as the
 * chat gate's windows.
 */
export interface SeatPoolUsage {
  /** Charged plus open holds, per window. */
  windows: AiWindowReadings;
  /** The window with the least remaining; `null` when every window is unlimited. */
  binding: AiWindowKind | null;
}

/**
 * The pool list the page reads: the live pools and every tier the organization
 * holds a row for. A cancelled pool keeps its zero-total row as history, so its
 * tier is held even though no live pool appears for it.
 */
export interface SeatPoolList {
  pools: (SeatPoolView & SeatPoolUsage)[];
  heldPlanKeys: string[];
}

/**
 * The licence's monthly token allowance (#1721). The paid count is the
 * provider's quantity when it bills fewer seats than the product's `total`; a
 * pending reduction keeps the higher count until its boundary, which is what
 * the org pays. A missing quota is 0, and an unlimited quota stays `-1` rather
 * than becoming a negative product.
 */
function poolMonthAllowance(total: number, quantity: number, quota: number | undefined): number {
  if (quota === undefined) return 0;
  if (quota < 0) return -1;
  return Math.min(total, quantity) * quota;
}

const AI_WINDOW_KIND_SET: ReadonlySet<string> = new Set(AI_WINDOW_ORDER);

function isAiWindowKind(value: string): value is AiWindowKind {
  return AI_WINDOW_KIND_SET.has(value);
}

/** One scope's three windows from the used totals the read returned. */
function windowReadings(
  monthLimit: number,
  used: ReadonlyMap<AiWindowKind, number>,
): AiWindowReadings {
  const reading = (kind: AiWindowKind): AiWindowReading => ({
    kind,
    used: used.get(kind) ?? 0,
    limit: aiWindowLimit(monthLimit, kind),
  });
  return {
    session: reading('session'),
    week: reading('week'),
    month: reading('month'),
  };
}

/**
 * The licence test (#1511 §4.1, D33): the plan must be active, personal scope,
 * sold on the `seat_pool` channel, and every entitlement key it carries must be
 * `seatEligible` in the live catalog. A plan with no entitlements is not a
 * licence. Shared by the direct pool write and the tier move, so the two cannot
 * disagree about what a licence is.
 */
function isSeatLicence(
  plan: {
    is_active: boolean | null;
    scope: string;
    sales_channels: string[];
    plan_entitlements:
      | {
          entitlement_key: string;
          entitlement_catalog: { seat_eligible: boolean } | null;
        }[]
      | null;
  } | null,
): boolean {
  if (!plan) return false;
  const entitlements = dbRows(plan.plan_entitlements);
  return (
    plan.is_active === true &&
    plan.scope === 'personal' &&
    plan.sales_channels.includes(SALES_CHANNEL_SEAT_POOL) &&
    entitlements.length > 0 &&
    entitlements.every((row) => !!dbNested(row.entitlement_catalog)?.seat_eligible)
  );
}

/** One pool row as the change resolvers read it. */
interface ResolvedPool {
  id: string;
  planKey: string;
  total: number;
  assigned: number;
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
    pendingPlanKey: mirror?.pendingPlanKey ?? null,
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
    /** The Stripe customer mapping and Price a paid change needs. */
    private readonly billing: Pick<
      StripeBillingRepository,
      'findCustomer' | 'findListedPrice'
    > = stripeBillingRepository,
    /**
     * The paid-count writes. `total` is money and only the API writes it, so
     * these run on the service client: client roles have `select` alone on
     * `org_seat_pools` (#1511 PR4).
     */
    private readonly serviceClient: () => SupabaseClient<Database> = createServiceClient,
  ) {}

  async listPools(ctx: RequestContext): Promise<ServiceResult<SeatPoolList>> {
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

    const live = dbRows(data);
    // The held set keeps the tiers a cancelled pool left behind: its row is the
    // reason the server refuses a move onto that tier, so the page must offer a
    // re-buy there instead of a move the API would answer with CONFLICT.
    const { data: held, error: heldError } = await supabase
      .from('org_seat_pools')
      .select('plan_key')
      .eq('organization_id', ctx.activeOrgId)
      .order('plan_key');

    if (heldError) return toDbFailure(heldError);

    // The mirror is visible only to the billing manager, and a seat manager must
    // still see a quantity mismatch, so the provider quantity comes from the
    // service client scoped to this organization (#1511 §4.1).
    const mirrors = await this.quantities.findPoolSubscriptions(
      ctx.activeOrgId,
      live.map((pool) => pool.id),
      this.gateway().livemode,
    );
    if (isFailure(mirrors)) return mirrors;

    const quotas = await this.readPoolQuotas(live.map((pool) => pool.plan_key));
    if (isFailure(quotas)) return quotas;
    const used = await this.readActiveWindows(
      'pool_id',
      live.map((pool) => pool.id),
    );
    if (isFailure(used)) return used;
    const usedByPool = new Map<string, Map<AiWindowKind, number>>();
    for (const row of used.data) {
      const byKind = usedByPool.get(row.scopeId) ?? new Map<AiWindowKind, number>();
      byKind.set(row.kind, row.used);
      usedByPool.set(row.scopeId, byKind);
    }

    return success({
      pools: live.map((pool) => {
        const view = poolView(pool, mirrors.data.get(pool.id));
        const windows = windowReadings(
          poolMonthAllowance(pool.total, view.quantity, quotas.data.get(pool.plan_key)),
          usedByPool.get(pool.id) ?? new Map(),
        );
        const binding = aiBindingWindow({ member: windows, pool: null });
        return {
          ...view,
          windows,
          binding: binding?.window ?? null,
        };
      }),
      heldPlanKeys: dbRows(held).map((row) => row.plan_key),
    });
  }

  /**
   * The tier quota for each live pool's plan, read on the service client. The
   * catalogue is not organization-scoped; a missing row is 0 (the same
   * fail-closed rule as the resolver).
   */
  private async readPoolQuotas(
    planKeys: readonly string[],
  ): Promise<ServiceResult<Map<string, number>>> {
    const byPlan = new Map<string, number>();
    if (planKeys.length === 0) return success(byPlan);

    const supabase = this.serviceClient();
    const { data, error } = await supabase
      .from('plan_limits')
      .select('plan_key, limit_value')
      .eq('limit_key', AI_TOKENS_LIMIT_KEY)
      .in('plan_key', [...new Set(planKeys)]);

    if (error) return toDbFailure(error);
    for (const row of dbRows(data)) byPlan.set(row.plan_key, row.limit_value);
    return success(byPlan);
  }

  /**
   * Charged and held tokens per active window of one scope column, read on the
   * service client: the windows and the holds have no client grant, and the
   * seats page still needs the aggregate. Two reads — the active windows, then
   * the open holds of those windows — so the card and the chat gate agree while
   * a stream is in flight (#1712, #1721).
   */
  private async readActiveWindows(
    column: 'pool_id' | 'user_id',
    ids: readonly string[],
    kind?: AiWindowKind,
  ): Promise<ServiceResult<{ scopeId: string; kind: AiWindowKind; used: number }[]>> {
    if (ids.length === 0) return success([]);

    const supabase = this.serviceClient();
    const now = new Date().toISOString();
    let query = supabase
      .from('ai_usage_windows')
      .select('id, pool_id, user_id, kind, used')
      .in(column, [...ids]);
    if (kind) query = query.eq('kind', kind);
    const { data, error } = await query.lte('anchor_start', now).gt('anchor_end', now);

    if (error) return toDbFailure(error);

    const windows: {
      id: string;
      scopeId: string | null;
      kind: AiWindowKind;
      used: number;
    }[] = [];
    for (const row of dbRows(data)) {
      if (!isAiWindowKind(row.kind)) continue;
      windows.push({
        id: row.id,
        scopeId: row.pool_id ?? row.user_id,
        kind: row.kind,
        used: row.used,
      });
    }

    const usedByWindow = new Map<string, number>();
    for (const window of windows) usedByWindow.set(window.id, window.used);

    if (windows.length > 0) {
      const { data: holds, error: holdsError } = await supabase
        .from('ai_token_reservation_windows')
        .select('window_id, reserved')
        .in(
          'window_id',
          windows.map((window) => window.id),
        )
        .gt('expires_at', now);

      if (holdsError) return toDbFailure(holdsError);
      for (const hold of dbRows(holds)) {
        usedByWindow.set(hold.window_id, (usedByWindow.get(hold.window_id) ?? 0) + hold.reserved);
      }
    }

    const result: { scopeId: string; kind: AiWindowKind; used: number }[] = [];
    for (const window of windows) {
      if (!window.scopeId) continue;
      result.push({
        scopeId: window.scopeId,
        kind: window.kind,
        used: usedByWindow.get(window.id) ?? 0,
      });
    }
    return success(result);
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

    const isLicence = isSeatLicence(plan);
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
  /** The pool row every change resolver reads, in the API's shape. */
  private async readPool(
    supabase: SupabaseClient<Database>,
    organizationId: string,
    poolId: string,
  ): Promise<ServiceResult<ResolvedPool>> {
    const { data: pool, error } = await supabase
      .from('org_seat_pools')
      .select('id, plan_key, total, assigned')
      .eq('id', poolId)
      .eq('organization_id', organizationId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!pool) return failure('NOT_FOUND');
    return success({
      id: pool.id,
      planKey: pool.plan_key,
      total: pool.total,
      assigned: pool.assigned,
    });
  }

  /** The provider row that bills the pool, or `null` when nothing bills it. */
  private async readPoolMirror(
    organizationId: string,
    poolId: string,
    gateway: PaymentGateway,
  ): Promise<ServiceResult<PoolSubscription | null>> {
    return this.quantities.findPoolSubscription(organizationId, poolId, gateway.livemode);
  }

  /**
   * The authority every pool change needs, in the brief's order: pending
   * changes are mutually exclusive (#1511 PR4, PR5), a Stripe pool must be
   * billed by a subscription, and the provider charge needs the customer
   * mapping. `allow` names the one pending marker the caller is itself
   * replacing.
   */
  private async resolvePoolChange(
    ctx: RequestContext,
    organizationId: string,
    mirror: PoolSubscription | null,
    gateway: PaymentGateway,
    allow: 'quantity' | 'tier' | 'release',
  ): Promise<ServiceResult<{ owner: PaymentOwner; customerId: string }>> {
    // A release is the action that clears both markers, so it skips them.
    if (allow === 'tier' && mirror?.pendingQuantity != null) return failure('CONFLICT');
    if (allow !== 'release' && mirror?.pendingPlanKey) return failure('CONFLICT');
    if (allow !== 'release' && gateway.driver === 'stripe' && !mirror) {
      return failure('CONFLICT');
    }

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

    return success({ owner, customerId });
  }

  private async resolveQuantityChange(
    ctx: RequestContext,
    poolId: string,
    input: ChangePoolQuantityInput,
  ): Promise<
    ServiceResult<{
      organizationId: string;
      pool: ResolvedPool;
      mirror: PoolSubscription | null;
      selection: ChangeQuantitySelection;
    }>
  > {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');
    const organizationId = ctx.activeOrgId;
    const gateway = this.gateway();
    const total = input.total;

    const supabase = await this.clientFactory();
    const poolResult = await this.readPool(supabase, organizationId, poolId);
    if (isFailure(poolResult)) return poolResult;
    const pool = poolResult.data;

    // `assigned` is the floor: a smaller `total` orphans seats and leaves the
    // pool permanently full (#1068). The table's check is the race-safe
    // backstop; this is the field error the caller sees.
    if (total < pool.assigned) {
      return failure('UNPROCESSABLE_ENTITY', totalTooSmallDetails());
    }

    const { data: plan, error: planError } = await supabase
      .from('subscription_plans')
      .select('key, name, price_monthly, currency')
      .eq('key', pool.planKey)
      .maybeSingle();
    if (planError) return toDbFailure(planError);
    if (plan?.price_monthly == null) return failure('SERVICE_UNAVAILABLE');

    const mirrorResult = await this.readPoolMirror(organizationId, poolId, gateway);
    if (isFailure(mirrorResult)) return mirrorResult;
    const mirror = mirrorResult.data;

    const quantity = mirror?.quantity ?? pool.total;
    if (quantity < pool.assigned) return failure('CONFLICT');

    const ownerResult = await this.resolvePoolChange(
      ctx,
      organizationId,
      mirror,
      gateway,
      'quantity',
    );
    if (isFailure(ownerResult)) return ownerResult;
    const { owner, customerId } = ownerResult.data;

    return success({
      organizationId,
      pool,
      mirror,
      selection: {
        owner,
        customerId,
        subscriptionId: mirror?.subscriptionId ?? '',
        poolId: pool.id,
        planKey: pool.planKey,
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

  /**
   * The pool, its source and target licence tiers and its provider row,
   * resolved the same way for the preview and the confirmed move. Both
   * directions are allowed between any two distinct tiers; the money rule comes
   * from `price_monthly` and `sort_order`, which must agree or the move fails
   * closed (the plan-change rule).
   */
  private async resolveTierChange(
    ctx: RequestContext,
    poolId: string,
    input: ChangePoolTierInput,
  ): Promise<
    ServiceResult<{
      organizationId: string;
      pool: ResolvedPool;
      mirror: PoolSubscription | null;
      selection: ChangePoolTierSelection;
    }>
  > {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');
    const organizationId = ctx.activeOrgId;
    const gateway = this.gateway();

    const supabase = await this.clientFactory();
    const poolResult = await this.readPool(supabase, organizationId, poolId);
    if (isFailure(poolResult)) return poolResult;
    const pool = poolResult.data;

    // The source tier need not still be sellable: a retired tier's pool is
    // still live until its provider subscription ends, so a manager may move it.
    const { data: sourcePlan, error: sourceError } = await supabase
      .from('subscription_plans')
      .select('key, name, price_monthly, sort_order, currency')
      .eq('key', pool.planKey)
      .maybeSingle();
    if (sourceError) return toDbFailure(sourceError);
    if (sourcePlan?.price_monthly == null) return failure('SERVICE_UNAVAILABLE');

    const { data: targetPlan, error: targetError } = await supabase
      .from('subscription_plans')
      .select(
        'key, name, price_monthly, sort_order, currency, is_active, scope, sales_channels, plan_entitlements(entitlement_key, entitlement_catalog(seat_eligible))',
      )
      .eq('key', input.planKey)
      .maybeSingle();
    if (targetError) return toDbFailure(targetError);

    if (!isSeatLicence(targetPlan) || targetPlan?.price_monthly == null) {
      return failure('UNPROCESSABLE_ENTITY', [
        { code: 'custom', message: ValidationErrorCode.INVALID_INPUT, path: ['planKey'] },
      ]);
    }

    if (targetPlan.key === pool.planKey) return failure('BAD_REQUEST');

    // One pool row per (organization, plan key). A live row or a zero-total
    // history row for the target means the move would collide, so it is
    // refused before the provider is asked for money.
    const { data: existingTarget, error: targetRowError } = await supabase
      .from('org_seat_pools')
      .select('id')
      .eq('organization_id', organizationId)
      .eq('plan_key', targetPlan.key)
      .maybeSingle();
    if (targetRowError) return toDbFailure(targetRowError);
    if (existingTarget) return failure('CONFLICT');

    const mirrorResult = await this.readPoolMirror(organizationId, poolId, gateway);
    if (isFailure(mirrorResult)) return mirrorResult;
    const mirror = mirrorResult.data;

    const quantity = mirror?.quantity ?? pool.total;
    if (mirror?.cancelAtPeriodEnd) return failure('CONFLICT');
    if (quantity < pool.assigned) return failure('CONFLICT');
    const ownerResult = await this.resolvePoolChange(ctx, organizationId, mirror, gateway, 'tier');
    if (isFailure(ownerResult)) return ownerResult;
    const { owner, customerId } = ownerResult.data;

    // Money-affecting direction must not depend on a display-only sort order:
    // require the catalog price and sort order to agree, and fail closed when a
    // catalog edit makes them disagree (the plan-change rule, #1610).
    if (targetPlan.sort_order == null || sourcePlan.sort_order == null) {
      return failure('SERVICE_UNAVAILABLE');
    }
    const priceDirection =
      targetPlan.price_monthly > sourcePlan.price_monthly
        ? 'upgrade'
        : targetPlan.price_monthly < sourcePlan.price_monthly
          ? 'downgrade'
          : null;
    const sortDirection =
      targetPlan.sort_order > sourcePlan.sort_order
        ? 'upgrade'
        : targetPlan.sort_order < sourcePlan.sort_order
          ? 'downgrade'
          : null;

    if (!priceDirection && !sortDirection) return failure('BAD_REQUEST');
    if (priceDirection && sortDirection && priceDirection !== sortDirection) {
      logWarn('billing.pool_tier_direction_mismatch', {
        fromPlanKey: pool.planKey,
        targetPlanKey: targetPlan.key,
      });
      return failure('SERVICE_UNAVAILABLE');
    }
    const direction: 'upgrade' | 'downgrade' = priceDirection ?? sortDirection ?? 'upgrade';

    let targetPriceId = `mock_price_${targetPlan.key}`;
    if (gateway.driver === 'stripe') {
      const listed = await this.billing.findListedPrice(
        targetPlan.key,
        'monthly',
        gateway.livemode,
      );
      if (isFailure(listed)) return listed;
      const mismatch = validateListedPrice(
        {
          key: targetPlan.key,
          currency: targetPlan.currency,
          priceMonthly: targetPlan.price_monthly,
        },
        listed.data,
      );
      if (mismatch) {
        logWarn('billing.price_mismatch', { planKey: targetPlan.key, reason: mismatch });
        return failure('SERVICE_UNAVAILABLE');
      }
      targetPriceId = listed.data?.stripePriceId ?? '';
    }

    return success({
      organizationId,
      pool,
      mirror,
      selection: {
        owner,
        customerId,
        subscriptionId: mirror?.subscriptionId ?? '',
        poolId: pool.id,
        fromPlanKey: pool.planKey,
        targetPlanKey: targetPlan.key,
        targetPriceId,
        targetPlanName: targetPlan.name,
        currentPriceId: mirror?.priceId ?? '',
        quantity,
        unitAmount: targetPlan.price_monthly,
        currentUnitAmount: sourcePlan.price_monthly,
        currency: targetPlan.currency,
        direction,
        currentPeriodEnd: mirror?.currentPeriodEnd ?? null,
        snapshotGeneration: mirror?.snapshotGeneration ?? 0,
        locale: input.locale ?? 'pl',
      },
    });
  }

  /**
   * Read-only amount/date preview of a licence-tier move (#1511 PR5). The pool
   * keeps its paid count and its assignments; an upgrade answers the provider's
   * prorated difference for those seats, a decrease answers zero and the period
   * end. Nothing is written here.
   */
  async previewPoolTier(
    ctx: RequestContext,
    poolId: string,
    input: ChangePoolTierInput,
  ): Promise<ServiceResult<ChangePlanPreview>> {
    const resolved = await this.resolveTierChange(ctx, poolId, input);
    if (isFailure(resolved)) return resolved;

    return this.gateway().previewPoolTier(resolved.data.selection);
  }

  /**
   * Start a licence-tier move of one pool (#1511 PR5).
   *
   * An increase creates hosted Checkout for the prorated difference and writes
   * nothing here; the payment completion path applies the target price with
   * `proration_behavior: 'none'` and rekeys the pool. A decrease schedules the
   * target price for the period end, so the local key moves when the provider
   * bills it; the page records the target as a display marker. The paid count
   * and the assignments never change.
   */
  async changePoolTier(
    ctx: RequestContext,
    poolId: string,
    input: ChangePoolTierInput,
  ): Promise<ServiceResult<ChangePlanResult>> {
    const resolved = await this.resolveTierChange(ctx, poolId, input);
    if (isFailure(resolved)) return resolved;
    const { pool, mirror, selection } = resolved.data;

    const changed = await this.gateway().changePoolTier({
      ...selection,
      idempotencyKey: changePoolTierIdempotencyKey(
        selection.subscriptionId,
        selection.targetPlanKey,
        selection.currentPeriodEnd,
        mirror?.snapshotGeneration ?? 0,
      ),
    });
    if (isFailure(changed)) return changed;

    switch (changed.data.status) {
      case 'payment_required':
        // The provider owns the pending state until the payment lands.
        // Abandoning this checkout must leave every marker exactly as it was.
        return changed;
      case 'scheduled': {
        if (mirror) {
          const effectiveAt = changed.data.effectiveAt ?? selection.currentPeriodEnd;
          if (effectiveAt === null) {
            await this.releaseTierSchedule(selection);
            return failure('SERVICE_UNAVAILABLE');
          }

          const marker = await this.quantities.setPendingPlanKey(
            mirror.subscriptionId,
            selection.targetPlanKey,
          );
          if (isFailure(marker)) {
            // The provider schedule already exists. Without its display marker
            // the page would not name the move, so undo the schedule and report
            // a retryable failure instead of a half-applied state.
            logWarn('billing.pool_pending_tier_marker_failed', {
              subscriptionId: mirror.subscriptionId,
              targetPlanKey: selection.targetPlanKey,
            });
            await this.releaseTierSchedule(selection);
            return failure('SERVICE_UNAVAILABLE');
          }
        }
        return changed;
      }
      default:
        break;
    }

    // `applied`: the provider bills the target now (the simulation), or the
    // difference was applied locally below Stripe's one-off minimum. Rekey the
    // pool and, when the call released a schedule, clear the marker it named.
    const written = mirror
      ? await this.quantities.applySeatPoolTier({
          poolId: pool.id,
          subscriptionId: mirror.subscriptionId,
          expectedGeneration: mirror.snapshotGeneration,
          targetPlanKey: selection.targetPlanKey,
          targetPriceId: selection.targetPriceId,
          total: selection.quantity,
        })
      : await this.quantities.setPoolPlanKey(pool.id, selection.targetPlanKey);
    if (isFailure(written)) return written;

    if (written.data === 'taken') {
      logWarn('billing.pool_tier_target_taken', {
        poolId: pool.id,
        targetPlanKey: selection.targetPlanKey,
      });
      return failure('CONFLICT');
    }
    if (written.data === 'stale') {
      // A webhook wrote a newer provider snapshot while the move was in flight.
      // That snapshot owns the pool; report the change as unsettled.
      logWarn('billing.pool_tier_fence_lost', {
        poolId: pool.id,
        subscriptionId: mirror?.subscriptionId ?? '',
      });
      return failure('CONFLICT');
    }
    if (written.data === 'missing') return failure('NOT_FOUND');

    if (changed.data.releasedSchedule) await this.clearPendingTier(mirror);

    return changed;
  }

  /**
   * "Keep the current seats" / "Keep the current tier" (#1511 PR4, PR5): detach
   * the provider schedule a pool change created and clear the display markers it
   * wrote. The pool row is untouched, because the provider never moved it.
   */
  async releasePoolSchedule(
    ctx: RequestContext,
    poolId: string,
  ): Promise<ServiceResult<{ released: boolean }>> {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');
    const gateway = this.gateway();

    const mirrorResult = await this.readPoolMirror(ctx.activeOrgId, poolId, gateway);
    if (isFailure(mirrorResult)) return mirrorResult;
    const mirror = mirrorResult.data;
    if (!mirror) return failure('NOT_FOUND');

    const ownerResult = await this.resolvePoolChange(
      ctx,
      ctx.activeOrgId,
      mirror,
      gateway,
      'release',
    );
    if (isFailure(ownerResult)) return ownerResult;
    if (!ownerResult.data.customerId) return failure('CONFLICT');

    const released = await gateway.releaseQuantitySchedule({
      customerId: ownerResult.data.customerId,
      subscriptionId: mirror.subscriptionId,
    });
    if (isFailure(released)) return released;

    if (released.data.released) {
      // The schedule is gone, so both markers describe a change that will never
      // happen. A failed clear is a bookkeeping fault, not a failed release.
      const clearedSeats = await this.quantities.setPendingQuantity(
        mirror.subscriptionId,
        null,
        null,
      );
      if (isFailure(clearedSeats)) {
        logWarn('billing.pool_pending_quantity_clear_failed', {
          subscriptionId: mirror.subscriptionId,
        });
      }
      const clearedTier = await this.quantities.setPendingPlanKey(mirror.subscriptionId, null);
      if (isFailure(clearedTier)) {
        logWarn('billing.pool_pending_tier_clear_failed', {
          subscriptionId: mirror.subscriptionId,
        });
      }
    }

    return success(released.data);
  }

  /** Detach the provider schedule a refused tier move just created. */
  private async releaseTierSchedule(selection: ChangePoolTierSelection): Promise<void> {
    const released = await this.gateway().releaseQuantitySchedule({
      customerId: selection.customerId,
      subscriptionId: selection.subscriptionId,
    });
    if (isFailure(released)) {
      logWarn('billing.pool_pending_tier_release_failed', {
        subscriptionId: selection.subscriptionId,
      });
    }
  }

  /** Drop the display marker of a tier move the provider no longer schedules. */
  private async clearPendingTier(mirror: PoolSubscription | null): Promise<void> {
    if (!mirror?.pendingPlanKey) return;

    // Compare-and-clear on the value this call read, so a concurrent newer
    // scheduled target is never discarded.
    const cleared = await this.quantities.clearPendingPlanKeyIfApplied(
      mirror.subscriptionId,
      mirror.pendingPlanKey,
    );
    if (isFailure(cleared)) {
      logWarn('billing.pool_pending_tier_clear_failed', {
        subscriptionId: mirror.subscriptionId,
      });
    }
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
        /** The member's AI tokens this billing period, charged plus open holds. */
        tokensThisPeriod: number;
        /** The seat plan's own monthly token quota; `null` when it defines none. */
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
    // The windows and the holds have no client grant, so the roster's usage read
    // runs on the service client, scoped to the members of this organization.
    const usage = await this.readActiveWindows(
      'user_id',
      rows.map((row) => row.user_id),
      'month',
    );
    if (isFailure(usage)) return usage;
    const usedByMember = new Map(usage.data.map((row) => [row.scopeId, row.used]));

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
          tokensThisPeriod: usedByMember.get(a.user_id) ?? 0,
          quota: quota?.limit_value ?? null,
        };
      }),
    );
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
