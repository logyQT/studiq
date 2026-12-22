import { type AccountType, type RequestContext } from '@studiq/authz';
import { ACTIVE_ORG_COOKIE, isPersonalScopeSelected } from '@studiq/server/lib/active-org-cookie';
import { normalizeOrgId } from '@studiq/server/lib/org-id';
import { dbNested } from '@studiq/server/lib/supabase/rows';
import { createClient } from '@studiq/server/lib/supabase/server';
import { orgService } from '@studiq/server/services/org.service';
import { cookies } from 'next/headers';
import type { Session, User } from '@supabase/supabase-js';
import type { AccountProfile } from '@studiq/server/models/auth.model';
import { cache } from 'react';
import { readVerifiedAuth } from '@/lib/auth-server';
import type { OrgsPayload } from '@/lib/orgs';
import { isRecord } from '@/lib/unknown-value';

export interface AppBootstrap {
  auth: {
    user: User;
    session: Session;
    claimedAccountType: AccountType | null;
  } | null;
  orgs: OrgsPayload | null;
  profile: AccountProfile | null;
}

/**
 * Resolve the verified caller and membership list for the app surface on the
 * server, so the shell paints without the client `/auth/me` -> `/me/orgs`
 * waterfall.
 *
 * The rules match `withAuth` and `/auth/me`: identity comes from verified token
 * claims, no `getUser()` round trip runs, the active-org cookie becomes tenant
 * scope only with a matching `org_members` row, and the caller-scoped client
 * reads every row under RLS. Any failed or unverifiable read returns no seed so
 * the existing client flow (and the `/auth/me` repair path) stays in charge.
 */
export const readAppBootstrap = cache(async (): Promise<AppBootstrap> => {
  try {
    const supabase = await createClient();
    const auth = await readVerifiedAuth(supabase);
    if (!auth.user || !auth.session || !auth.claims)
      return { auth: null, orgs: null, profile: null };

    // Identity facts for the context come from the verified token claims; the
    // row overlay on `auth.user` is display metadata, not a claim.
    const rawUserId: unknown = auth.claims.sub;
    if (typeof rawUserId !== 'string' || rawUserId.length === 0) {
      return { auth: null, orgs: null, profile: null };
    }

    const initialAuth = {
      user: auth.user,
      session: auth.session,
      claimedAccountType: auth.claimedAccountType,
    };

    // `withAuth` rejects an untyped session, so neither the org list nor the
    // profile has an answer to seed; the client keeps its fail-closed 401 path.
    if (!auth.claimedAccountType) return { auth: initialAuth, orgs: null, profile: null };

    const profile = { fullName: auth.fullName };

    const jar = await cookies();
    const rawCookieOrgId = jar.get(ACTIVE_ORG_COOKIE)?.value ?? null;
    const cookieOrgId = rawCookieOrgId ? normalizeOrgId(rawCookieOrgId) : null;

    let activeOrgId: string | null = null;
    let orgRoleId: string | null = null;
    if (cookieOrgId) {
      const { data, error } = await supabase
        .from('org_members')
        .select('org_role_id')
        .eq('organization_id', cookieOrgId)
        .eq('user_id', rawUserId)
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
      userId: rawUserId,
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

    const result = await orgService.listOrgs(ctx, isPersonalScopeSelected(jar));
    if (!result.success) return { auth: initialAuth, orgs: null, profile };

    return {
      auth: initialAuth,
      orgs: {
        activeScope: result.data.activeScope,
        orgs: result.data.orgs,
      },
      profile,
    };
  } catch {
    return { auth: null, orgs: null, profile: null };
  }
});
