import { type AccountType, isAccountType } from '@studiq/authz';
import { routeRules } from '@studiq/server/config/routes.config';
import { authGuard } from '@studiq/server/guards/auth.guard';
import { roleGuard } from '@studiq/server/guards/role.guard';
import { decideSession, updateSession } from '@studiq/server/lib/supabase/session';
import { type NextRequest, NextResponse } from 'next/server';
import { toSafeInternalPath } from '@/lib/safe-redirect';
import { APP_SURFACE_HEADER, resolveRequestSurface } from '@/lib/surface';

/** The single first-run route: where an authenticated untyped session lands. */
const SETUP_PATH = '/setup';

function preserveCookies(originalResponse: NextResponse, newResponse: NextResponse) {
  originalResponse.cookies.getAll().forEach((cookie) => {
    newResponse.cookies.set(cookie.name, cookie.value);
  });
  return newResponse;
}

/**
 * The JWT's `app_metadata.account_type` is untyped at the Supabase boundary. The
 * same predicate as the server's (`isAccountType`) narrows it, so a missing or
 * unknown value resolves to `null` — the first-class untyped state of ADR-0016
 * §4.2 — instead of a persona.
 *
 * This is **not** an authorization input: the area routes are auth-only, so the
 * proxy never asks what a caller's persona is. The value only decides the
 * untyped gate and a signed-in visitor's `/login` or `/register` redirect.
 */
function resolveAccountType(jwtAccountType: unknown): AccountType | null {
  return isAccountType(jwtAccountType) ? jwtAccountType : null;
}

export async function proxy(request: NextRequest) {
  // API routes authenticate themselves with `withAuth()` (or are declared open
  // in `PUBLIC_API`, routes.config.ts); the proxy never gates `/api/*`.
  if (request.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.next();
  }

  // The root layout reads this server-side to decide whether org branding and
  // an enforced scheme apply. The proxy overwrites any client-supplied value.
  request.headers.set(APP_SURFACE_HEADER, resolveRequestSurface(request.nextUrl.pathname));

  // A navigation's RSC fetch is decided from the cookie; only a document load or
  // a token at expiry pays the Supabase round trip (#1890).
  const decision = await decideSession(request);
  const { user, response: supabaseResponse } =
    decision.mode === 'refresh'
      ? await updateSession(request)
      : {
          user: decision.user,
          response: NextResponse.next({ request: { headers: request.headers } }),
        };
  const path = request.nextUrl.pathname;

  const matchedRule = routeRules.find((rule) => rule.matcher.test(path));

  // 1. If no rule matches, let the request pass through (public route)
  if (!matchedRule) {
    return supabaseResponse;
  }

  const accountType = resolveAccountType(user?.app_metadata.account_type);

  // 2. Handle "Redirect if Authenticated" (e.g., /login -> /dashboard)
  if (user) {
    // A signed-in user opening `/login?next=<path>` (a reload, a retry, or a
    // back-navigation after logging in) must land on the deep link, not the
    // landing page — otherwise the `?next=` target is silently dropped (#458).
    const safeNext = toSafeInternalPath(request.nextUrl.searchParams.get('next'), request.url);

    if (matchedRule.redirectIfAuthenticated) {
      // An untyped session has no landing page to return to: setup is the only
      // product route it can reach (ADR-0016 §4.2).
      const target = accountType ? (safeNext ?? matchedRule.redirectIfAuthenticated) : SETUP_PATH;
      return preserveCookies(supabaseResponse, NextResponse.redirect(new URL(target, request.url)));
    }
  }

  // 3. Handle Authentication Requirement
  if (matchedRule.requireAuth && !authGuard(user)) {
    const loginUrl = new URL('/login', request.url);
    // Keep the query string: a signed-out `/app/study/quiz?type=open` must
    // come back to that exact URL after login. Re-validated by
    // `toSafeInternalPath` on the way in and on the login page.
    loginUrl.searchParams.set('next', `${path}${request.nextUrl.search}`);
    return preserveCookies(supabaseResponse, NextResponse.redirect(loginUrl));
  }

  // 4. Untyped gate — an authenticated session with no claim reaches only the
  // rules that opt in (`allowUntyped`, today `/setup`). Unmatched public pages
  // and `/join` never get here, so they keep passing unchanged.
  if (user && !accountType && !matchedRule.allowUntyped) {
    return preserveCookies(
      supabaseResponse,
      NextResponse.redirect(new URL(SETUP_PATH, request.url)),
    );
  }

  // 5. Handle an account-type rule. No current UI rule declares one (the
  // onboarding persona exceptions left with their routes); the branch stays
  // inert unless a rule opts in.
  if (matchedRule.allowedAccountTypes && matchedRule.allowedAccountTypes.length > 0) {
    if (!roleGuard(accountType, matchedRule.allowedAccountTypes)) {
      // The neutral landing resolves the area from the active org's permissions;
      // a persona-shaped fallback here would be a second authority source.
      const fallbackUrl = new URL('/dashboard', request.url);
      return preserveCookies(supabaseResponse, NextResponse.redirect(fallbackUrl));
    }
  }

  // 6. If all checks pass, proceed
  return supabaseResponse;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
