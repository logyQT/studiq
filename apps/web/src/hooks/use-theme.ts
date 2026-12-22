'use client';

import { createContext, useContext } from 'react';
import type { ResolvedTheme, ThemePreference } from '@/lib/theme';

export interface ThemeContextValue {
  /** The member's stored choice, untouched by an organization lock. */
  theme: ThemePreference;
  /** The displayed choice: an enforced organization scheme wins. */
  preference: ThemePreference;
  /** The painted theme after scheme, stored choice and system resolution. */
  resolvedTheme: ResolvedTheme;
  systemTheme: ResolvedTheme;
  setTheme: (value: ThemePreference | ((previous: ThemePreference) => ThemePreference)) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
