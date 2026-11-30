import { defineConfig } from 'vitest/config';
import { createVitestConfig } from './vitest.config';

/**
 * The dedicated Stripe sandbox runner (#1636).
 *
 * It reuses the repository's aliases and test environment, but it owns its
 * include list: the suite is not part of `bun run test`, so a normal PR never
 * waits for Stripe. Test clocks share one account-wide event log, so files run
 * serially.
 *
 *   STRIPE_SANDBOX_SECRET_KEY=sk_test_... bun run test:stripe:sandbox
 */
const base = createVitestConfig('test');
const baseTest = base.test ?? {};

export default defineConfig({
  ...base,
  test: {
    ...baseTest,
    include: ['__tests__/stripe/**/*.test.ts'],
    exclude: ['node_modules', 'dist', '.next'],
    env: {
      ...baseTest.env,
      // The suite constructs the real gateway, never the boot-resolved driver.
      PAYMENT_DRIVER: 'stripe',
    },
    // A clock advance and the resulting events can take minutes on Stripe's
    // side; these are per-test/hook budgets, not per-action waits.
    testTimeout: 240_000,
    hookTimeout: 180_000,
    // One account, one event stream: serial files keep the replay and the
    // account invariant deterministic.
    fileParallelism: false,
  },
});
