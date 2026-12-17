import { describe, expect, it } from 'vitest';
import { usageKeys } from '@/lib/query-keys';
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

describe('usageKeys (#1331)', () => {
  it('keeps the counts of each organisation apart, and of no organisation', () => {
    expect(usageKeys.org('org-1')).toEqual(['me', 'usage', 'org-1']);
    expect(usageKeys.org(undefined)).toEqual(['me', 'usage', 'personal']);
    // Only an absent id means the personal scope.
    expect(usageKeys.org('')).toEqual(['me', 'usage', '']);
  });
});
