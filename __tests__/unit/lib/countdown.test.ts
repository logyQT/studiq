import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COUNTDOWN_TICK_MS, startCountdown } from '@/lib/countdown';

const BASE = Date.parse('2026-10-22T12:00:00.000Z');
const ahead = (ms: number) => new Date(BASE + ms).toISOString();

type Listener = (event: Event) => void;

function fakeTarget(extra: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<Listener>>();
  return {
    ...extra,
    addEventListener: vi.fn((type: string, listener: Listener) => {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, listener: Listener) => {
      listeners.get(type)?.delete(listener);
    }),
    emit(type: string) {
      for (const listener of listeners.get(type) ?? []) listener(new Event(type));
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

let doc: ReturnType<typeof fakeTarget> & { visibilityState: string };
let win: ReturnType<typeof fakeTarget>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE);
  doc = { ...fakeTarget({ visibilityState: 'visible' }), visibilityState: 'visible' };
  win = fakeTarget();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('startCountdown', () => {
  it('shows the real remaining time immediately, before the first interval', () => {
    const onUpdate = vi.fn<(text: string) => void>();

    const stop = startCountdown(ahead(42_000), onUpdate);

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenLastCalledWith('42s');
    stop();
  });

  it('ticks every second and recomputes from the wall clock instead of decrementing', () => {
    const onUpdate = vi.fn<(text: string) => void>();
    const stop = startCountdown(ahead(125_000), onUpdate);

    expect(COUNTDOWN_TICK_MS).toBe(1000);
    vi.advanceTimersByTime(1000);
    expect(onUpdate).toHaveBeenLastCalledWith('2m 4s');

    // The tab slept: keep the pending tick but move the clock forward 10 seconds.
    vi.setSystemTime(BASE + 11_000);
    vi.advanceTimersByTime(1000);
    expect(onUpdate).toHaveBeenLastCalledWith('1m 53s');
    stop();
  });

  it('resyncs on focus and when the page becomes visible, not while hidden', () => {
    doc.visibilityState = 'hidden';
    const onUpdate = vi.fn<(text: string) => void>();
    const stop = startCountdown(ahead(60_000), onUpdate);
    onUpdate.mockClear();

    vi.setSystemTime(BASE + 10_000);
    doc.emit('visibilitychange');
    expect(onUpdate).not.toHaveBeenCalled();

    doc.visibilityState = 'visible';
    doc.emit('visibilitychange');
    expect(onUpdate).toHaveBeenLastCalledWith('50s');

    vi.setSystemTime(BASE + 20_000);
    win.emit('focus');
    expect(onUpdate).toHaveBeenLastCalledWith('40s');
    stop();
  });

  it('stops the interval and removes both listeners on cleanup', () => {
    const onUpdate = vi.fn<(text: string) => void>();
    const stop = startCountdown(ahead(60_000), onUpdate);
    expect(doc.listenerCount('visibilitychange')).toBe(1);
    expect(win.listenerCount('focus')).toBe(1);
    onUpdate.mockClear();

    stop();
    vi.advanceTimersByTime(5_000);
    doc.emit('visibilitychange');
    win.emit('focus');

    expect(onUpdate).not.toHaveBeenCalled();
    expect(doc.listenerCount('visibilitychange')).toBe(0);
    expect(win.listenerCount('focus')).toBe(0);
  });
});
