import type { BrandScheme } from '@studiq/palette';

export const THEME_STORAGE_KEY = 'theme';

export const THEME_PREFERENCES = ['light', 'system', 'dark'] as const;

export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = 'light' | 'dark';

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEME_PREFERENCES as readonly string[]).includes(value);
}

export function parseStoredTheme(value: string | null): ThemePreference {
  return isThemePreference(value) ? value : 'system';
}

export function readStoredTheme(): ThemePreference {
  try {
    return parseStoredTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export interface EffectiveTheme {
  /** Effective choice shown by the theme switch: the locked scheme wins. */
  preference: ThemePreference;
  resolved: ResolvedTheme;
}

/**
 * Resolve the active scheme and the member's stored choice into the effective
 * choice and painted theme. An organization lock never writes to the member's
 * `theme` storage key, so leaving the organization restores the saved choice.
 */
export function resolveTheme(
  scheme: BrandScheme,
  memberPreference: ThemePreference,
  systemPrefersDark: boolean,
): EffectiveTheme {
  const system: ResolvedTheme = systemPrefersDark ? 'dark' : 'light';

  if (scheme === 'light' || scheme === 'dark') {
    return { preference: scheme, resolved: scheme };
  }
  if (scheme === 'system') {
    return { preference: 'system', resolved: system };
  }

  if (memberPreference === 'system') {
    return { preference: 'system', resolved: system };
  }
  return { preference: memberPreference, resolved: memberPreference };
}

/**
 * Pre-paint initializer. Runs in the document head before the app paints so a
 * hard reload of a public page or a fixed/dark organization scheme paints the
 * resolved class without a flash. Client navigations are handled by
 * `ThemeProvider`.
 */
export function buildThemeInitScript(scheme: BrandScheme): string {
  const schemeLiteral = JSON.stringify(scheme);
  const keyLiteral = JSON.stringify(THEME_STORAGE_KEY);
  return `(function(){try{var s=${schemeLiteral},k=${keyLiteral},m=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches,v=null;try{v=window.localStorage.getItem(k)}catch(e){}var d=s==='dark'||(s==='user'&&(v==='dark'||(v!=='light'&&m)))||(s==='system'&&m),r=document.documentElement;r.classList.toggle('dark',d);r.classList.toggle('light',!d);r.style.colorScheme=d?'dark':'light'}catch(e){}})();`;
}
