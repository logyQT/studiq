'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AccountProfile } from '@studiq/server/models/auth.model';
import { useState } from 'react';
import type { OrgsPayload } from '@/lib/orgs';
import { accountKeys } from '@/lib/query-keys';
import { shouldRetryQuery } from '@/lib/query-retry';

export function QueryProvider({
  children,
  initialOrgs,
  initialProfile,
}: {
  children: React.ReactNode;
  /** Server-resolved membership list for the app surface; absent on public routes. */
  initialOrgs?: OrgsPayload | null;
  /** Server-resolved caller name for the app surface; absent on public routes. */
  initialProfile?: AccountProfile | null;
}) {
  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          // A 4xx is terminal (a bad filter will not become a 200 by asking again); network
          // and 5xx failures retry. Same policy as the admin app.
          retry: shouldRetryQuery,
          refetchOnWindowFocus: true,
        },
      },
    });
    if (initialOrgs) client.setQueryData(['orgs'], initialOrgs);
    if (initialProfile) client.setQueryData(accountKeys.profile, initialProfile);
    return client;
  });

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
