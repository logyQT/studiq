'use client';

import { useRouter } from 'next/navigation';
import { useLayoutEffect } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { isInstalledApp } from '@/lib/installed-app';

/**
 * Sends an installed launch to the neutral landing, which resolves the area and
 * any resumable route. The landing renders the marketing page for one frame
 * first; that flash is a known limitation, and it is cheaper than a cookie or
 * server render that guesses install identity.
 */
export function InstalledLaunch() {
  const router = useRouter();
  const { user, isLoading } = useAuth();

  useLayoutEffect(() => {
    if (isLoading || !user || !isInstalledApp()) return;
    router.replace('/dashboard');
  }, [isLoading, user, router]);

  return null;
}
