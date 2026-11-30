import { devices } from '@playwright/test';
import { resolveE2eApp } from '#test/helpers/e2e-app-url';
import { defineSuiteConfig, e2eWorkers } from './playwright/base';

/**
 * The app this suite tests — this checkout's leased URL, never a hardcoded
 * `:3000` (#1601). Resolved leniently here: knip's Playwright plugin loads this
 * config, so the refusal belongs to `globalSetup`, and Playwright starts no
 * server at all. The `env` tool owns the app lifecycle.
 */
const app = resolveE2eApp();

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineSuiteConfig({
  // Directory where your E2E tests are located
  testDir: './__tests__/e2e',

  // Seeds one isolated tenant per test before the suite starts (scripts/e2e-seed.ts).
  globalSetup: './__tests__/e2e/global-setup.ts',

  // Run tests in files in parallel
  fullyParallel: true,

  workers: e2eWorkers(),

  // Reporter to use. See https://playwright.dev/docs/test-reporters
  reporter: 'html',

  use: {
    baseURL: app?.url,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    // WebKit is opt-in while its login-form race is unresolved (#known-failures
    // → deferredWork e2e-webkit-login-form): E2E_INCLUDE_WEBKIT=1.
    ...(process.env.E2E_INCLUDE_WEBKIT === '1'
      ? [{ name: 'webkit', use: { ...devices['Desktop Safari'] } }]
      : []),
  ],
});
