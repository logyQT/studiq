'use client';

import {
  useTheme,
  ThemeProvider as NextThemesProvider,
  type ThemeProviderProps,
} from 'next-themes';
import { useLayoutEffect, useRef } from 'react';
import type { BrandScheme } from '@studiq/palette';
import { useBranding } from '@/hooks/use-branding';

/**
 * Applies the member's saved theme immediately when an organization scheme
 * lock (fixed light/dark or system) stops applying, before the next paint.
 * next-themes owns the steady state; this avoids a stale forced class on the
 * first public page after an app session.
 */
function RestoreStoredTheme({ scheme }: { scheme: BrandScheme }) {
  const { setTheme } = useTheme();
  const wasLocked = useRef(scheme !== 'user');

  useLayoutEffect(() => {
    const previous = wasLocked.current;
    const locked = scheme !== 'user';
    wasLocked.current = locked;
    if (!previous || locked) return;

    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem('theme');
    } catch {
      // Storage can be unavailable; the default system scheme still applies.
    }
    const next = stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
    setTheme(next);

    const root = document.documentElement;
    const dark =
      next === 'dark' ||
      (next === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    root.classList.toggle('dark', dark);
    root.classList.toggle('light', !dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
  }, [scheme, setTheme]);

  return null;
}

/**
 * Theme provider wrapped by the org branding rules. A fixed `light` or `dark`
 * scheme becomes `forcedTheme`; a fixed `system` scheme switches to its own
 * storage key so the blocking script follows the OS instead of the member's
 * saved choice. `user` leaves the normal `theme` key alone.
 */
export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  const { scheme } = useBranding();
  const forcedTheme = scheme === 'light' || scheme === 'dark' ? scheme : undefined;
  const storageKey = scheme === 'system' ? 'studiq-brand-system' : 'theme';
  const scriptProps =
    typeof window === 'undefined' ? undefined : { type: 'application/json' as const };

  return (
    <NextThemesProvider
      scriptProps={scriptProps}
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      forcedTheme={forcedTheme}
      storageKey={storageKey}
      {...props}
    >
      <RestoreStoredTheme scheme={scheme} />
      {children}
    </NextThemesProvider>
  );
}
