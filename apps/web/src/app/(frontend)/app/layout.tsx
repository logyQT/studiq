'use client';

import { usePathname } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';

const FULL_WIDTH_ROUTES = ['/app/ai'];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const fullWidth = FULL_WIDTH_ROUTES.some((route) => pathname === route);

  return (
    <AppShell area="/app" fullWidth={fullWidth}>
      {children}
    </AppShell>
  );
}
