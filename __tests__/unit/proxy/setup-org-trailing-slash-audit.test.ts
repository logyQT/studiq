/**
 * Audit: the /setup subroute order and trailing-slash hardening.
 *
 * Slice 4 widens `/setup` to auth-only; `/setup/org` stays ahead of it and the
 * two legacy subroutes keep an explicit educator gate until slice 8.
 */

import { routeRules } from '@studiq/server/config/routes.config';
import { describe, expect, it } from 'vitest';

function matchRule(path: string) {
  return routeRules.find((rule) => rule.matcher.test(path)) ?? null;
}

describe('/setup/org trailing-slash hardening', () => {
  it('/setup/org requires MANAGER only', () => {
    const rule = matchRule('/setup/org');
    expect(rule?.requireAuth).toBe(true);
    expect(rule?.allowedAccountTypes).toEqual(['manager']);
  });

  it('/setup/org/ (trailing slash) also requires MANAGER only — hardened', () => {
    const rule = matchRule('/setup/org/');
    expect(rule?.requireAuth).toBe(true);
    expect(rule?.allowedAccountTypes).toEqual(['manager']);
  });

  it('both paths resolve to the same rule', () => {
    const ruleA = matchRule('/setup/org');
    const ruleB = matchRule('/setup/org/');
    expect(ruleA?.matcher.source).toBe(ruleB?.matcher.source);
  });

  it('/setup (without /org) requires auth and names no persona', () => {
    const rule = matchRule('/setup');
    expect(rule?.requireAuth).toBe(true);
    expect(rule?.allowedAccountTypes).toBeUndefined();
  });

  it('/setup/ (trailing slash) also requires auth and names no persona', () => {
    const rule = matchRule('/setup/');
    expect(rule?.requireAuth).toBe(true);
    expect(rule?.allowedAccountTypes).toBeUndefined();
  });

  it('/setup/anything requires auth and names no persona', () => {
    const rule = matchRule('/setup/some-page');
    expect(rule?.requireAuth).toBe(true);
    expect(rule?.allowedAccountTypes).toBeUndefined();
  });

  it.each(['/setup/join', '/setup/join/', '/setup/classroom', '/setup/classroom/'])(
    '%s keeps the explicit educator gate',
    (path) => {
      const rule = matchRule(path);
      expect(rule?.requireAuth).toBe(true);
      expect(rule?.allowedAccountTypes).toEqual(['educator']);
    },
  );
});
