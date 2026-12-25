import type * as React from 'react';
import { createElement, type EffectCallback } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCountdown } from '@/hooks/use-countdown';

const mount = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  effects: [] as Array<{ run: EffectCallback; deps: unknown }>,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof React>();
  return {
    ...actual,
    useState(initial: unknown) {
      const slot = mount.index++;
      if (slot >= mount.slots.length) mount.slots[slot] = initial;
      const setValue = (next: unknown) => {
        mount.slots[slot] = next;
      };
      return [mount.slots[slot], setValue] as const;
    },
    useEffect(run: EffectCallback, deps: unknown) {
      mount.effects.push({ run, deps });
    },
  };
});

const BASE = Date.parse('2026-10-22T12:00:00.000Z');
const ahead = (ms: number) => new Date(BASE + ms).toISOString();

let startTime: string | null | undefined;
let cleanups: Array<() => void> = [];

function Probe() {
  return createElement('span', null, useCountdown(startTime));
}

function render() {
  mount.index = 0;
  mount.effects.length = 0;
  return renderToStaticMarkup(createElement(Probe));
}

function flushEffects() {
  cleanups = [];
  for (const effect of mount.effects) {
    const cleanup = effect.run();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE);
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  startTime = undefined;
  cleanups = [];
  mount.slots.length = 0;
  mount.index = 0;
  mount.effects.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useCountdown', () => {
  it('syncs immediately when the assignment start_time loads, without waiting for a tick', () => {
    expect(render()).not.toContain('42s');
    flushEffects();

    startTime = ahead(42_000);
    expect(render()).not.toContain('42s');
    flushEffects();

    expect(render()).toContain('42s');
  });

  it('cleans up and resyncs immediately when start_time changes', () => {
    startTime = ahead(42_000);
    render();
    flushEffects();
    expect(render()).toContain('42s');
    const [firstCleanup] = cleanups;

    firstCleanup?.();
    startTime = ahead(125_000);
    render();
    flushEffects();

    expect(render()).toContain('2m 5s');
  });
});
