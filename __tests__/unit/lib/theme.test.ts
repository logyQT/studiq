import {
  buildThemeInitScript,
  parseStoredTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
} from '@/lib/theme';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

function runInitScript(
  scheme: 'user' | 'system' | 'light' | 'dark',
  options: { stored?: string | null; systemDark?: boolean; hasMatchMedia?: boolean } = {},
) {
  const classes = new Set<string>();
  const root = {
    classList: {
      toggle(name: string, force: boolean) {
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      },
    },
    style: { colorScheme: '' },
  };
  const windowStub: Record<string, unknown> = {
    localStorage: { getItem: () => options.stored ?? null },
  };
  if (options.hasMatchMedia !== false) {
    windowStub.matchMedia = () => ({ matches: options.systemDark === true });
  }
  runInNewContext(buildThemeInitScript(scheme), {
    window: windowStub,
    document: { documentElement: root },
  });
  return {
    dark: classes.has('dark') && !classes.has('light'),
    light: classes.has('light') && !classes.has('dark'),
    colorScheme: root.style.colorScheme,
  };
}

describe('theme resolution', () => {
  it('keeps the member choice when the organization does not enforce a scheme', () => {
    expect(resolveTheme('user', 'light', true)).toEqual({ preference: 'light', resolved: 'light' });
    expect(resolveTheme('user', 'dark', false)).toEqual({ preference: 'dark', resolved: 'dark' });
    expect(resolveTheme('user', 'system', true)).toEqual({
      preference: 'system',
      resolved: 'dark',
    });
    expect(resolveTheme('user', 'system', false)).toEqual({
      preference: 'system',
      resolved: 'light',
    });
  });

  it('shows and paints a fixed scheme over any saved member choice', () => {
    expect(resolveTheme('dark', 'light', false)).toEqual({ preference: 'dark', resolved: 'dark' });
    expect(resolveTheme('light', 'dark', true)).toEqual({
      preference: 'light',
      resolved: 'light',
    });
  });

  it('follows the OS for an enforced system scheme over a saved member choice', () => {
    expect(resolveTheme('system', 'dark', false)).toEqual({
      preference: 'system',
      resolved: 'light',
    });
    expect(resolveTheme('system', 'light', true)).toEqual({
      preference: 'system',
      resolved: 'dark',
    });
  });

  it('reads only a recognized stored theme and defaults to system', () => {
    expect(parseStoredTheme('dark')).toBe('dark');
    expect(parseStoredTheme('light')).toBe('light');
    expect(parseStoredTheme('system')).toBe('system');
    expect(parseStoredTheme('auto')).toBe('system');
    expect(parseStoredTheme(null)).toBe('system');
  });

  it('builds a pre-paint script for the active scheme that targets the one storage key', () => {
    const fixedDark = buildThemeInitScript('dark');
    expect(fixedDark).toContain('"dark"');
    expect(fixedDark).toContain(JSON.stringify(THEME_STORAGE_KEY));
    expect(fixedDark).toContain('classList.toggle');

    const user = buildThemeInitScript('user');
    expect(user).toContain("s==='user'");
    expect(user).not.toContain('studiq-brand-system');
    expect(buildThemeInitScript('system')).toContain("s==='system'&&m");
  });

  it('executes the pre-paint script for fixed, system and user schemes', () => {
    expect(runInitScript('dark', { stored: 'light', hasMatchMedia: false })).toEqual({
      dark: true,
      light: false,
      colorScheme: 'dark',
    });
    expect(runInitScript('light', { stored: 'dark', systemDark: true })).toEqual({
      dark: false,
      light: true,
      colorScheme: 'light',
    });
    expect(runInitScript('system', { stored: 'light', systemDark: true })).toEqual({
      dark: true,
      light: false,
      colorScheme: 'dark',
    });
    expect(runInitScript('system', { stored: 'dark', systemDark: false })).toEqual({
      dark: false,
      light: true,
      colorScheme: 'light',
    });
    expect(runInitScript('user', { stored: 'dark', systemDark: false })).toEqual({
      dark: true,
      light: false,
      colorScheme: 'dark',
    });
    expect(runInitScript('user', { stored: 'light', systemDark: true })).toEqual({
      dark: false,
      light: true,
      colorScheme: 'light',
    });
    expect(runInitScript('user', { stored: 'system', systemDark: true })).toEqual({
      dark: true,
      light: false,
      colorScheme: 'dark',
    });
    expect(runInitScript('user', { stored: 'invalid', systemDark: false })).toEqual({
      dark: false,
      light: true,
      colorScheme: 'light',
    });
  });
});
