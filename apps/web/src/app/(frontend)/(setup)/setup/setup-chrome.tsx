'use client';

import { usePathname } from 'next/navigation';
import { SetupHeader } from '@/app/(frontend)/(setup)/setup/setup-header';

/**
 * The first-run shell owns its full viewport at `/setup`; the legacy setup
 * subroutes keep the small header and centred column they shipped with until
 * slice 8 deletes them.
 */
export function SetupChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  if (pathname === '/setup' || pathname === '/setup/') return children;

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <SetupHeader />
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="min-h-[400px] w-full max-w-5xl">{children}</div>
      </main>
    </div>
  );
}
