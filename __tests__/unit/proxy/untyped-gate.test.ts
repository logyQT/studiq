/**
 * ADR-0016 §4.2 — the untyped browser gate.
 *
 * Sign-up asks for no persona (slice 5), so an authenticated session can carry
 * no `app_metadata.account_type` until setup writes it. The proxy sends that
 * session to `/setup` from every matched rule that does not opt in, while
 * `/setup`, `/join` and the unmatched public pages stay reachable. `withAuth()`
 * is untouched: it still answers `401` for the same session.
 */
import { AccountType } from '@studiq/authz';
import { routeRules } from '@studiq/server/config/routes.config';
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateSession = vi.fn();
const decideSession = vi.fn();

vi.mock('@studiq/server/lib/supabase/session', () => ({ updateSession, decideSession }));

const { proxy } = await import('@/proxy');

const REFRESHED_COOKIE = 'sb-refreshed-token';

function respond(user: unknown) {
  const response = NextResponse.next();
  // A refreshed session cookie is what `preserveCookies` must carry across a
  // redirect; drop it and the caller is signed out on the next request.
  response.cookies.set(REFRESHED_COOKIE, 'v1');
  updateSession.mockResolvedValue({ user, response, supabase: {} });
}

function typed(accountType: AccountType) {
  respond({ app_metadata: { account_type: accountType } });
}

/** A session with no claim, or with one the enum does not know. */
function untyped(claim?: string) {
  respond({ app_metadata: claim === undefined ? {} : { account_type: claim } });
}

function signedOut() {
  respond(null);
}

async function call(path: string) {
  const response = await proxy(new NextRequest(new URL(path, 'http://localhost')));
  return {
    status: response.status,
    location: response.headers.get('location'),
    cookie: response.cookies.get(REFRESHED_COOKIE)?.value,
  };
}

beforeEach(() => {
  updateSession.mockReset();
  decideSession.mockReset();
  // Each case decides the rules after the session read, so it takes the
  // authoritative refresh; the local read has its own witness in
  // session-refresh.test.ts.
  decideSession.mockResolvedValue({ mode: 'refresh', user: null });
});

function ruleFor(path: string) {
  return routeRules.find((rule) => rule.matcher.test(path)) ?? null;
}

describe('proxy — the untyped gate (ADR-0016 §4.2)', () => {
  it.each([
    '/app',
    '/app/study/quiz',
    '/edu',
    '/manage',
    '/dashboard',
    '/billing',
    '/checkout?session_id=131bad5e-0f00-496b-83d2-03ce408f55f0',
  ])('sends an untyped session from %s to /setup', async (path) => {
    untyped();

    const { status, location } = await call(path);

    expect(status).toBe(307);
    expect(location).toBe('http://localhost/setup');
  });

  it('preserves the refreshed session cookie on the untyped redirect', async () => {
    untyped();

    const { cookie } = await call('/app');

    expect(cookie).toBe('v1');
  });

  // The gate reads the user from whichever session read the request took, so a
  // navigation decided from the cookie reaches the same answer without the
  // Supabase round trip.
  it('gates a navigation decided from the cookie, with no round trip', async () => {
    decideSession.mockResolvedValue({ mode: 'local', user: { id: 'user-1', app_metadata: {} } });

    const { status, location } = await call('/app');

    expect(status).toBe(307);
    expect(location).toBe('http://localhost/setup');
    expect(updateSession).not.toHaveBeenCalled();
  });

  // The claim is narrowed by the server's own predicate, so an unknown value is
  // the same untyped state as a missing one — never a persona.
  it('treats an unknown claim as untyped', async () => {
    untyped('admin');

    const { status, location } = await call('/app');

    expect(status).toBe(307);
    expect(location).toBe('http://localhost/setup');
  });

  it.each(['/setup', '/setup/', '/setup?intent=join'])(
    'lets an untyped session reach %s',
    async (path) => {
      untyped();

      const { status, location } = await call(path);

      expect(status).toBe(200);
      expect(location).toBeNull();
    },
  );

  // Every /setup path is the single auth-only rule: the removed subroutes no
  // longer have a persona gate that would bounce an untyped session.
  it.each(['/setup/org', '/setup/join', '/setup/classroom'])(
    'leaves an untyped session on removed %s for the 404',
    async (path) => {
      untyped();

      const { status, location } = await call(path);

      expect(status).toBe(200);
      expect(location).toBeNull();
    },
  );

  it('keeps /join reachable with its token', async () => {
    untyped();

    const { status, location } = await call('/join?token=abc123');

    expect(status).toBe(200);
    expect(location).toBeNull();
  });

  it('keeps an unmatched public page reachable', async () => {
    untyped();

    const { status, location } = await call('/pricing');

    expect(status).toBe(200);
    expect(location).toBeNull();
  });

  it.each(['/login', '/register', '/login?next=%2Fapp'])(
    'sends an untyped session from %s to /setup, not /dashboard',
    async (path) => {
      untyped();

      const { status, location, cookie } = await call(path);

      expect(status).toBe(307);
      expect(location).toBe('http://localhost/setup');
      expect(cookie).toBe('v1');
    },
  );
});

describe('proxy — typed and signed-out sessions are unchanged', () => {
  it('keeps the neutral landing redirect for a typed session on /login', async () => {
    typed(AccountType.STUDENT);

    const { status, location } = await call('/login');

    expect(status).toBe(307);
    expect(location).toBe('http://localhost/dashboard');
  });

  it('keeps the deep link for a typed session on /login?next=', async () => {
    typed(AccountType.STUDENT);

    const { location } = await call('/login?next=%2Fapp%2Fstudy%2Fquiz');

    expect(location).toBe('http://localhost/app/study/quiz');
  });

  it.each([
    ['/app', AccountType.EDUCATOR],
    ['/edu', AccountType.EDUCATOR],
    ['/manage', AccountType.MANAGER],
    ['/dashboard', AccountType.STUDENT],
    ['/setup', AccountType.STUDENT],
  ])('lets a typed session reach %s', async (path, accountType) => {
    typed(accountType);

    const { status, location } = await call(path);

    expect(status).toBe(200);
    expect(location).toBeNull();
  });

  it('keeps the signed-out bounce through /login with next preserved', async () => {
    signedOut();

    const { status, location } = await call('/app/study/quiz?type=open');

    expect(status).toBe(307);
    expect(location).toBe('http://localhost/login?next=%2Fapp%2Fstudy%2Fquiz%3Ftype%3Dopen');
  });

  it('keeps a signed-out /setup behind /login', async () => {
    signedOut();

    const { status, location } = await call('/setup');

    expect(status).toBe(307);
    expect(location).toBe('http://localhost/login?next=%2Fsetup');
  });
});

describe('routeRules — the untyped predicate is per rule, never a catch-all', () => {
  it('/setup opts in and stays auth-only', () => {
    expect(ruleFor('/setup')?.requireAuth).toBe(true);
    expect(ruleFor('/setup')?.allowUntyped).toBe(true);
    expect(ruleFor('/setup')?.allowedAccountTypes).toBeUndefined();
  });

  it.each(['/app', '/edu', '/manage', '/dashboard', '/billing', '/checkout'])(
    '%s does not admit an untyped session',
    (path) => {
      expect(ruleFor(path)?.allowUntyped).toBeUndefined();
    },
  );

  it.each(['/setup/org', '/setup/join', '/setup/classroom'])(
    'removed %s resolves to the same allowUntyped /setup rule',
    (path) => {
      expect(ruleFor(path)?.allowUntyped).toBe(true);
      expect(ruleFor(path)?.matcher.source).toBe(ruleFor('/setup')?.matcher.source);
    },
  );
});
