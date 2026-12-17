'use client';

import { Popover, PopoverContent, PopoverTrigger } from '@studiq/ui';
import { CircleHelp } from 'lucide-react';
import { useState } from 'react';
import { FOCUS_RING } from '@/components/shared/focus-ring';
import {
  STAGING_BANNER_MAX_AGE_SECONDS,
  STAGING_BANNER_NEVER_MAX_AGE_SECONDS,
  serializeStagingBannerCookie,
} from '@/components/layout/staging-banner.constants';
import { cn } from '@/lib/utils';

const ACTION = cn(
  'inline-flex h-7 items-center rounded-control px-2.5 text-xs font-medium transition-colors',
  FOCUS_RING,
);

/**
 * A full-width top bar in normal flow, so it pushes the app down instead of
 * covering controls. "Dismiss" sets an hour-long cookie and renders the banner
 * again after it expires; "Never show again" keeps the cookie for the longest
 * lifetime a browser accepts.
 */
export function StagingBanner({ initiallyDismissed }: { initiallyDismissed: boolean }) {
  const [dismissed, setDismissed] = useState(initiallyDismissed);

  if (dismissed) return null;

  function hide(maxAge: number) {
    document.cookie = serializeStagingBannerCookie(maxAge, window.location.protocol === 'https:');
    setDismissed(true);
  }

  return (
    <aside
      aria-label="Staging environment notice"
      className="border-b border-warning/25 bg-warning/[0.07] text-foreground"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-1.5 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-mono text-xs font-medium tracking-[0.08em] text-warning uppercase">
            Notice - Staging environment
          </span>
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label="About this staging environment"
                className={cn(
                  FOCUS_RING,
                  'inline-flex size-7 shrink-0 items-center justify-center rounded-control text-warning transition-colors hover:bg-warning/10',
                )}
              >
                <CircleHelp aria-hidden className="size-3.5" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="bottom"
              align="start"
              sideOffset={8}
              aria-label="Staging environment information"
              className="w-80 max-w-[calc(100vw-2rem)] p-4"
            >
              <p className="font-mono text-[11px] font-medium tracking-[0.08em] text-warning uppercase">
                Notice
              </p>
              <p className="mt-1.5 text-sm font-semibold text-foreground">
                This is not the real StudiQ app.
              </p>
              <ul className="mt-3 space-y-2 text-xs leading-relaxed text-muted-foreground">
                <li className="flex gap-2">
                  <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-warning" />
                  <span>
                    Products and plans shown here are not for sale. No payment is collected.
                  </span>
                </li>
                <li className="flex gap-2">
                  <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-warning" />
                  <span>
                    This environment is for testing only. Do not rely on it for real study or work.
                  </span>
                </li>
                <li className="flex gap-2">
                  <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-warning" />
                  <span>Features can change or break without notice, and data can be reset.</span>
                </li>
              </ul>
            </PopoverContent>
          </Popover>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => hide(STAGING_BANNER_MAX_AGE_SECONDS)}
            className={cn(
              ACTION,
              'border border-input bg-background text-foreground hover:bg-secondary',
            )}
          >
            Dismiss for 1 hour
          </button>
          <button
            type="button"
            onClick={() => hide(STAGING_BANNER_NEVER_MAX_AGE_SECONDS)}
            className={cn(
              ACTION,
              'text-muted-foreground hover:bg-warning/10 hover:text-foreground',
            )}
          >
            Never show again
          </button>
        </div>
      </div>
    </aside>
  );
}
