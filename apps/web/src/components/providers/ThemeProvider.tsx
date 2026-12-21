'use client';

import {
  useTheme,
  ThemeProvider as NextThemesProvider,
  type ThemeProviderProps,
} from 'next-themes';
import { useEffect, useRef } from 'react';
import { useBranding } from '@/hooks/use-branding';

/**
 * Restores the member's saved theme after an organization's fixed `system`
 * scheme stops applying. NextThemes keeps the state from the brand storage key
 * until the saved key is reapplied.
 */
function RestoreStoredTheme({ systemLocked }: { systemLocked: boolean }) {
  const { setTheme } = useTheme();
  const wasLocked = useRef(systemLocked);

  useEffect(() => {
    const previous = wasLocked.current;
    wasLocked.current = systemLocked;
    if (!previous || systemLocked) return;
    try {
      const stored = window.localStorage.getItem('theme');
      if (stored === 'light' || stored === 'dark' || stored === 'system') setTheme(stored);
    } catch {
      // Storage can be unavailable; the default system scheme still applies.
    }
  }, [setTheme, systemLocked]);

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
      <RestoreStoredTheme systemLocked={scheme === 'system'} />
      {children}
    </NextThemesProvider>
  );
}
