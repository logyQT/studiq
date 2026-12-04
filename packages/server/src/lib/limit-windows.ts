import type { LimitKey } from '@studiq/authz';

/**
 * The monthly AI token budget (#1721). Enforcement (`/api/v1/ai/chat`) and the
 * read-only usage endpoint share this key so the counter always reports the
 * limit the chat rejects on.
 *
 * It lives here, apart from the limit helpers in `services/limits.ts`, because
 * a client component (`/manage/seats`) reads the same key and windows: importing
 * that service would pull the server client into the browser bundle.
 */
export const AI_TOKENS_LIMIT_KEY: LimitKey = 'max_ai_tokens_per_month';

/** The three windows one scope's AI budget is counted in. */
export type AiWindowKind = 'session' | 'week' | 'month';

/** A scope's AI budget is held by the member and, when seated, by the pool. */
export type AiScopeKind = 'member' | 'pool';

/** The share of the monthly budget each window may spend. */
export const AI_WINDOW_PERCENT: Record<AiWindowKind, number> = {
  session: 5,
  week: 30,
  month: 100,
};

/**
 * The window order the tie-break and the display use: the shorter window first.
 * The binding window is the one with the least remaining, so a spent 5-hour
 * window wins over a half-spent month even when both are bounded.
 */
export const AI_WINDOW_ORDER: readonly AiWindowKind[] = ['session', 'week', 'month'];

/** One window's budget: what it spent and what it allows (`-1` unlimited). */
export interface AiWindowReading {
  kind: AiWindowKind;
  used: number;
  limit: number;
}

/** A scope's three readings. */
export type AiWindowReadings = Record<AiWindowKind, AiWindowReading>;

/**
 * One window of a scope's budget, as `/api/v1/ai/usage` reports it. `used`
 * counts charged tokens plus the holds of streams still in flight; `limit` is
 * `-1` when unlimited; `resetsAt` is `null` before the window opens (the month
 * always names its period end).
 */
export interface AiUsageWindow extends AiWindowReading {
  resetsAt: string | null;
}

/** A scope's three windows. */
export type AiUsageWindows = Record<AiWindowKind, AiUsageWindow>;

/** Which window, in which scope, is binding or spent. */
export type AiWindowRef = {
  scope: AiScopeKind;
  window: AiWindowKind;
};

/** The shape the binding and spent helpers read: both scopes, windows optional. */
export interface AiWindowScopes {
  member: AiWindowReadings;
  pool: (AiWindowReadings & { poolId: string }) | null;
}

/**
 * The cap of one window from the monthly cap: `-1` stays `-1` (unlimited), and
 * an integer share otherwise. `public.ai_window_limit` derives the same number
 * in SQL, and an integration test compares the two so a change on one side
 * turns red.
 */
export function aiWindowLimit(month: number, kind: AiWindowKind): number {
  if (month < 0) return -1;
  return Math.floor((month * AI_WINDOW_PERCENT[kind]) / 100);
}

/**
 * Every bounded window of both scopes, in tie order: the pool before the
 * member, and the shorter window before the longer one. A window with `-1`
 * is unlimited and never binds.
 */
function boundedCandidates(scopes: AiWindowScopes): { ref: AiWindowRef; remaining: number }[] {
  const candidates: { ref: AiWindowRef; remaining: number }[] = [];
  const scopesInOrder: { scope: AiScopeKind; windows: AiWindowReadings | null }[] = [
    { scope: 'pool', windows: scopes.pool },
    { scope: 'member', windows: scopes.member },
  ];
  for (const { scope, windows } of scopesInOrder) {
    if (!windows) continue;
    for (const window of AI_WINDOW_ORDER) {
      const reading = windows[window];
      if (reading.limit < 0) continue;
      candidates.push({ ref: { scope, window }, remaining: reading.limit - reading.used });
    }
  }
  return candidates;
}

/**
 * The window that bounds this caller first: the bounded window with the least
 * remaining. Ties resolve pool before member, then session, week, month. `null`
 * when every window is unlimited.
 */
export function aiBindingWindow(scopes: AiWindowScopes): AiWindowRef | null {
  const candidates = boundedCandidates(scopes);
  if (candidates.length === 0) return null;
  let best = candidates[0]!;
  for (const candidate of candidates.slice(1)) {
    if (candidate.remaining < best.remaining) best = candidate;
  }
  return best.ref;
}

/**
 * The spent window that bounds this caller first: the spent window with the
 * least remaining, in tie order. The chat route names it in the refusal detail,
 * and the badge reads the same ordering, so the copy and the gate cannot
 * disagree. `null` when every bounded window has headroom.
 */
export function spentWindow(scopes: AiWindowScopes): AiWindowRef | null {
  const spent = boundedCandidates(scopes).filter((candidate) => candidate.remaining <= 0);
  if (spent.length === 0) return null;
  let best = spent[0]!;
  for (const candidate of spent.slice(1)) {
    if (candidate.remaining < best.remaining) best = candidate;
  }
  return best.ref;
}

/** Whether any window is bounded: a caller with none needs no reservation. */
export function hasBoundedWindow(scopes: AiWindowScopes): boolean {
  return boundedCandidates(scopes).length > 0;
}

/**
 * How a limit is counted and when it resets. The `/manage/seats` usage columns
 * read their label from this map, so a limit with another window is never
 * labelled "today".
 */
export interface LimitWindow {
  /** The counted noun, e.g. `tokens`. */
  unit: string;
  /** The period the cap applies to. */
  window: 'day' | 'month';
}

export const LIMIT_WINDOWS: Partial<Record<LimitKey, LimitWindow>> = {
  [AI_TOKENS_LIMIT_KEY]: { unit: 'tokens', window: 'month' },
};
