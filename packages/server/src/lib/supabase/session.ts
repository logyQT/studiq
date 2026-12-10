import { combineChunks, createServerClient, stringFromBase64URL } from '@supabase/ssr';
import { type NextRequest, NextResponse } from 'next/server';

/*
 * Next's own names for the navigation markers, as literals: this package does not
 * depend on `next`, and importing `next/dist/...` from here couples a shared
 * package to a private module path. `Headers.get` is case-insensitive.
 */
const RSC_HEADER = 'rsc';
const NEXT_ROUTER_PREFETCH_HEADER = 'next-router-prefetch';
const NEXT_ROUTER_SEGMENT_PREFETCH_HEADER = 'next-router-segment-prefetch';
const NEXT_RSC_UNION_QUERY = '_rsc';

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  return { supabase, response, user };
}

/**
 * The user fields the redirect rules read from a decoded session cookie.
 * `updateSession` returns the full Supabase user, which carries these fields too.
 */
export type SessionUser = {
  id: string;
  app_metadata: { account_type?: unknown };
};

/**
 * How the proxy reads the session for one request.
 *
 * `refresh` is the authoritative read: `updateSession` calls
 * `supabase.auth.getUser()`, which is a `GET <supabase>/auth/v1/user` round trip
 * and renews an expired access token. `local` decodes the session cookie that
 * `@supabase/ssr` wrote, so it costs no network call; the redirect rules treat
 * session presence as a UX hint only, because the API is the authorization
 * boundary (ADR-0015 §7.1).
 */
export type SessionDecision = {
  mode: 'local' | 'refresh';
  /** The signed-in user a `local` decision trusts; `refresh` reads the user itself. */
  user: SessionUser | null;
};

/**
 * Refresh this long before the access token expires, so a navigation cannot carry
 * a token that dies during the transition. It is the token's own `expires_at`
 * that decides, not auth-js's own 90 s pre-refresh, which only governs when the
 * library renews during a call it already makes.
 */
export const SESSION_REFRESH_MARGIN_MS = 60_000;

/** `@supabase/ssr` marks a base64url-encoded cookie value with this prefix. */
const BASE64_COOKIE_PREFIX = 'base64-';

/**
 * The auth-js storage key is `sb-<project-ref>-auth-token`, and `@supabase/ssr`
 * splits a large value into `.0`, `.1`, … chunks. The project ref comes from the
 * Supabase URL, so the name is found by shape instead of rebuilding it.
 */
const AUTH_COOKIE_NAME = /^sb-.+-auth-token$/;
const AUTH_COOKIE_CHUNK = /^(sb-.+-auth-token)\.\d+$/;

type StoredSession = {
  /** Epoch milliseconds; `null` when the cookie carries no usable expiry. */
  expiresAt: number | null;
  user: SessionUser | null;
};

function authCookieKey(request: NextRequest): string | null {
  for (const { name } of request.cookies.getAll()) {
    if (AUTH_COOKIE_NAME.test(name)) return name;
    const chunk = AUTH_COOKIE_CHUNK.exec(name);
    if (chunk?.[1]) return chunk[1];
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Decode the stored session. `null` means the cookie cannot be a session at all —
 * absent, empty, or carrying a value that is not an object — and the caller
 * treats that as anonymous. A value that decodes to an object but carries no
 * usable expiry or user answers `{ expiresAt: null, user: null }`, which the
 * caller turns into an authoritative refresh.
 */
async function readStoredSession(request: NextRequest): Promise<StoredSession | null> {
  const key = authCookieKey(request);
  if (!key) return null;

  // `retrieveChunk` accepts `undefined`, so the raw lookup needs no fallback.
  const combined = await combineChunks(key, (name) => request.cookies.get(name)?.value);
  // `=== null` rather than `!combined`: an empty value is a cookie that exists and
  // is not a session, which is a different answer from no value at all.
  if (combined === null) return null;

  let payload: unknown;
  try {
    const json = combined.startsWith(BASE64_COOKIE_PREFIX)
      ? stringFromBase64URL(combined.slice(BASE64_COOKIE_PREFIX.length))
      : combined;
    payload = JSON.parse(json);
  } catch {
    // A partial chunk write or an older cookie shape: let the authoritative read
    // decide instead of guessing that the user is signed out.
    return { expiresAt: null, user: null };
  }

  if (!isRecord(payload)) return null;

  const expiresAt = typeof payload.expires_at === 'number' ? payload.expires_at * 1000 : null;
  const storedUser = isRecord(payload.user) ? payload.user : null;
  const user: SessionUser | null =
    storedUser && typeof storedUser.id === 'string'
      ? {
          id: storedUser.id,
          app_metadata: isRecord(storedUser.app_metadata)
            ? { account_type: storedUser.app_metadata.account_type }
            : {},
        }
      : null;

  return { expiresAt, user };
}

/**
 * The browser marks a same-origin `fetch()` with `Sec-Fetch-Dest: empty` and a
 * document navigation with `document`.
 */
const SEC_FETCH_DEST_HEADER = 'sec-fetch-dest';
const SEC_FETCH_DEST_FETCH = 'empty';

/**
 * A navigation is the App Router's data fetch for a page: a GET whose request
 * markers say "Flight response", not an HTML document.
 *
 * Next 16 marks it with `RSC: 1` and its router headers. A Node-runtime proxy
 * does not see them: `next/dist/server/web/adapter.js` deletes `FLIGHT_HEADERS`
 * and `_rsc` before it builds the request the proxy receives (verified against
 * 16.4.6). The browser's fetch metadata survives, so it is the remaining marker
 * there; the header and `_rsc` checks stay for runtimes that keep them.
 */
export function isNavigationRequest(request: NextRequest): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;

  if (
    request.headers.get(RSC_HEADER) === '1' ||
    request.headers.get(NEXT_ROUTER_PREFETCH_HEADER) !== null ||
    request.headers.get(NEXT_ROUTER_SEGMENT_PREFETCH_HEADER) !== null ||
    request.nextUrl.searchParams.has(NEXT_RSC_UNION_QUERY)
  ) {
    return true;
  }

  return request.headers.get(SEC_FETCH_DEST_HEADER) === SEC_FETCH_DEST_FETCH;
}

/**
 * Pick the session read for a request.
 *
 * A document load, a server action and any request whose token is near or past
 * expiry take the authoritative refresh. Only a navigation with a readable,
 * unexpired cookie is decided locally — that is the path the issue (#1890)
 * removed the round trip from.
 */
export async function decideSession(
  request: NextRequest,
  now = Date.now(),
): Promise<SessionDecision> {
  if (!isNavigationRequest(request)) return { mode: 'refresh', user: null };

  const stored = await readStoredSession(request);
  // No cookie at all: the caller is anonymous, and redirects need no round trip.
  if (!stored) return { mode: 'local', user: null };
  if (!stored.user || stored.expiresAt === null) return { mode: 'refresh', user: null };
  if (stored.expiresAt - now <= SESSION_REFRESH_MARGIN_MS) return { mode: 'refresh', user: null };
  return { mode: 'local', user: stored.user };
}
