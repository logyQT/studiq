'use client';

import { useParams, usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useOrgs } from '@/hooks/use-orgs';
import { isInstalledApp } from '@/lib/installed-app';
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
 * `useOrgs` is a query *and* mutation hook, so mounting it everywhere would add
 * `/me/orgs` to every marketing page and could switch an org from `/`. The
 * feature only ever runs in the installed app, so the inner recorder mounts
 * only there.
 */
export function LastRouteRecorder() {
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    setInstalled(isInstalledApp());
  }, []);

  return installed ? <RouteRecorder /> : null;
}

function RouteRecorder() {
  const pathname = usePathname();
  const params = useParams();
  const { user } = useAuth();
  const { activeOrg } = useOrgs();
  const userId = user?.id ?? null;
  const orgId = activeOrg?.id ?? null;

  // A catch-all param is an array, and every catch-all route here calls
  // `notFound()`. Storing one would reopen the 404 page on every launch.
  const matchedCatchAll = Object.values(params).some(Array.isArray);

  useEffect(() => {
    if (!userId || matchedCatchAll) return undefined;

    const path = `${pathname}${window.location.search}`;
    if (!isRecordablePath(path)) return undefined;

    const timer = window.setTimeout(() => {
      writeLastRoute(userId, { path, orgId, at: Date.now() });
    }, WRITE_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [pathname, userId, orgId, matchedCatchAll]);

  return null;
}
