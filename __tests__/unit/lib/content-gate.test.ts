import { describe, expect, it } from 'vitest';
import { contentGateVisible } from '@/hooks/use-content-gate';

/**
 * #1897: a same-org refetch replaced a readable page with the skeleton. The
 * gate recorded expiry only when the first read was slow enough to reach the
 * deadline, so a fast first read left the gate closed for the next refetch.
 */
describe('contentGateVisible', () => {
  const empty = { expiredFor: null, shownFor: null };

  it('renders at once when nothing is pending', () => {
    expect(contentGateVisible(false, 'org-a', empty)).toBe(true);
  });

  it('holds a first read until the deadline', () => {
    expect(contentGateVisible(true, 'org-a', empty)).toBe(false);
  });

  it('renders once the deadline for this key ran out', () => {
    expect(contentGateVisible(true, 'org-a', { expiredFor: 'org-a', shownFor: null })).toBe(true);
  });

  it('never hides a key that has already shown content', () => {
    expect(contentGateVisible(true, 'org-a', { expiredFor: null, shownFor: 'org-a' })).toBe(true);
  });

  it('holds a different key even when another was shown', () => {
    expect(contentGateVisible(true, 'org-b', { expiredFor: 'org-a', shownFor: 'org-a' })).toBe(
      false,
    );
  });
});
