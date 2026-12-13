import type { MetadataRoute } from 'next';
import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadRobots() {
  vi.resetModules();
  return (await import('@/app/robots')).default;
}

function disallowList(rules: MetadataRoute.Robots['rules']): string[] {
  if (Array.isArray(rules)) return rules.flatMap((rule) => [rule.disallow ?? []].flat());
  return [rules.disallow ?? []].flat();
}

describe('robots', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps every crawler out on staging', async () => {
    vi.stubEnv('APP_ENV', 'staging');

    const robots = await loadRobots();
    const result = robots();

    expect(result.rules).toEqual({ userAgent: '*', disallow: '/' });
    expect(result).not.toHaveProperty('sitemap');
  });

  it('allows public pages outside staging', async () => {
    vi.stubEnv('APP_ENV', 'qa');

    const robots = await loadRobots();
    const result = robots();

    expect(result.rules).toMatchObject({ userAgent: '*', allow: '/' });
    expect(result).toHaveProperty('sitemap');
  });

  it('disallows /setup itself, not only a trailing-slash prefix', async () => {
    vi.stubEnv('APP_ENV', 'qa');

    const robots = await loadRobots();

    // Exactly one setup entry, and it is the bare route: `/setup/` alone leaves
    // `/setup` crawlable.
    expect(disallowList(robots().rules).filter((entry) => entry.startsWith('/setup'))).toEqual([
      '/setup',
    ]);
  });
});
