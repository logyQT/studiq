import { describe, expect, it } from 'vitest';
import { usageLevel } from '@/lib/usage';

describe('usageLevel (#1331)', () => {
  it.each([
    [0, 10, 'ok'],
    [7, 10, 'ok'],
    [8, 10, 'near'],
    [9, 10, 'near'],
    [10, 10, 'full'],
    [12, 10, 'full'],
    [1_000_000, -1, 'unlimited'],
  ] as const)('%i of %i is %s', (used, limit, level) => {
    expect(usageLevel(used, limit)).toBe(level);
  });
});
