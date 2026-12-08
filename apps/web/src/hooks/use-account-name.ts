'use client';

import { useAuth } from '@/components/providers/AuthProvider';
import { useApiQuery } from '@/hooks/use-api';
import { resolveAccountName } from '@/lib/account-name';
import { accountKeys } from '@/lib/query-keys';
import type { AccountProfile } from '@studiq/server/models/auth.model';

/**
 * The caller's `profiles.full_name`. One query, shared by every consumer (the
 * query key dedupes it), so a rename refetches each surface once.
 */
export function useAccountProfileName(): string | null | undefined {
  const { user } = useAuth();

  const { data } = useApiQuery<AccountProfile>({
    queryKey: accountKeys.profile,
    url: '/api/v1/me/profile',
    enabled: Boolean(user),
  });

  return data?.fullName;
}

/** The account name a surface renders: the profile value, metadata while it loads. */
export function useAccountName(fallback = ''): string {
  const { user } = useAuth();
  const profileName = useAccountProfileName();

  return resolveAccountName({
    profileName,
    metadataName: user?.user_metadata.name,
    email: user?.email,
    fallback,
  });
}
