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
  AI_WINDOW_ORDER,
  aiBindingWindow,
  aiWindowLimit,
  LIMIT_WINDOWS,
  type AiUsageWindow,
  type AiUsageWindows,
  type AiWindowKind,
  type AiWindowRef,
  type LimitWindow,
} from '@studiq/server/lib/limit-windows';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * The caller's AI budget (#1721): the member's three windows and, when seated,
 * the seat licence's. Each window carries the charged total plus the open holds
 * of in-flight streams, so the pre-stream gate counts them; `binding` is the
 * window that bounds this caller first, or `null` when every window is
 * unlimited.
 */
export interface UsageInfo {
  /** The effective primary plan, or `null` when the caller holds none. */
  plan: string | null;
  /**
   * The limit this reading is about. The client selects its copy by this key
   * (`usage_label_<window>`), so a second limit never reuses this one's wording.
   */
  limitKey: LimitKey;
  binding: AiWindowRef | null;
  member: AiUsageWindows;
  pool: (AiUsageWindows & { poolId: string }) | null;
}

/**
 * The key and its display window are defined in `lib/limit-windows` so the
 * `/manage/seats` client can read them without loading this service.
 */
export { AI_TOKENS_LIMIT_KEY, LIMIT_WINDOWS, type LimitWindow };

const AI_WINDOW_KINDS: ReadonlySet<string> = new Set(AI_WINDOW_ORDER);

function isAiWindowKind(value: string): value is AiWindowKind {
  return AI_WINDOW_KINDS.has(value);
}

/**
 * One scope's three windows from the read's rows. A window the read did not
 * answer is zero-spent and unbounded by that row: the limit derives from the
 * month cap and the reset time is unknown (`null`), never a guessed date.
 */
function windowsFromRows(
  rows: readonly { kind: string; used: number; limit_value: number; resets_at: string | null }[],
  month: number,
): AiUsageWindows {
  const byKind = new Map<AiWindowKind, AiUsageWindow>();
  for (const row of rows) {
    if (!isAiWindowKind(row.kind)) continue;
    byKind.set(row.kind, {
      kind: row.kind,
      used: row.used,
      limit: row.limit_value,
      resetsAt: row.resets_at,
    });
  }

  const windowFor = (kind: AiWindowKind): AiUsageWindow => {
    return (
      byKind.get(kind) ?? {
        kind,
        used: 0,
        limit: aiWindowLimit(month, kind),
        resetsAt: null,
      }
    );
  };
  return { session: windowFor('session'), week: windowFor('week'), month: windowFor('month') };
}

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
 * The caller's AI usage against `limitKey` (read-only). `plan` is the effective
 * primary plan of the resolution (org first, then personal, else `null`) —
 * the union's `sources` ride on `resolveEntitlements` for debugging.
 *
 * One `read_ai_usage_windows` call answers every window for the member and,
 * when seated in the active org, for the seat pool (#1721). The read adds the
 * open holds, so a stream in flight counts in all of its windows. It is
 * `service_role` only and takes the actor explicitly. A failed read is a
 * failure, never an empty answer — the same rule as the seat plan read (#1373).
 */
export async function getUsage(ctx: RequestContext, limitKey: LimitKey): Promise<UsageInfo> {
  if (!isLimitKey(limitKey)) {
    warn('limits: unknown limit key', { limitKey });
  }
  const resolved = await entitlementResolver.resolveEntitlements(ctx);
  const limit = isLimitKey(limitKey) ? (resolved.limits[limitKey] ?? 0) : 0;

  // The billing mode is a request-time fact, not an import-time one: the
  // factory would otherwise need the provider's secret during `next build`.
  // The seats page reads the same value, so a test-mode quantity never bounds
  // a live allowance.
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc('read_ai_usage_windows', {
    p_actor: ctx.userId,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- CLI 3.6 types every required RPC argument non-null; Postgres accepts null for the personal scope
    p_org_id: ctx.activeOrgId as string,
    p_livemode: getPaymentGateway().livemode,
    p_limit: limit,
  });
  if (error) mapSupabaseError(error);

  const rows = dbRows(data);
  const member = windowsFromRows(
    rows.filter((row) => row.scope_kind === 'member'),
    limit,
  );

  const poolRows = rows.filter((row) => row.scope_kind === 'pool');
  const pool =
    poolRows.length > 0
      ? { poolId: poolRows[0]!.scope_id, ...windowsFromRows(poolRows, limit) }
      : null;

  return {
    plan: resolved.plan.primary,
    limitKey,
    binding: aiBindingWindow({ member, pool }),
    member,
    pool,
  };
}

/**
 * The caller's daily ledger write, as `reserve_ai_tokens` returns it.
 * `accepted` reports whether the recorded total stayed within the ceiling; it is
 * informational, not a refusal — the increment is stored either way.
 */
export interface TokenReservation {
  accepted: boolean;
  inputTotal: number;
  outputTotal: number;
}

/**
 * Record the stream's tokens against the caller's daily ledger.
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
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- CLI 3.6 types every required RPC argument non-null; Postgres accepts null for the personal scope
    p_org_id: ctx.activeOrgId as string,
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
    warn('limits: AI token usage recorded past the monthly ceiling', {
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
 * A stream's hold on a member's or a seat licence's budget, as
 * `reserve_ai_budget` returns it (#1712, #1721). It is not a charge: the settle below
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
 * Hold the least of the member's remaining budget, the licence's remaining
 * windows, the member's per-pool capacity and the per-request cap before a
 * stream starts (#1712, #1721). The pool, quota, cap, hold cap and minimum are derived inside the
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
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- CLI 3.6 types every required RPC argument non-null; Postgres accepts null for the personal scope
    p_org_id: ctx.activeOrgId as string,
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
