'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useOrgs } from '@/hooks/use-orgs';
import { isRecordablePath } from '@/lib/launch-target';
import { writeLastRoute } from '@/lib/last-route';

/**
 * A fast navigation mounts and unmounts a path in a few frames. Waiting for the
 * route to settle keeps one write per visit instead of one per frame, and a
 * cancelled navigation writes nothing.
 */
const WRITE_DELAY_MS = 300;

/**
 * Remembers the last stable route for resume-on-launch. It renders nothing.
 *
 * `window.location.search` is read inside the effect rather than through
 * `useSearchParams()`, so the provider does not add a Suspense boundary to every
 * page. A path that is not a stable area resource is never written, and neither
 * is `/dashboard` itself.
 */
export function LastRouteRecorder() {
  const pathname = usePathname();
  const { user } = useAuth();
  const { activeOrg } = useOrgs();
  const userId = user?.id ?? null;
  const orgId = activeOrg?.id ?? null;

  useEffect(() => {
    if (!userId) return undefined;

    const path = `${pathname}${window.location.search}`;
    if (!isRecordablePath(path)) return undefined;

    const timer = window.setTimeout(() => {
      writeLastRoute(userId, { path, orgId, at: Date.now() });
    }, WRITE_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [pathname, userId, orgId]);

  return null;
}
