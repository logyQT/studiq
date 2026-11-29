import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertE2eAppTarget } from '#test/helpers/e2e-app-url';

/** A file's trimmed content, or null when it is absent or empty. */
function readText(path: string): string | null {
  try {
    const value = readFileSync(path, 'utf8').trim();
    return value === '' ? null : value;
  } catch {
    return null;
  }
}

/** A parsed JSON object, or a value that is not one. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `env status`'s verdict on the recorded build against this tree, or null. */
function recordedBuildState(root: string): string | null {
  try {
    const result = spawnSync('bun', ['run', 'env:status', '--json'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    });
    if (result.status !== 0 || typeof result.stdout !== 'string') return null;
    const parsed: unknown = JSON.parse(result.stdout);
    if (!isRecord(parsed) || !isRecord(parsed.build)) return null;
    const state = parsed.build.state;
    return typeof state === 'string' ? state : null;
  } catch {
    return null;
  }
}

/**
 * The build the served artifact came from, or null when this checkout has none.
 *
 * `BUILD_ID` is written by any build. `.dev/build.json` exists only when a
 * wrapper build recorded a fingerprint, so a CI job and a consumer worktree
 * keep the short line instead of failing the run.
 */
function servedBuild(root: string): string | null {
  const buildId = readText(join(root, 'apps', 'web', '.next', 'BUILD_ID'));
  if (buildId === null) return null;
  if (readText(join(root, '.dev', 'build.json')) === null) return `build ${buildId}`;
  return `build ${buildId} (record: ${recordedBuildState(root) ?? 'unknown'})`;
}

/**
 * Seeds one isolated tenant per test before the suite starts.
 *
 * Always resets first: specs mutate their own tenant (they create decks, delete
 * flashcards, spend the daily quiz budget), so a rerun that only upserts the
 * fixture graph would inherit the previous run's leftovers.
 *
 * Skip with E2E_SKIP_SEED=1 when the database already carries this run's
 * tenants (e.g. while iterating on one spec). Note that skipping is only safe
 * for read-mostly retries: specs that create rows (banks, decks, quiz attempts)
 * consume the tenant's plan limits, so a long iteration starts failing with
 * USAGE_LIMIT_EXCEEDED — re-run the seeder with --reset instead.
 */
export default async function globalSetup(): Promise<void> {
  // Before the seed: a run aimed at another checkout's build must stop here,
  // not after it has spent the seed and driven someone else's app (#1601).
  // Playwright has already started or reused the server by now, so an answering
  // port is provable against this checkout's lease.
  const target = await assertE2eAppTarget();
  const owner = target.owner === undefined ? '' : `; port leased to ${target.owner.projectRoot}`;
  const build = servedBuild(process.cwd());
  const buildLabel = build === null ? '' : `; ${build}`;
  console.log(`e2e app: ${target.url} (${target.source}, ${target.verified}${owner})${buildLabel}`);

  if (process.env.E2E_SKIP_SEED === '1') {
    console.log('e2e seed: skipped (E2E_SKIP_SEED=1)');
    return;
  }
  const result = spawnSync('bun', ['scripts/e2e-seed.ts', '--reset'], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status !== 0) throw new Error('e2e seed failed');
}
