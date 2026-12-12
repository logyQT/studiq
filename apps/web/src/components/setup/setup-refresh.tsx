'use client';

import { Loader2, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useFocusOnMount } from '@/hooks/use-focus-on-mount';

interface SetupRefreshProps {
  isRefreshing: boolean;
  failed: boolean;
  onRefresh: () => void;
  onSignOut: () => void;
}

/**
 * The state a stale session reaches: the row names a persona the token does not
 * carry, so the shell offers the one repair and the way out instead of a step
 * (ADR-0016 §4.3). No type card and no action is painted from the row.
 */
export function SetupRefresh({ isRefreshing, failed, onRefresh, onSignOut }: SetupRefreshProps) {
  const t = useTranslations('Setup.refresh');
  const headingRef = useFocusOnMount();

  return (
    <div className="flex flex-col items-start gap-5">
      <span
        aria-hidden="true"
        className="grid size-11 place-items-center rounded-full bg-primary/10 text-primary"
      >
        <RefreshCw className="size-5" />
      </span>
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="max-w-[22ch] text-3xl font-semibold leading-[1.08] tracking-tight text-balance outline-none lg:text-[2.75rem]"
      >
        {t('title')}
      </h1>
      <p className="max-w-[54ch] text-base leading-relaxed text-muted-foreground">{t('body')}</p>
      {failed ? (
        <p role="alert" className="max-w-[54ch] text-sm leading-relaxed text-destructive">
          {t('error')}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded bg-primary px-5 text-[0.9375rem] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isRefreshing ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
          {t('action')}
        </button>
        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex min-h-11 items-center justify-center rounded border border-input px-5 text-[0.9375rem] font-semibold transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {t('sign_out')}
        </button>
      </div>
    </div>
  );
}
