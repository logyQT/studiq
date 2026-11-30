import { devices } from '@playwright/test';
import { defineSuiteConfig } from '#playwright/base';
import { sandboxAppUrl } from '#test/stripe/sandbox';

/**
 * The opt-in hosted-Checkout canary (#1636).
 *
 * It is not part of the e2e matrix and not part of the QA suite: it needs a
 * server running with `PAYMENT_DRIVER=stripe` and the dedicated sandbox key.
 * The Stripe sandbox job starts that server and runs this config only when the
 * `STRIPE_SANDBOX_BROWSER` variable is `true`.
 *
 * There is no `:3000` default. The URL comes from `STRIPE_SANDBOX_APP_URL`, or
 * from the repository's e2e resolution (`APP_URL`, `.dev/env.json`, CI's
 * `:3000`); `global-setup.ts` refuses a run that resolves nothing.
 *
 *   STRIPE_SANDBOX_BROWSER=true STRIPE_SANDBOX_SECRET_KEY=sk_test_... \
 *     STRIPE_SANDBOX_APP_URL=http://localhost:3000 \
 *     bun run test:stripe:browser
 */
export default defineSuiteConfig({
  testDir: './browser',
  fullyParallel: false,
  workers: 1,
  // Paging through Stripe's hosted Checkout and the app's reconcile poll is a
  // whole-flow budget; the shared per-action waits are 4 s.
  timeout: 240_000,
  reporter: [['list']],
  globalSetup: './browser/global-setup.ts',
  use: {
    baseURL: sandboxAppUrl() ?? undefined,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
