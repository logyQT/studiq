import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadRobots() {
  vi.resetModules();
  return (await import('@/app/robots')).default;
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
});
