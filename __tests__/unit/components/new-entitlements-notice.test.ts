import type * as React from 'react';
import { createElement, type EffectCallback } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewEntitlementsNotice } from '@/components/manage/new-entitlements-notice';
import { seenKeysStorageKey } from '@/lib/new-grantable-keys';

const mount = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  effects: [] as EffectCallback[],
  stateCursor: 0,
  refCursor: 0,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof React>();
  return {
    ...actual,
    useState(initial: unknown) {
      const slot = mount.stateCursor++;
      if (slot >= mount.states.length) mount.states[slot] = initial;
      const setValue = (next: unknown) => {
        mount.states[slot] = next;
      };
      return [mount.states[slot], setValue] as const;
    },
    useRef(initial: unknown) {
      const slot = mount.refCursor++;
      if (slot >= mount.refs.length) mount.refs[slot] = { current: initial };
      return mount.refs[slot];
    },
    useEffect(run: EffectCallback) {
      mount.effects.push(run);
    },
  };
});

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign((key: string): string => `${namespace}.${key}`, { has: () => false }),
}));

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: { id: 'user-1' } }),
}));

vi.mock('@/hooks/use-entitlements', () => ({
  useEntitlements: () => ({ data: { plan: { sources: [{ origin: 'org', planKey: 'pro' }] } } }),
}));

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({ data: [{ key: 'pro', features: ['flashcards', 'quiz'] }] }),
}));

function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

function renderNotice(): string {
  mount.stateCursor = 0;
  mount.refCursor = 0;
  mount.effects.length = 0;
  return renderToStaticMarkup(
    createElement(NewEntitlementsNotice, { roleId: 'role-1', profile: 'none' }),
  );
}

beforeEach(() => {
  mount.states = [];
  mount.refs = [];
  mount.effects = [];
});

afterEach(() => vi.unstubAllGlobals());

describe('NewEntitlementsNotice', () => {
  it('keeps the notice when Strict Mode runs the effect twice', () => {
    const storage = memory();
    const key = seenKeysStorageKey('user-1', 'role-1');
    storage.setItem(key, JSON.stringify(['flashcards']));
    vi.stubGlobal('window', { localStorage: storage });

    renderNotice();
    const pending = mount.effects.splice(0);
    for (const effect of pending) effect();
    for (const effect of pending) effect();

    const html = renderNotice();
    expect(html).toContain('<output');
    expect(html).toContain('Quiz');
    expect(html).not.toContain('Flashcards');
    expect(storage.getItem(key)).toBe(JSON.stringify(['flashcards', 'quiz']));
  });
});
