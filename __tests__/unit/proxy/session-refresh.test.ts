/**
 * #1890 — a navigation must not pay the Supabase auth round trip.
 *
 * `updateSession` calls `supabase.auth.getUser()`, which is a network
 * `GET <supabase>/auth/v1/user` and the refresh path for an expired token. The
 * proxy now decides an App Router navigation (an RSC fetch or a prefetch) from
 * the session cookie alone, and the redirect rules still see the same user.
 *
 * Each claim here is a decision the proxy could plausibly get wrong: skipping
 * the rules instead of decoding the cookie, never refreshing again, treating an
 * unreadable cookie as a sign-out, or letting a server action run on a local
 * read.
 */
import { stringToBase64URL } from '@supabase/ssr';
import {
  NEXT_ROUTER_PREFETCH_HEADER,
  NEXT_ROUTER_SEGMENT_PREFETCH_HEADER,
  RSC_HEADER,
} from 'next/dist/client/components/app-router-headers';
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateSession = vi.fn();

vi.mock('@studiq/server/lib/supabase/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@studiq/server/lib/supabase/session')>();
  return { ...actual, updateSession };
});

const { SESSION_REFRESH_MARGIN_MS, decideSession } =
  await import('@studiq/server/lib/supabase/session');
const { proxy } = await import('@/proxy');

/** Pinned clock, so an expiry assertion cannot race the wall clock. */
const NOW = 1_800_000_000_000;
const SESSION_USER = { id: 'user-1', app_metadata: { account_type: 'student' } };

function cookieValue(expiresAtMs: number, user: unknown = SESSION_USER): string {
  const session = {
    access_token: 'access-token',
    refresh_token: 'refresh-token',
    expires_at: Math.floor(expiresAtMs / 1000),
    user,
  };
  return `base64-${stringToBase64URL(JSON.stringify(session))}`;
}

function authCookie(expiresAtMs: number): string {
  return `sb-test-auth-token=${cookieValue(expiresAtMs)}`;
}

type RequestOptions = {
  rsc?: boolean;
  prefetch?: boolean;
  segmentPrefetch?: boolean;
  /** The browser's fetch metadata for a same-origin `fetch()`. */
  browserFetch?: boolean;
  method?: string;
  cookie?: string;
};

function makeRequest(path: string, options: RequestOptions = {}): NextRequest {
  const headers = new Headers();
  if (options.rsc) headers.set(RSC_HEADER, '1');
  if (options.prefetch) headers.set(NEXT_ROUTER_PREFETCH_HEADER, '1');
  if (options.segmentPrefetch) headers.set(NEXT_ROUTER_SEGMENT_PREFETCH_HEADER, '/_tree');
  if (options.browserFetch) headers.set('sec-fetch-dest', 'empty');
  if (options.cookie) headers.set('cookie', options.cookie);
  return new NextRequest(new URL(path, 'http://localhost'), {
    headers,
    method: options.method ?? 'GET',
  });
}

function sessionResponse(user: unknown) {
  return { user, response: NextResponse.next(), supabase: {} };
}

describe('decideSession — a navigation is decided from the cookie', () => {
  it('trusts the cookie of an RSC request, with no refresh', async () => {
    const decision = await decideSession(
      makeRequest('/app', { rsc: true, cookie: authCookie(NOW + 3_600_000) }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'local', user: SESSION_USER });
  });

  it('trusts the cookie of a browser navigation marked by fetch metadata', async () => {
    const decision = await decideSession(
      makeRequest('/app', { browserFetch: true, cookie: authCookie(NOW + 3_600_000) }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'local', user: SESSION_USER });
  });

  it('trusts the cookie of a navigation marked by the _rsc parameter', async () => {
    const decision = await decideSession(
      makeRequest('/app?_rsc=abc123', { cookie: authCookie(NOW + 3_600_000) }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'local', user: SESSION_USER });
  });

  it('still refreshes a document load that carries a valid cookie', async () => {
    const decision = await decideSession(
      makeRequest('/app', { cookie: authCookie(NOW + 3_600_000) }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'refresh', user: null });
  });

  it.each([
    ['a prefetch', { prefetch: true }],
    ['a segment prefetch', { segmentPrefetch: true }],
  ])('treats %s as a navigation request', async (_label, headers) => {
    const decision = await decideSession(
      makeRequest('/app', { ...headers, cookie: authCookie(NOW + 3_600_000) }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'local', user: SESSION_USER });
  });

  it('refreshes a server action even when it carries the fetch metadata', async () => {
    const decision = await decideSession(
      makeRequest('/app', {
        browserFetch: true,
        method: 'POST',
        cookie: authCookie(NOW + 3_600_000),
      }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'refresh', user: null });
  });

  it('refreshes a navigation whose token is inside the expiry margin', async () => {
    const decision = await decideSession(
      makeRequest('/app', {
        browserFetch: true,
        cookie: authCookie(NOW + SESSION_REFRESH_MARGIN_MS - 1_000),
      }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'refresh', user: null });
  });

  it('refreshes a navigation whose token has expired', async () => {
    const decision = await decideSession(
      makeRequest('/app', { browserFetch: true, cookie: authCookie(NOW - 1_000) }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'refresh', user: null });
  });

  it('combines a chunked session cookie before deciding', async () => {
    const value = cookieValue(NOW + 3_600_000);
    const split = Math.floor(value.length / 2);
    const request = makeRequest('/app', { browserFetch: true });
    request.cookies.set('sb-test-auth-token.0', value.slice(0, split));
    request.cookies.set('sb-test-auth-token.1', value.slice(split));

    const decision = await decideSession(request, NOW);

    expect(decision).toEqual({ mode: 'local', user: SESSION_USER });
  });

  it('refreshes when the cookie is present but unreadable', async () => {
    const decision = await decideSession(
      makeRequest('/app', {
        browserFetch: true,
        cookie: 'sb-test-auth-token=base64-not-json',
      }),
      NOW,
    );

    expect(decision).toEqual({ mode: 'refresh', user: null });
  });

  it('decides an anonymous navigation locally', async () => {
    const decision = await decideSession(makeRequest('/app', { browserFetch: true }), NOW);

    expect(decision).toEqual({ mode: 'local', user: null });
  });
});

describe('proxy — the navigation path costs no auth round trip', () => {
  beforeEach(() => {
    updateSession.mockReset();
    updateSession.mockResolvedValue(sessionResponse(SESSION_USER));
  });

  it('answers a signed-in browser navigation without calling the session helper', async () => {
    const response = await proxy(
      makeRequest('/app', {
        browserFetch: true,
        cookie: authCookie(Date.now() + 3_600_000),
      }),
    );

    expect(response.status).toBe(200);
    expect(updateSession).not.toHaveBeenCalled();
  });

  it('answers a signed-in RSC request without calling the session helper', async () => {
    const response = await proxy(
      makeRequest('/app', { rsc: true, cookie: authCookie(Date.now() + 3_600_000) }),
    );

    expect(response.status).toBe(200);
    expect(updateSession).not.toHaveBeenCalled();
  });

  it('refreshes a document load', async () => {
    const response = await proxy(
      makeRequest('/app', { cookie: authCookie(Date.now() + 3_600_000) }),
    );

    expect(response.status).toBe(200);
    expect(updateSession).toHaveBeenCalledTimes(1);
  });

  it('redirects an expired cookie on a navigation, through the authoritative read', async () => {
    updateSession.mockResolvedValue(sessionResponse(null));

    const response = await proxy(
      makeRequest('/app', { browserFetch: true, cookie: authCookie(Date.now() - 1_000) }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost/login?next=%2Fapp');
    expect(updateSession).toHaveBeenCalledTimes(1);
  });

  it('refreshes a navigation whose token is about to expire', async () => {
    const response = await proxy(
      makeRequest('/app', { browserFetch: true, cookie: authCookie(Date.now() + 30_000) }),
    );

    expect(response.status).toBe(200);
    expect(updateSession).toHaveBeenCalledTimes(1);
  });
});

describe('decideSession — a cookie it cannot fully trust refreshes', () => {
  it('does not trust a user whose id is not a string', async () => {
    const cookie = `sb-test-auth-token=${cookieValue(NOW + 3_600_000, {
      id: 7,
      app_metadata: { account_type: 'student' },
    })}`;

    const decision = await decideSession(makeRequest('/app', { browserFetch: true, cookie }), NOW);

    expect(decision.mode).toBe('refresh');
  });

  it('refreshes when the expiry is not a number', async () => {
    const cookie = `sb-test-auth-token=base64-${stringToBase64URL(
      JSON.stringify({ expires_at: 'soon', user: SESSION_USER }),
    )}`;

    const decision = await decideSession(makeRequest('/app', { browserFetch: true, cookie }), NOW);

    expect(decision.mode).toBe('refresh');
  });

  it('refreshes exactly at the margin and trusts one millisecond past it', async () => {
    const atMargin = await decideSession(
      makeRequest('/app', {
        browserFetch: true,
        cookie: authCookie(NOW + SESSION_REFRESH_MARGIN_MS),
      }),
      NOW,
    );
    const pastMargin = await decideSession(
      makeRequest('/app', {
        browserFetch: true,
        cookie: authCookie(NOW + SESSION_REFRESH_MARGIN_MS + 2_000),
      }),
      NOW,
    );

    expect(atMargin.mode, 'the boundary itself refreshes').toBe('refresh');
    expect(pastMargin.mode, 'just past the boundary is trusted').toBe('local');
  });

  it('refreshes when a user is present but the expiry is missing', async () => {
    const cookie = `sb-test-auth-token=base64-${stringToBase64URL(
      JSON.stringify({ user: SESSION_USER }),
    )}`;

    const decision = await decideSession(makeRequest('/app', { browserFetch: true, cookie }), NOW);

    expect(decision.mode).toBe('refresh');
  });

  it('reads a plain JSON cookie without the base64 prefix', async () => {
    const cookie = `sb-test-auth-token=${JSON.stringify({
      expires_at: Math.floor((NOW + 3_600_000) / 1000),
      user: SESSION_USER,
    })}`;

    const decision = await decideSession(makeRequest('/app', { browserFetch: true, cookie }), NOW);

    expect(decision.mode).toBe('local');
    expect(decision.user?.id).toBe('user-1');
  });
});

describe('decideSession — a cookie that cannot be a session is anonymous', () => {
  it('treats an empty cookie value as no session', async () => {
    const decision = await decideSession(
      makeRequest('/app', { browserFetch: true, cookie: 'sb-test-auth-token=' }),
      NOW,
    );

    expect(decision.mode).toBe('local');
    expect(decision.user).toBeNull();
  });

  it('treats a decoded non-object as no session', async () => {
    const cookie = `sb-test-auth-token=base64-${stringToBase64URL('5')}`;

    const decision = await decideSession(makeRequest('/app', { browserFetch: true, cookie }), NOW);

    expect(decision.mode).toBe('local');
    expect(decision.user).toBeNull();
  });

  it('treats a decoded null as no session', async () => {
    const cookie = `sb-test-auth-token=base64-${stringToBase64URL('null')}`;

    const decision = await decideSession(makeRequest('/app', { browserFetch: true, cookie }), NOW);

    expect(decision.mode).toBe('local');
    expect(decision.user).toBeNull();
  });
});
