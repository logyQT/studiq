'use client';

import { X } from 'lucide-react';
import { useState } from 'react';
import {
  STAGING_BANNER_COOKIE,
  STAGING_BANNER_MAX_AGE_SECONDS,
} from '@/components/layout/staging-banner.constants';

/**
 * A full-width top bar in normal flow, so it pushes the app down instead of
 * covering controls. Dismissing it sets an hour-long cookie; the next request
 * after that renders it again.
 */
export function StagingBanner({ initiallyDismissed }: { initiallyDismissed: boolean }) {
  const [dismissed, setDismissed] = useState(initiallyDismissed);

  if (dismissed) return null;

  function dismiss() {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${STAGING_BANNER_COOKIE}=1; Max-Age=${STAGING_BANNER_MAX_AGE_SECONDS}; Path=/; SameSite=Lax${secure}`;
    setDismissed(true);
  }

  return (
    <div className="relative flex h-8 items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-10 text-[11px] font-semibold tracking-wide text-amber-700 uppercase dark:text-amber-300">
      <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
      <span>Staging environment</span>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss staging banner"
        className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 transition-colors hover:bg-amber-500/15 focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-none"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
