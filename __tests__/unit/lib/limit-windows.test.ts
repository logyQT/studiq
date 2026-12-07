import { describe, expect, it } from 'vitest';
import {
  AI_WINDOW_ORDER,
  aiBindingWindow,
  aiWindowLimit,
  hasBoundedWindow,
  spentWindow,
  type AiUsageWindows,
  type AiWindowKind,
  type AiWindowReading,
} from '@studiq/server/lib/limit-windows';

type Windows = Partial<Record<AiWindowKind, Partial<AiWindowReading>>>;

function windows(limit: number, used: Windows = {}): AiUsageWindows {
  const windowFor = (kind: AiWindowKind) => ({
    kind,
    used: used[kind]?.used ?? 0,
    limit: used[kind]?.limit ?? aiWindowLimit(limit, kind),
    resetsAt: null,
  });
  return { session: windowFor('session'), week: windowFor('week'), month: windowFor('month') };
}

describe('aiWindowLimit', () => {
  it('derives the 5, 30 and 100 percent shares of the monthly cap', () => {
    expect(aiWindowLimit(3_000_000, 'session')).toBe(150_000);
    expect(aiWindowLimit(3_000_000, 'week')).toBe(900_000);
    expect(aiWindowLimit(3_000_000, 'month')).toBe(3_000_000);
  });

  it('floors a share that is not a whole token', () => {
    expect(aiWindowLimit(3, 'session')).toBe(0);
    expect(aiWindowLimit(21, 'session')).toBe(1);
  });

  it('keeps -1 unlimited and 0 at zero', () => {
    for (const kind of AI_WINDOW_ORDER) {
      expect(aiWindowLimit(-1, kind)).toBe(-1);
      expect(aiWindowLimit(0, kind)).toBe(0);
    }
  });
});

describe('aiBindingWindow', () => {
  it('picks the bounded window with the least remaining', () => {
    const member = windows(100_000, {
      session: { used: 1_000, limit: 100_000 },
      week: { used: 29_000, limit: 30_000 },
      month: { used: 1_000, limit: 100_000 },
    });

    expect(aiBindingWindow({ member, pool: null })).toEqual({ scope: 'member', window: 'week' });
  });

  it('resolves a tie between scopes to the pool', () => {
    const tie: Windows = {
      session: { used: 100, limit: 100_000 },
      week: { used: 100, limit: 100_000 },
      month: { used: 100, limit: 100_000 },
    };
    const member = windows(100_000, tie);
    const pool = { poolId: 'pool-1', ...windows(100_000, tie) };

    expect(aiBindingWindow({ member, pool })).toEqual({ scope: 'pool', window: 'session' });
  });

  it('resolves a tie inside a scope session, then week, then month', () => {
    const session = windows(100_000, {
      session: { used: 0, limit: 5_000 },
      week: { used: 0, limit: 5_000 },
      month: { used: 0, limit: 5_000 },
    });

    expect(aiBindingWindow({ member: session, pool: null })).toEqual({
      scope: 'member',
      window: 'session',
    });
  });

  it('lets a spent window win over a window with headroom', () => {
    const member = windows(100_000, { session: { used: 5_000, limit: 5_000 } });

    expect(aiBindingWindow({ member, pool: null })).toEqual({
      scope: 'member',
      window: 'session',
    });
  });

  it('ignores an unlimited window and answers null when every window is unlimited', () => {
    const unlimited = windows(-1);
    expect(aiBindingWindow({ member: unlimited, pool: null })).toBeNull();

    const bounded = windows(100_000, { session: { used: 0, limit: -1 } });
    expect(aiBindingWindow({ member: bounded, pool: null })).toEqual({
      scope: 'member',
      window: 'week',
    });
  });
});

describe('spentWindow', () => {
  it('names the spent window with the least remaining, preferring the pool', () => {
    const member = windows(100_000, { month: { used: 100_000, limit: 100_000 } });
    const pool = {
      poolId: 'pool-1',
      ...windows(100_000, { week: { used: 30_000, limit: 30_000 } }),
    };

    expect(spentWindow({ member, pool })).toEqual({ scope: 'pool', window: 'week' });
  });

  it('answers null when every bounded window has headroom', () => {
    const member = windows(3_000_000);

    expect(spentWindow({ member, pool: null })).toBeNull();
  });

  it('treats a zero cap as spent, because a free scope has no budget', () => {
    const member = windows(0);

    expect(spentWindow({ member, pool: null })).toEqual({ scope: 'member', window: 'session' });
  });
});

describe('hasBoundedWindow', () => {
  it('is false only when every window of both scopes is unlimited', () => {
    expect(hasBoundedWindow({ member: windows(-1), pool: null })).toBe(false);
    expect(hasBoundedWindow({ member: windows(0), pool: null })).toBe(true);
    expect(
      hasBoundedWindow({
        member: windows(-1),
        pool: { poolId: 'pool-1', ...windows(3_000_000) },
      }),
    ).toBe(true);
  });
});
