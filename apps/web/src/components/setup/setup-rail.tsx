'use client';

import { GraduationCap, LogOut } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { SetupProgress } from '@/components/setup/setup-progress';
import type { SetupProgress as SetupProgressValue } from '@/lib/setup';

interface SetupRailProps {
  status: ReactNode;
  note: string;
  progress: SetupProgressValue | null;
  onSignOut: () => void;
  /** The Done state replaces the progress meter with the chosen role. */
  role?: ReactNode;
}

/**
 * The 380 px paper rail with the cobalt edge: wordmark, progress and the exit.
 * The edge carries the separation from the paper page; the fill stays quiet.
 *
 * DOM order follows the desktop visual order (wordmark, status, sign-out) so a
 * screen reader hears the progress before the exit control. Mobile text order is
 * unchanged by the `order-*` utilities.
 */
export function SetupRail({ status, note, progress, onSignOut, role }: SetupRailProps) {
  const t = useTranslations('Setup.rail');

  return (
    <aside
      aria-label={t('aria')}
      className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b-2 border-primary bg-muted p-4 lg:flex-col lg:flex-nowrap lg:items-stretch lg:gap-7 lg:border-b-0 lg:border-r-2 lg:p-7"
    >
      <div className="order-1 flex items-center gap-2">
        <GraduationCap aria-hidden className="size-5 text-primary" />
        <span className="text-lg font-bold tracking-tight">StudiQ</span>
      </div>

      <div className="order-3 basis-full lg:order-2 lg:mt-10 lg:basis-auto">
        {role ? (
          <div className="flex flex-col gap-3">
            <span
              aria-hidden="true"
              className="grid size-11 place-items-center rounded-full bg-primary/10 text-primary"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-5"
              >
                <path d="M20 6 9 17l-5-5" />
              </svg>
            </span>
            <p className="font-mono text-[11px] uppercase tracking-[0.09em] text-muted-foreground">
              {t('role_label')}
            </p>
            <p className="text-xl font-semibold leading-tight tracking-tight">{role}</p>
            {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <SetupProgress label={status} progress={progress} />
            <p className="hidden max-w-[30ch] text-sm leading-snug text-muted-foreground lg:block">
              {note}
            </p>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onSignOut}
        className="order-2 ml-auto inline-flex min-h-8 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 lg:order-3 lg:ml-0 lg:mt-auto lg:pt-4"
      >
        <LogOut aria-hidden className="size-4" />
        {t('sign_out')}
      </button>
    </aside>
  );
}
