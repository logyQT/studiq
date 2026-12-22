'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useBranding } from '@/hooks/use-branding';
import { ThemeContext, type ThemeContextValue } from '@/hooks/use-theme';
import {
  isThemePreference,
  parseStoredTheme,
  readStoredTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from '@/lib/theme';

function readSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/**
 * Owns the member's saved theme choice and the organization scheme lock. The
 * saved `theme` key is never rewritten while a lock is active: a fixed light,
 * dark or system scheme is computed on top of it, and removing the lock paints
 * the saved choice again. The pre-paint script in the root layout mirrors the
 * same resolution for hard reloads and first paint.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { scheme } = useBranding();
  const [memberTheme, setMemberTheme] = useState<ThemePreference>(() =>
    typeof window === 'undefined' ? 'system' : readStoredTheme(),
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState(readSystemPrefersDark);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => setSystemPrefersDark(media.matches);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      setMemberTheme(parseStoredTheme(event.newValue));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const { preference, resolved } = resolveTheme(scheme, memberTheme, systemPrefersDark);

  // Apply in a layout effect so a scheme change (preview, org switch, route to a
  // public page) paints the right class before the browser shows the frame.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', resolved === 'dark');
    root.classList.toggle('light', resolved === 'light');
    root.style.colorScheme = resolved;
  }, [resolved]);

  const setTheme = useCallback(
    (value: ThemePreference | ((previous: ThemePreference) => ThemePreference)) => {
      setMemberTheme((previous) => {
        const candidate = typeof value === 'function' ? value(previous) : value;
        const next = isThemePreference(candidate) ? candidate : 'system';
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // The in-memory choice still applies when storage is unavailable.
        }
        return next;
      });
    },
    [],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme: memberTheme,
      preference,
      resolvedTheme: resolved,
      systemTheme: systemPrefersDark ? 'dark' : 'light',
      setTheme,
    }),
    [memberTheme, preference, resolved, setTheme, systemPrefersDark],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
