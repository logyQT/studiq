'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useOrgs } from '@/hooks/use-orgs';
import { apiGet } from '@/lib/api';
import { navPrefetchEntries } from '@/lib/nav-prefetch';

/**
 * 30 s is the window the Next router cache reuses a route payload for, and it
 * keeps repeated hovers over the same link from refetching. The destination page
 * still applies its own `staleTime` on mount, so a visit later than this refetches
 * exactly as it did before.
 */
const PREFETCH_STALE_MS = 30_000;

/**
 * Warms the reads of the dashboard a sidebar link points to, on hover or focus.
 * Returns an intent handler; an href with no mapping issues no request.
 */
export function useNavPrefetch() {
  const queryClient = useQueryClient();
  const { activeOrg, isPending: orgsPending } = useOrgs();
  const canInsights = useEntitlement()('stats.insights');
  const orgId = activeOrg?.id ?? null;

  return useCallback(
    (href: string) => {
      // The dashboards gate their org reads on a settled `['orgs']`; warming
      // before it lands would write the entry under the `null` org key.
      if (orgsPending) return;
      for (const entry of navPrefetchEntries(href, { orgId, insights: canInsights })) {
        void queryClient.prefetchQuery({
          queryKey: entry.queryKey,
          queryFn: () => apiGet(entry.url),
          staleTime: PREFETCH_STALE_MS,
        });
      }
    },
    [queryClient, orgId, orgsPending, canInsights],
  );
}
