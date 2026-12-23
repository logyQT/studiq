import type { AccountType } from '@studiq/authz';
import { isPersonalScopeSelected } from '@studiq/server/lib/active-org-cookie';
import { orgService } from '@studiq/server/services/org.service';
import { cookies } from 'next/headers';
import type { Session, User } from '@supabase/supabase-js';
import type { AccountProfile } from '@studiq/server/models/auth.model';
import { cache } from 'react';
import { readAppCaller } from '@/lib/app-caller';
import type { OrgsPayload } from '@/lib/orgs';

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
 * Identity and tenant scope come from `readAppCaller` (verified claims, no
 * `getUser()` round trip, membership-row proof for the active-org cookie, the
 * caller-scoped client under RLS). Any failed or unverifiable read returns no
 * seed so the existing client flow (and the `/auth/me` repair path) stays in
 * charge.
 */
export const readAppBootstrap = cache(async (): Promise<AppBootstrap> => {
  const caller = await readAppCaller();
  if (!caller) return { auth: null, orgs: null, profile: null };

  const initialAuth = {
    user: caller.user,
    session: caller.session,
    claimedAccountType: caller.claimedAccountType,
  };

  try {
    // `withAuth` rejects an untyped session, so neither the org list nor the
    // profile has an answer to seed; the client keeps its fail-closed 401 path.
    if (!caller.ctx) return { auth: initialAuth, orgs: null, profile: null };

    const profile = { fullName: caller.fullName };
    const jar = await cookies();
    const result = await orgService.listOrgs(caller.ctx, isPersonalScopeSelected(jar));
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
