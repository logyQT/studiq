'use client';

import { GraduationCap } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/components/providers/AuthProvider';
import { BackLink } from '@/components/shared/back-link';
import { useOrgs } from '@/hooks/use-orgs';
import { resolveSetupGate } from '@/lib/onboarding';

const BACK_CLASS =
  'rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

/**
 * Static brand + the one contextual escape link for the first-run setup pages.
 *
 * The brand is deliberately not a link: the Navbar brand goes to `/`, which is
 * a surprise inside an onboarding flow. The link rules:
 * - already onboarded (settled, >0 orgs) → the account dashboard;
 * - onboarded sub-page (`/setup/join`, `/setup/classroom`) → back to the chooser;
 * - freshly onboarded chooser, or a manager (whose only setup page is
 *   `/setup/org`) → no link, because it would bounce straight back.
 *
 * The chooser state names no label, so `Common.common_back` supplies the
 * `Back` / `Wróć` this header has always shown.
 */
export function SetupHeader() {
  const t = useTranslations('SetupPage');
  const pathname = usePathname();
  const { user } = useAuth();
  const { orgs, isPending, isFetching } = useOrgs();

  const gate = resolveSetupGate({ orgsCount: orgs.length, isPending, isFetching });
  const onChooser = pathname === '/setup';
  // `app_metadata` is an untyped Supabase map; `account_type` must be narrowed.
  const rawAccountType: unknown = user?.app_metadata.account_type;
  const accountType = typeof rawAccountType === 'string' ? rawAccountType : undefined;

  const back: { href: string; label?: string } | null =
    gate === 'dashboard'
      ? { href: '/dashboard', label: t('back_to_dashboard') }
      : !onChooser && accountType !== 'manager'
        ? { href: '/setup' }
        : null;

  return (
    <header className="flex items-center justify-between gap-4 border-b px-4 py-4 sm:px-6">
      <div className="flex items-center gap-2">
        <GraduationCap aria-hidden className="size-5 text-primary" />
        <span className="text-lg font-bold tracking-tight">StudiQ</span>
      </div>
      {back && <BackLink href={back.href} label={back.label} className={BACK_CLASS} />}
    </header>
  );
}
