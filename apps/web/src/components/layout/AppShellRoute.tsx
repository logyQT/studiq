'use client';

import { usePathname } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { OnboardingRedirect } from '@/components/layout/onboarding-redirect';
import type { DashboardArea } from '@/lib/dashboard-home';
import type { Space } from '@/lib/nav-manifest';

/**
 * The client edge of an area layout. The layout is a server component that reads
 * the caller's space before the first paint; the pathname-dependent parts of the
 * shell (`usePathname`'s full-width route and the onboarding guard) stay here.
 */
export function AppShellRoute({
  area,
  space,
  fullWidthRoutes = [],
  onboardingRedirect,
  children,
}: {
  area: DashboardArea;
  space: Space;
  fullWidthRoutes?: readonly string[];
  /** Where a memberless staff account is sent, for the areas that ask that question. */
  onboardingRedirect?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const fullWidth = fullWidthRoutes.some((route) => pathname === route);

  return (
    <>
      {onboardingRedirect ? <OnboardingRedirect to={onboardingRedirect} /> : null}
      <AppShell area={area} space={space} fullWidth={fullWidth}>
        {children}
      </AppShell>
    </>
  );
}
