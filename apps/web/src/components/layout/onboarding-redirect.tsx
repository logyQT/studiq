'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useOrgs } from '@/hooks/use-orgs';

/** Sends a memberless staff account to its area's setup screen once the list settles. */
export function OnboardingRedirect({ to }: { to: string }) {
  const { needsOnboarding } = useOrgs();
  const router = useRouter();

  useEffect(() => {
    if (needsOnboarding) {
      router.replace(to);
    }
  }, [needsOnboarding, router, to]);

  return null;
}
