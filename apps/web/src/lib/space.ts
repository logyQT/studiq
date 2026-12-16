import { ACTIVE_ORG_COOKIE, isPersonalScopeSelected } from '@studiq/server/lib/active-org-cookie';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createClient } from '@studiq/server/lib/supabase/server';
import { notFound } from 'next/navigation';
import { cookies } from 'next/headers';
import { cache } from 'react';
import type { Space } from '@/lib/nav-manifest';

/**
 * The caller's space, read once per request from the caller's session.
 *
 * The selected personal workspace is the caller's own answer, so it beats a
 * membership: a member who chose it has no organization surface to act on and
 * must not see one. An active organization still wins, because `withAuth` serves
 * that request in the organization — the shell agrees with the request it renders
 * instead of contradicting it. Five routes outside the scope switch set the
 * active-org cookie on a create or a join, so the mixed state is reachable.
 *
 * The membership read carries no user filter on purpose: the `org_members`
 * SELECT policy exposes the caller's own row, and same-org rows only to a caller
 * holding one of the roster capabilities. Both branches need a membership, so a
 * non-empty answer proves one and needs no `getUser()` round trip. A caller with
 * no membership reads zero rows.
 *
 * Fail closed: an unreadable answer is `personal`, so a shared-space surface is
 * hidden and 404 rather than shown on a claim the server could not prove.
 */
export const readSpace = cache(async (): Promise<Space> => {
  const jar = await cookies();
  if (isPersonalScopeSelected(jar) && !jar.get(ACTIVE_ORG_COOKIE)) return 'personal';

  const supabase = await createClient();
  const { data, error } = await supabase.from('org_members').select('organization_id').limit(1);

  if (error) return 'personal';
  return dbRows(data).length > 0 ? 'shared' : 'personal';
});

/**
 * The segment guard of a shared-space surface. A personal caller gets a 404 on
 * the surface's own URL, so the hidden entry has no reachable page behind it.
 */
export async function requireSharedSpace(): Promise<void> {
  if ((await readSpace()) === 'personal') notFound();
}
