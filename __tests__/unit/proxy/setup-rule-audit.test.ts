/**
 * Audit: the single `/setup` route rule (ADR-0016 §4.2, §4.9).
 *
 * `/setup/org`, `/setup/join` and `/setup/classroom` are deleted, so every
 * `/setup` path — trailing slash or nested — resolves to one auth-only rule that
 * admits an untyped session and declares no persona. The removed paths are left
 * to Next's 404; no route rule names them.
 */

import { routeRules } from '@studiq/server/config/routes.config';
import { describe, expect, it } from 'vitest';

function matchRule(path: string) {
  return routeRules.find((rule) => rule.matcher.test(path)) ?? null;
}

const REMOVED_ROUTES = ['/setup/org', '/setup/join', '/setup/classroom', '/app/join'] as const;

describe('/setup route rule', () => {
  it.each([
    '/setup',
    '/setup/',
    '/setup/join',
    '/setup/join/',
    '/setup/org',
    '/setup/org/',
    '/setup/classroom',
    '/setup/classroom/',
    '/setup/anything',
  ])('%s requires auth, admits an untyped session and names no persona', (path) => {
    const rule = matchRule(path);
    expect(rule?.requireAuth).toBe(true);
    expect(rule?.allowUntyped).toBe(true);
    expect(rule?.allowedAccountTypes).toBeUndefined();
  });

  it('matches every /setup path with the same rule', () => {
    const sources = ['/setup', '/setup/', '/setup/org', '/setup/join', '/setup/classroom'].map(
      (path) => matchRule(path)?.matcher.source,
    );
    expect(new Set(sources).size).toBe(1);
  });

  it('matches /setup only as a path, never a longer word', () => {
    expect(matchRule('/setup')).not.toBeNull();
    expect(matchRule('/setup-extra')).toBeNull();
  });

  it('no route rule targets a removed route', () => {
    const sources = routeRules.map((rule) => rule.matcher.source).join('\n');
    for (const removed of REMOVED_ROUTES) {
      expect(sources, `routeRules names ${removed}`).not.toContain(removed.replaceAll('/', '\\/'));
    }
  });

  it('no route rule declares a persona exception', () => {
    expect(routeRules.filter((rule) => rule.allowedAccountTypes !== undefined)).toEqual([]);
  });
});
