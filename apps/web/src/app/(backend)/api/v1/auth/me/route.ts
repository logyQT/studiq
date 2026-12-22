import { withPublicTracing } from '@studiq/server/lib/with-public-tracing';
import { createServerClient } from '@supabase/ssr';
import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import { type NextRequest, NextResponse } from 'next/server';
import { readClaimedAccountType } from '@/lib/auth-claim';
import { isRecord } from '@/lib/unknown-value';

const ANONYMOUS = { user: null, session: null, claimedAccountType: null };

/**
 * The verified access-token payload, or `null` when the token cannot be
 * verified.
 *
 * `getClaims()` checks the signature locally against the cached JWKS for an
 * asymmetric key, so a valid session costs no `/auth/v1/user` round trip. A
 * failed read is no proof of the caller: the route answers the anonymous
 * envelope with `200`, never a 500, so the shell can repair by refreshing.
 */
async function readVerifiedClaims(supabase: SupabaseClient, accessToken: string): Promise<unknown> {
  try {
    const { data, error } = await supabase.auth.getClaims(accessToken);
    if (error) return null;
    return data?.claims ?? null;
  } catch {
    return null;
  }
}

/**
 * A plain copy of the user carried in the session cookie.
 *
 * The cookie is not proof of the caller — the verified claims are — but its
 * stored user carries display fields the claims do not (`created_at`, etc.).
 * `getSession()` wraps that record in auth-js's server warning proxy; copying
 * its descriptors reads the values without touching the proxy's `get` trap.
 */
function readStoredUser(session: Session): User | null {
  const raw: unknown = session.user;
  if (!isRecord(raw)) return null;
  const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(raw));
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- descriptor copy of the Supabase user record; the id is checked against the verified claims
  return copy as unknown as User;
}

/**
 * The user fields the app reads, bound to the verified token claims.
 *
 * The `id` and persona (`app_metadata.account_type`) come from the verified
 * token; the stored session user supplies the display-only extras. A stored
 * user that names a different subject is refused, so a stale or forged cookie
 * never turns into another caller's identity.
 */
function verifiedUser(claims: unknown, stored: User | null): User | null {
  if (!isRecord(claims)) return null;
  const id = claims.sub;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (stored && stored.id !== id) return null;

  const appMetadata = isRecord(claims.app_metadata)
    ? claims.app_metadata
    : (stored?.app_metadata ?? {});
  const userMetadata =
    stored?.user_metadata ?? (isRecord(claims.user_metadata) ? claims.user_metadata : {});
  return {
    ...(stored ?? {}),
    id,
    aud: typeof claims.aud === 'string' ? claims.aud : (stored?.aud ?? ''),
    role: typeof claims.role === 'string' ? claims.role : stored?.role,
    email: typeof claims.email === 'string' ? claims.email : stored?.email,
    phone: typeof claims.phone === 'string' ? claims.phone : stored?.phone,
    app_metadata: appMetadata,
    user_metadata: userMetadata,
    is_anonymous:
      typeof claims.is_anonymous === 'boolean' ? claims.is_anonymous : stored?.is_anonymous,
    created_at: stored?.created_at ?? '',
  };
}

/** The stored session, or `null` when it cannot be read. */
async function readSession(supabase: SupabaseClient): Promise<Session | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  return withPublicTracing(req, async () => {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return req.cookies.getAll();
          },
          setAll() {
            // Token refresh handled by middleware — no writes needed here
          },
        },
      },
    );

    const session = await readSession(supabase);

    if (!session) {
      return NextResponse.json({ success: true, data: ANONYMOUS });
    }

    const stored = readStoredUser(session);
    const claims = await readVerifiedClaims(supabase, session.access_token);
    const user = verifiedUser(claims, stored);
    if (!user) {
      return NextResponse.json({ success: true, data: ANONYMOUS });
    }

    return NextResponse.json({
      success: true,
      data: {
        user,
        session: { ...session, user },
        claimedAccountType: readClaimedAccountType(claims),
      },
    });
  });
}
