import { isLimitKey, type LimitKey, type RequestContext } from '@studiq/authz';
import { AppError } from '@studiq/server/lib/errors';
import { warn } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { createClient } from '@studiq/server/lib/supabase/server';
import { mapSupabaseError } from '@studiq/server/lib/supabase-errors';
import { entitlementResolver } from '@studiq/server/services/entitlement.resolver';
import {
  AI_TOKENS_LIMIT_KEY,
  LIMIT_WINDOWS,
  type LimitWindow,
} from '@studiq/server/lib/limit-windows';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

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

  return { current, limit, plan: resolved.plan.primary, resetsAt, limitKey };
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
 * derives the actor from `auth.uid()` and adds to the day's row in a single
 * `insert … on conflict … do update`, so two concurrent streams serialize on the
 * row and no increment is lost.
 *
 * The write **always records**, including past the ceiling: `onFinish` runs after
 * the answer has streamed, so a refused write would leave the stored total just
 * below the limit and the pre-stream `getUsage` gate in `/api/v1/ai/chat` would
 * never trip again. A reservation beyond the ceiling therefore returns
 * `accepted: false` and is logged, and the honest total makes the *next* request
 * fail the gate. One stream may overshoot the ceiling by its own token count —
 * that is the quota's precision, not a bug.
 */
export async function trackTokenUsage(
  ctx: RequestContext,
  inputTokens: number,
  outputTokens: number,
): Promise<TokenReservation> {
  const limit = await getEffectiveLimit(ctx, AI_TOKENS_LIMIT_KEY);
  const today = new Date().toISOString().slice(0, 10);
  const supabase = await createClient();

  const { data, error } = await supabase.rpc('reserve_ai_tokens', {
    p_day: today,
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

/** The service-shaped facade over these helpers (`limitsResolver.checkLimit(...)`). */
export const limitsResolver = wrapService(
  {
    checkLimit,
    checkOrgLimit,
    getUsage,
    getEffectiveLimit,
    trackTokenUsage,
  },
  'limits.service',
);
