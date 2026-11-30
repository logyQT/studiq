import { devices } from '@playwright/test';
import { defineSuiteConfig } from '#playwright/base';

/**
 * The opt-in hosted-Checkout canary (#1636).
 *
 * It is not part of the e2e matrix and not part of the QA suite: it needs a
 * server running with `PAYMENT_DRIVER=stripe` and the dedicated sandbox key.
 * The Stripe sandbox job starts that server and runs this config only when the
 * `STRIPE_SANDBOX_BROWSER` variable is `true`.
 *
 *   STRIPE_SANDBOX_BROWSER=1 STRIPE_SANDBOX_SECRET_KEY=sk_test_... \
 *     bun run test:stripe:browser
 */
export default defineSuiteConfig({
  testDir: './browser',
  fullyParallel: false,
  workers: 1,
  // Paging through Stripe's hosted Checkout and the app's reconcile poll is a
  // whole-flow budget; the shared per-action waits are 4 s.
  timeout: 180_000,
  reporter: [['list']],
  use: {
    baseURL: process.env.STRIPE_SANDBOX_APP_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
