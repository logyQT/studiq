'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { useOrgs } from '@/hooks/use-orgs';

export default function ManageLayout({ children }: { children: React.ReactNode }) {
  const { needsOnboarding } = useOrgs();
  const router = useRouter();

  useEffect(() => {
    if (needsOnboarding) {
      router.replace('/setup/org');
    }
  }, [needsOnboarding, router]);

  return <AppShell area="/manage">{children}</AppShell>;
}
