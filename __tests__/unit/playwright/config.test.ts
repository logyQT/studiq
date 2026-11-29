import { describe, expect, it } from 'vitest';
import config from '#root/playwright.config';

/**
 * The e2e runner must not own the app server. `env:ensure`, `env:serve` and
 * `env:down` are the only owners, so Playwright has no server to start, reuse or
 * orphan (#1604).
 */
describe('playwright config', () => {
  it('configures no webServer', () => {
    expect(config.webServer).toBeUndefined();
  });
});
