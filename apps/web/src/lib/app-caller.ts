import type { AccountType, RequestContext } from '@studiq/authz';
import { ACTIVE_ORG_COOKIE } from '@studiq/server/lib/active-org-cookie';
import { normalizeOrgId } from '@studiq/server/lib/org-id';
import { dbNested } from '@studiq/server/lib/supabase/rows';
import { createClient } from '@studiq/server/lib/supabase/server';
import type { Session, User } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { readVerifiedAuth } from '@/lib/auth-server';
import { isRecord } from '@/lib/unknown-value';

/** The verified caller whose session and claims the app surface resolved. */
export interface AppCaller {
  user: User;
  session: Session;
  claims: Record<string, unknown>;
  /** The verified persona claim; `null` for an untyped session. */
  claimedAccountType: AccountType | null;
  /** The caller's own `profiles.full_name`, when the profile row read succeeded. */
  fullName: string | null;
  /** The verified subject (`claims.sub`) that user-scoped reads key on. */
  userId: string;
  /** The request scope with the membership-proved active org; `null` when untyped. */
  ctx: RequestContext | null;
}

/**
 * Resolve the verified caller and request context once per request for the app
 * surface.
 *
 * The rules match `withAuth` and slice 4's bootstrap: identity comes from
 * verified token claims (no `getUser()` round trip), the `active_org_id` cookie
 * becomes tenant scope only with a matching `org_members` row, and every read
 * uses the caller-scoped client under RLS. Any failed or unverifiable read
 * returns `null`.
 */
export const readAppCaller = cache(async (): Promise<AppCaller | null> => {
  try {
    const supabase = await createClient();
    const auth = await readVerifiedAuth(supabase);
    if (!auth.user || !auth.session || !auth.claims) return null;

    const rawUserId: unknown = auth.claims.sub;
    if (typeof rawUserId !== 'string' || rawUserId.length === 0) return null;
    const userId = rawUserId;

    if (!auth.claimedAccountType) {
      return {
        user: auth.user,
        session: auth.session,
        claims: auth.claims,
        claimedAccountType: null,
        fullName: auth.fullName,
        userId,
        ctx: null,
      };
    }

    const jar = await cookies();
    const rawCookieOrgId = jar.get(ACTIVE_ORG_COOKIE)?.value;
    const cookieOrgId = rawCookieOrgId ? normalizeOrgId(rawCookieOrgId) : null;

    let activeOrgId: string | null = null;
    let orgRoleId: string | null = null;
    if (cookieOrgId) {
      const { data, error } = await supabase
        .from('org_members')
        .select('org_role_id')
        .eq('organization_id', cookieOrgId)
        .eq('user_id', userId)
        .maybeSingle();
      const membership = error ? null : dbNested(data);
      if (membership) {
        activeOrgId = cookieOrgId;
        orgRoleId = membership.org_role_id;
      }
    }

    const appMetadata: unknown = auth.claims.app_metadata;
    const metadata = isRecord(appMetadata) ? appMetadata : null;
    const ctx: RequestContext = {
      traceId: '',
      userId,
      accountType: auth.claimedAccountType,
      orgRoleId,
      activeOrgId,
      url: '',
      method: 'GET',
      groupIds: [],
      groupRoles: {},
      permissionScopes: {},
      byokEnabled: metadata?.ai_byok === true,
    };

    return {
      user: auth.user,
      session: auth.session,
      claims: auth.claims,
      claimedAccountType: auth.claimedAccountType,
      fullName: auth.fullName,
      userId,
      ctx,
    };
  } catch {
    return null;
  }
});
