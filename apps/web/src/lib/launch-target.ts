import { type DashboardArea, isAreaPermitted, type PermissionMap } from '@/lib/dashboard-home';
import { toSafeInternalPath } from '@/lib/safe-redirect';

/**
 * How long a stored route stays resumable. Seven days is the window
 * `student-overview.service.ts` uses to call an unfinished quiz abandoned
 * (`RESUME_WINDOW_DAYS`), so a route older than that resumes nothing.
 */
export const LAST_ROUTE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** What `localStorage` holds for one user: a deep path, the org it was used in, and when. */
export interface StoredRoute {
  path: string;
  orgId: string | null;
  at: number;
}

export interface LaunchTargetInput {
  /** The active org's permission map; `undefined` before it resolves. */
  permissions?: PermissionMap;
  /** The org the caller is in now; `null` is the personal layer. */
  activeOrgId: string | null;
  /** The parsed `localStorage` entry, or `null`. */
  stored: StoredRoute | null;
  /** The current time, injected so the TTL boundary is testable. */
  now: number;
  /** The PWA runs standalone. A browser launch never resumes. */
  installed: boolean;
}

/**
 * The base only parses a stored path. `toSafeInternalPath` rejects another
 * origin, so no request is ever made to it.
 */
const RESUME_BASE = 'https://studiq.invalid';

/** The shells a resumed route may live in. `/dashboard` is a hop, not a destination. */
const AREA_PREFIXES: readonly DashboardArea[] = ['/app', '/edu', '/manage'];

/**
 * Path segments that never resume: auth and first-run screens, and money flows
 * whose state is a one-time token. A segment match also rejects an area-nested
 * path such as `/app/billing` or `/app/join`.
 */
const DENIED_SEGMENTS = new Set([
  'login',
  'register',
  'join',
  'auth',
  'password',
  'setup',
  'checkout',
  'billing',
]);

/** Query parameters that carry a one-time or attacker-controlled target. */
const DENIED_PARAMS = new Set(['token', 'token_hash', 'code', 'session_id', 'next', 'error']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The safe form of a recordable path, or `null`.
 *
 * `toSafeInternalPath` is the first gate: a cross-origin URL, a protocol-relative
 * path, `/api/*` and the auth routes are refused by the same validation the
 * login redirect uses. The rest narrows the result to a stable area resource and
 * strips query parameters that carry a one-time token.
 */
function normalizeResumePath(raw: string): string | null {
  const safe = toSafeInternalPath(raw, RESUME_BASE);
  if (!safe) return null;

  const url = new URL(safe, RESUME_BASE);

  const segments = url.pathname.split('/').filter((segment) => segment !== '');
  if (segments.some((segment) => DENIED_SEGMENTS.has(segment))) return null;
  for (const param of DENIED_PARAMS) {
    if (url.searchParams.has(param)) return null;
  }

  const isArea = AREA_PREFIXES.some(
    (area) => url.pathname === area || url.pathname.startsWith(`${area}/`),
  );
  if (!isArea) return null;

  return `${url.pathname}${url.search}`;
}

/** Whether the path may be written to `localStorage` at all. */
export function isRecordablePath(path: string): boolean {
  return normalizeResumePath(path) !== null;
}

/** Defensive parse of the stored JSON; a value that is not one is `null`. */
export function parseStoredRoute(raw: string | null): StoredRoute | null {
  if (!raw) return null;

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(value)) return null;
  if (typeof value.path !== 'string') return null;
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return null;
  const orgId = value.orgId;
  if (orgId !== null && typeof orgId !== 'string') return null;

  return { path: value.path, orgId, at: value.at };
}

/**
 * The path an installed launch resumes, or `null` to leave the landing's answer
 * alone. Every input must agree: the PWA is installed, the entry is fresh, it
 * belongs to the active org, it passes the safety gate, and the caller holds the
 * keys for its area.
 *
 * `null` org on both sides is the personal layer, so it matches itself. An entry
 * from another org never resumes: the org switch pushes the area root, and a
 * deep path from the outgoing org is a no-access trap (ADR-0015 §7.1).
 */
export function resolveLaunchTarget(input: LaunchTargetInput): string | null {
  const { stored } = input;
  if (!input.installed || !stored) return null;

  const age = input.now - stored.at;
  if (!Number.isFinite(age) || age < 0 || age > LAST_ROUTE_TTL_MS) return null;
  if (stored.orgId !== input.activeOrgId) return null;

  const path = normalizeResumePath(stored.path);
  if (!path) return null;

  const area = AREA_PREFIXES.find(
    (candidate) => path === candidate || path.startsWith(`${candidate}/`),
  );
  if (!area) return null;
  if (!isAreaPermitted(area, input.permissions)) return null;

  return path;
}
