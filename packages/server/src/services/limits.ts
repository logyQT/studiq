import { isLimitKey, type LimitKey, type RequestContext } from '@studiq/authz';
import { AppError } from '@studiq/server/lib/errors';
import { warn } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { getPaymentGateway } from '@studiq/server/lib/payment/payment-gateway.factory';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { mapSupabaseError } from '@studiq/server/lib/supabase-errors';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { entitlementResolver } from '@studiq/server/services/entitlement.resolver';
import {
  AI_TOKENS_LIMIT_KEY,
  LIMIT_WINDOWS,
  type LimitWindow,
} from '@studiq/server/lib/limit-windows';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * The caller's seat licence for the active org (#1650). `used` and `dailyLimit`
 * are the pool's own aggregate, not this member's row: a pool of `N` seats gets
 * `N × tier quota` per day, whatever the membership churn. `dailyLimit` is `-1`
 * when the tier quota is unlimited. `used` is the settled ledger plus the open
 * holds of in-flight streams (#1712), so the pre-stream gate counts them.
 */
export interface PoolUsage {
  poolId: string;
  used: number;
  dailyLimit: number;
}

export interface UsageInfo {
  current: number;
  limit: number;
  plan: string;
  resetsAt: string;
  /**
   * The limit this reading is about. The client selects its copy by this key
   * (`usage_label_<key>`), so a second limit never reuses this one's wording.
   */
  limitKey: LimitKey;
  /** The seat licence bound, or `null` outside an org or when the caller is unseated. */
  pool: PoolUsage | null;
}

/**
 * The key and its display window are defined in `lib/limit-windows` so the
 * `/manage/seats` client can read them without loading this service.
 */
export { AI_TOKENS_LIMIT_KEY, LIMIT_WINDOWS, type LimitWindow };

/**
 * The limits surface (ADR-0015 phase 3b): thin wrappers over the single
 * resolver's `limits`, which compose `max(org, seat, personal)` for user-scope
 * keys and the org plan for org-scope keys (§6.2).
 */

/** Effective limit for the caller's current context (§6.2 truth table). */
export async function getEffectiveLimit(ctx: RequestContext, limitKey: LimitKey): Promise<number> {
  if (!isLimitKey(limitKey)) {
    warn('limits: unknown limit key', { limitKey });
    return 0;
  }
  const { limits } = await entitlementResolver.resolveEntitlements(ctx);
  return limits[limitKey] ?? 0;
}

/**
 * Throws `USAGE_LIMIT_EXCEEDED` when `currentCount + increment` passes the
 * effective limit; `-1` is unlimited.
 */
export async function checkLimit(
  ctx: RequestContext,
  limitKey: LimitKey,
  currentCount: number,
  increment = 1,
): Promise<void> {
  const limit = await getEffectiveLimit(ctx, limitKey);
  if (limit !== -1 && currentCount + increment > limit) {
    throw new AppError('USAGE_LIMIT_EXCEEDED');
  }
}

/**
 * Org-centric limit check: capacity is governed by the organization's plan
 * (organizations.plan → plan_limits), never by the acting user's personal
 * plan or a seat. Used where the actor is not yet in the org context — e.g. a
 * student accepting an invitation. A missing `plan_limits` row is `0`
 * (blocked); an unknown organization is `NOT_FOUND`.
 *
 * Deliberately has **no** ctx-membership gate: it takes an explicit
 * organization id and runs before membership exists (invite accept), so the
 * caller passes the service-role client (#182/#191).
 *
 * `client` lets the caller pass the service-role client: before the caller is
 * an org member, RLS hides `organizations`, which would silently turn every
 * limit into "unlimited" (#182 regression).
 */
export async function checkOrgLimit(
  organizationId: string,
  limitKey: LimitKey,
  currentCount: number,
  increment = 1,
  client?: SupabaseClient<Database>,
): Promise<void> {
  const supabase = client ?? (await createClient());

  const { data: org } = await supabase
    .from('organizations')
    .select('plan')
    .eq('id', organizationId)
    .maybeSingle();
  const orgPlanKey = org?.plan ?? null;
  if (!orgPlanKey) throw new AppError('NOT_FOUND');

  const { data: planLimit } = await supabase
    .from('plan_limits')
    .select('limit_value')
    .eq('plan_key', orgPlanKey)
    .eq('limit_key', limitKey)
    .maybeSingle();

  // A missing row is `0` (blocked) — never unlimited.
  if (!planLimit) {
    warn('limits: plan is missing a limit', { planKey: orgPlanKey, limitKey });
  }
  const limit = planLimit?.limit_value ?? 0;

  if (limit !== -1 && currentCount + increment > limit) {
    throw new AppError('USAGE_LIMIT_EXCEEDED');
  }
}

/**
 * The caller's usage against `limitKey` (read-only). `plan` is the effective
 * primary plan of the resolution (org first, then personal, else `free`) —
 * the union's `sources` ride on `resolveEntitlements` for debugging.
 *
 * `pool` is the seat licence's own day (#1650): the chat route refuses when
 * either this member's row or the licence aggregate reaches its limit. It is
 * `null` outside an org and for an unseated member. A failed read is a failure,
 * never `null` — the same rule as the seat plan read (#1373).
 */
export async function getUsage(ctx: RequestContext, limitKey: LimitKey): Promise<UsageInfo> {
  if (!isLimitKey(limitKey)) {
    warn('limits: unknown limit key', { limitKey });
  }
  const resolved = await entitlementResolver.resolveEntitlements(ctx);
  const limit = isLimitKey(limitKey) ? (resolved.limits[limitKey] ?? 0) : 0;

  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  tomorrow.setUTCHours(0, 0, 0, 0);
  const resetsAt = tomorrow.toISOString();

  const supabase = await createClient();
  const { data: activity } = await supabase
    .from('user_daily_activity')
    .select('ai_input_tokens, ai_output_tokens')
    .eq('user_id', ctx.userId)
    .eq('date', today)
    .maybeSingle();

  const current = (activity?.ai_input_tokens ?? 0) + (activity?.ai_output_tokens ?? 0);

  let pool: PoolUsage | null = null;
  if (ctx.activeOrgId) {
    // The billing mode is a request-time fact, not an import-time one: the
    // factory would otherwise need the provider's secret during `next build`.
    // The seats page reads the same value, so a test-mode quantity never bounds
    // a live allowance.
    const { data, error } = await supabase.rpc('seat_pool_token_usage', {
      p_org_id: ctx.activeOrgId,
      p_livemode: getPaymentGateway().livemode,
    });
    if (error) mapSupabaseError(error);
    const row = dbRows(data)[0];
    if (row) {
      pool = { poolId: row.pool_id, used: row.used, dailyLimit: row.daily_limit };
    }
  }

  return { current, limit, plan: resolved.plan.primary, resetsAt, limitKey, pool };
}

/**
 * The caller's daily token reservation, as `reserve_ai_tokens` returns it.
 * `accepted` reports whether the recorded total stayed within the ceiling; it is
 * informational, not a refusal — the increment is stored either way.
 */
export interface TokenReservation {
  accepted: boolean;
  inputTotal: number;
  outputTotal: number;
}

/**
 * Record the stream's tokens against the caller's daily counter.
 *
 * One database statement does the accounting (ADR-0015 R29): `reserve_ai_tokens`
 * adds to the day's row in a single `insert … on conflict … do update`, so two
 * concurrent streams serialize on the row and no increment is lost. The day is
 * the server's UTC day, derived inside the function: a client cannot name one,
 * so it cannot bill a future day (#1712 F2).
 *
 * The write **always records**, including past the ceiling: `onFinish` runs after
 * the answer has streamed, so a refused write would leave the stored total just
 * below the limit and the pre-stream `getUsage` gate in `/api/v1/ai/chat` would
 * never trip again. A reservation beyond the ceiling therefore returns
 * `accepted: false` and is logged, and the honest total makes the *next* request
 * fail the gate. One stream may overshoot the ceiling by its own token count —
 * that is the quota's precision, not a bug.
 *
 * The function is `service_role` only and takes the authenticated actor
 * explicitly, so this runs on the service client: a signed-in client cannot
 * write the ledger for itself or for a day it chooses.
 */
export async function trackTokenUsage(
  ctx: RequestContext,
  inputTokens: number,
  outputTokens: number,
): Promise<TokenReservation> {
  const limit = await getEffectiveLimit(ctx, AI_TOKENS_LIMIT_KEY);
  const supabase = createServiceClient();

  const { data, error } = await supabase.rpc('reserve_ai_tokens', {
    p_actor: ctx.userId,
    p_org_id: ctx.activeOrgId,
    p_input_tokens: inputTokens,
    p_output_tokens: outputTokens,
    p_limit: limit,
  });
  if (error) mapSupabaseError(error);

  const row = data[0];
  if (!row) throw new AppError('INTERNAL_SERVER');
  if (!row.accepted) {
    // The increment is stored; this is the honest total tripping the next
    // pre-stream gate, not a refusal.
    warn('limits: AI token usage recorded past the daily ceiling', {
      limit,
      inputTokens,
      outputTokens,
      inputTotal: row.input_total,
      outputTotal: row.output_total,
    });
  }

  return {
    accepted: row.accepted,
    inputTotal: row.input_total,
    outputTotal: row.output_total,
  };
}

/**
 * A stream's hold on a member's or a seat licence's daily budget, as
 * `reserve_ai_budget` returns it (#1712). It is not a charge: the settle below
 * releases the difference once the true usage is known.
 */
export interface BudgetReservation {
  reservationId: string;
  reserved: number;
}

/** The settled usage, as `settle_ai_budget` returns it. */
export interface BudgetSettlement {
  inputTotal: number;
  outputTotal: number;
  /** The hold that was released. */
  reserved: number;
  /** Provider usage above the hold, capped off the ledger; logged, never an error. */
  overrun: number;
}

/**
 * The SQLSTATE `reserve_ai_budget` raises when the prompt does not fit the
 * remaining budget. It is the one refusal the caller can answer by shortening
 * the message, so it maps to `AI_REQUEST_TOO_LARGE` (422); the zero-row refusals
 * stay `USAGE_LIMIT_EXCEEDED` (429) (#1712 F3).
 */
const PROMPT_REFUSAL_SQLSTATE = 'P0002';

/**
 * Hold the least of the member's remaining budget, the licence's remaining day,
 * the member's per-pool capacity and the per-request cap before a stream starts
 * (#1712). The pool, quota, cap, hold cap and minimum are derived inside the
 * function from the actor's own seat; `limit` is only the resolved per-member
 * bound.
 *
 * `promptTokens` is the route's conservative prompt estimate. The function
 * refuses a hold that cannot cover it plus the 256-token output floor, so an
 * existing hold always bounds the prompt and the answer together and the
 * provider spend tracks the charge (#1712 F3).
 *
 * `null` means nothing could be reserved because the budget is spent: the caller
 * is refused before the stream and no ledger row is written. A prompt the
 * remaining budget cannot pay for throws `AI_REQUEST_TOO_LARGE` instead, because
 * that refusal carries a different answer: shorten the message, do not wait for
 * tomorrow.
 *
 * The function is `service_role` only and takes the actor explicitly, so this
 * runs on the service client: a signed-in client cannot call it and park the
 * pool's day (#1712).
 */
export async function reserveAiBudget(
  ctx: RequestContext,
  limit: number,
  promptTokens: number,
): Promise<BudgetReservation | null> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc('reserve_ai_budget', {
    p_actor: ctx.userId,
    p_org_id: ctx.activeOrgId,
    p_livemode: getPaymentGateway().livemode,
    p_limit: limit,
    p_prompt_tokens: promptTokens,
  });
  if (error) {
    if (error.code === PROMPT_REFUSAL_SQLSTATE) throw new AppError('AI_REQUEST_TOO_LARGE');
    mapSupabaseError(error);
  }

  const row = dbRows(data)[0];
  if (!row) return null;
  return { reservationId: row.reservation_id, reserved: row.reserved };
}

/**
 * Settle a hold with the stream's true usage (#1712). `actorId` is the user the
 * route authenticated; the delete inside the function is scoped to it, so a
 * second settle or another user's id matches no row and charges nothing. `null`
 * reports that no-op.
 *
 * The function is `service_role` only, so this runs on the service client and
 * passes the actor explicitly: the settle never depends on the request's cookie
 * client.
 */
export async function settleAiBudget(
  actorId: string,
  reservationId: string,
  inputTokens: number,
  outputTokens: number,
): Promise<BudgetSettlement | null> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc('settle_ai_budget', {
    p_actor: actorId,
    p_reservation_id: reservationId,
    p_input_tokens: inputTokens,
    p_output_tokens: outputTokens,
  });
  if (error) mapSupabaseError(error);

  const row = dbRows(data)[0];
  if (!row) return null;
  return {
    inputTotal: row.input_total,
    outputTotal: row.output_total,
    reserved: row.reserved,
    overrun: row.overrun,
  };
}

/** The service-shaped facade over these helpers (`limitsResolver.checkLimit(...)`). */
export const limitsResolver = wrapService(
  {
    checkLimit,
    checkOrgLimit,
    getUsage,
    getEffectiveLimit,
    reserveAiBudget,
    settleAiBudget,
    trackTokenUsage,
  },
  'limits.service',
);
