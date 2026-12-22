import path from 'node:path';
import { loadEnv, type UserConfig } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * The shared Vitest shape. The Stripe sandbox runner
 * (`vitest.stripe.config.ts`) reuses it with a different include list, so the
 * aliases and the test environment cannot drift between the two runners.
 */
export function createVitestConfig(mode: string): UserConfig {
  const env = loadEnv(mode || 'test', process.cwd(), '');
  return {
    define: {
      'process.env.NEXT_PUBLIC_SUPABASE_URL': JSON.stringify(env.NEXT_PUBLIC_SUPABASE_URL || ''),
      'process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY': JSON.stringify(
        env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
      ),
      'process.env.NEXT_PUBLIC_SITE_URL': JSON.stringify(env.NEXT_PUBLIC_SITE_URL || ''),
      'process.env.SUPABASE_SERVICE_ROLE_KEY': JSON.stringify(env.SUPABASE_SERVICE_ROLE_KEY || ''),
    },
    test: {
      env: {
        // Tests are a non-production posture by contract: the mock driver is
        // allowed here and only here (never in an unset/production APP_ENV).
        APP_ENV: 'test',
        PAYMENT_DRIVER: 'mock',
        OTEL_SDK_DISABLED: 'true',
      },
      globals: true,
      environment: 'node',
      setupFiles: ['./__tests__/setup.ts'],
      include: [
        '__tests__/unit/**/*.test.ts',
        '__tests__/integration/**/*.test.ts',
        '__tests__/admin/**/*.test.ts',
      ],
      exclude: ['node_modules', 'dist', '.next'],
      // ── Concurrency ──────────────────────────────────────────
      // fileParallelism: files run in parallel across workers (one worker per file).
      // sequence.concurrent: OFF — integration tests share a module-scoped mock
      //   (vi.mock('@/lib/supabase/server')), and Vitest's concurrent tests within
      //   a file share the same mock function instance.  Concurrent tests would race
      //   on mockImplementation(), causing non-deterministic failures.  Keeping this
      //   OFF ensures mock isolation within each file.
      fileParallelism: true,
      sequence: {
        concurrent: false,
      },
      coverage: {
        provider: 'v8',
        include: ['packages/server/src/**/*.ts'],
        exclude: ['packages/server/src/**/routes.config.ts'],
      },
    },
    resolve: {
      alias: [
        { find: /^@admin\/(.*)/, replacement: path.resolve(__dirname, './apps/admin/src/$1') },
        {
          find: /^@studiq\/server\/(.*)/,
          replacement: path.resolve(__dirname, './packages/server/src/$1'),
        },
        {
          find: '@studiq/server',
          replacement: path.resolve(__dirname, './packages/server/src/index.ts'),
        },
        {
          find: /^@studiq\/authz\/(.*)/,
          replacement: path.resolve(__dirname, './packages/authz/src/$1'),
        },
        {
          find: '@studiq/authz',
          replacement: path.resolve(__dirname, './packages/authz/src/index.ts'),
        },
        {
          find: /^@studiq\/palette\/(.*)/,
          replacement: path.resolve(__dirname, './packages/palette/src/$1'),
        },
        {
          find: '@studiq/palette',
          replacement: path.resolve(__dirname, './packages/palette/src/index.ts'),
        },
        {
          find: /^@studiq\/ui\/(.*)/,
          replacement: path.resolve(__dirname, './packages/ui/src/$1'),
        },
        { find: '@studiq/ui', replacement: path.resolve(__dirname, './packages/ui/src/index.ts') },
        { find: '#test', replacement: path.resolve(__dirname, './__tests__') },
        { find: /^#root\/(.*)/, replacement: path.resolve(__dirname, './$1') },
        { find: '@', replacement: path.resolve(__dirname, './apps/web/src') },
      ],
    },
  };
}

export default defineConfig(({ mode }) => createVitestConfig(mode || 'test'));
