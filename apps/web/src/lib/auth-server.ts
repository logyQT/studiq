import { type AccountType, isAccountType } from '@studiq/authz';
import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import { readClaimedAccountType } from '@/lib/auth-claim';
import { isRecord, readStringField } from '@/lib/unknown-value';

export interface VerifiedAuth {
  user: User | null;
  session: Session | null;
  claimedAccountType: AccountType | null;
  /** The verified token payload, or `null` when the token could not be verified. */
  claims: Record<string, unknown> | null;
  /** The caller's own `profiles.full_name`, read beside the row persona. */
  fullName: string | null;
}

const ANONYMOUS: VerifiedAuth = {
  user: null,
  session: null,
  claimedAccountType: null,
  claims: null,
  fullName: null,
};

/**
 * The verified access-token payload, or `null` when the token cannot be
 * verified.
 *
 * `getClaims()` checks the signature locally against the cached JWKS for an
 * asymmetric key, so a valid session costs no `/auth/v1/user` round trip. A
 * failed read is no proof of the caller: callers fall back to the repair
 * envelope with `200`, never a 500, so the shell can repair by refreshing.
 */
async function readVerifiedClaims(
  supabase: SupabaseClient,
  accessToken: string,
): Promise<Record<string, unknown> | null> {
  try {
    const { data, error } = await supabase.auth.getClaims(accessToken);
    if (error) return null;
    const claims: unknown = data?.claims;
    return isRecord(claims) ? claims : null;
  } catch {
    return null;
  }
}

/**
 * The fresh row persona from `profiles.account_type` and the caller's own
 * `profiles.full_name`.
 *
 * The caller-scoped client reads its own row under the "Own or same-org profile
 * read" policy, so this costs no `/auth/v1/user` round trip. A failed or
 * missing read leaves the verified claim persona in place and no name.
 */
async function readProfileRow(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ accountType: AccountType | null; fullName: string | null }> {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('account_type, full_name')
      .eq('id', userId)
      .maybeSingle();
    if (error) return { accountType: null, fullName: null };
    const accountType = readStringField(data, 'account_type');
    const fullName = readStringField(data, 'full_name');
    return {
      accountType: isAccountType(accountType) ? accountType : null,
      fullName: typeof fullName === 'string' ? fullName : null,
    };
  } catch {
    return { accountType: null, fullName: null };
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
 * Identity and persona come from the verified token and the fresh profile row;
 * the stored session user supplies display-only extras when its subject matches
 * the verified `sub`. A stored user that names another subject is ignored, so a
 * stale or forged cookie never turns into another caller's identity.
 */
function verifiedUser(
  claims: Record<string, unknown>,
  stored: User | null,
  rowAccountType: AccountType | null,
): User | null {
  const id = claims.sub;
  if (typeof id !== 'string' || id.length === 0) return null;

  const storedMatch = stored?.id === id ? stored : null;
  const claimAppMetadata = isRecord(claims.app_metadata) ? claims.app_metadata : {};
  const appMetadata = rowAccountType
    ? { ...claimAppMetadata, account_type: rowAccountType }
    : claimAppMetadata;
  const userMetadata = isRecord(claims.user_metadata) ? claims.user_metadata : {};
  return {
    ...(storedMatch ?? {}),
    id,
    aud: typeof claims.aud === 'string' ? claims.aud : '',
    role: typeof claims.role === 'string' ? claims.role : '',
    email: typeof claims.email === 'string' ? claims.email : undefined,
    phone: typeof claims.phone === 'string' ? claims.phone : undefined,
    app_metadata: appMetadata,
    user_metadata: userMetadata,
    is_anonymous: typeof claims.is_anonymous === 'boolean' ? claims.is_anonymous : false,
    created_at: storedMatch?.created_at ?? '',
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

/**
 * Resolve the stored session with its verified claims. The caller's identity is
 * the verified `claims.sub`; the stored session user only supplies display
 * fields. An unverifiable token falls back to the stored user with a null
 * claim, or the anonymous envelope when there is no session.
 */
export async function readVerifiedAuth(supabase: SupabaseClient): Promise<VerifiedAuth> {
  const session = await readSession(supabase);
  if (!session) return ANONYMOUS;

  const stored = readStoredUser(session);
  const claims = await readVerifiedClaims(supabase, session.access_token);
  const subject = claims && typeof claims.sub === 'string' ? claims.sub : null;
  if (!claims || !subject) {
    return { user: stored, session, claimedAccountType: null, claims: null, fullName: null };
  }

  const row = await readProfileRow(supabase, subject);
  const user = verifiedUser(claims, stored, row.accountType);
  if (!user) {
    return { user: stored, session, claimedAccountType: null, claims, fullName: row.fullName };
  }

  return {
    user,
    session,
    claimedAccountType: readClaimedAccountType(claims),
    claims,
    fullName: row.fullName,
  };
}
