import { execFileSync, type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hermeticGitEnv } from '#test/helpers/hermetic-git';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = join(process.cwd(), 'apps/web/scripts/vercel-ignored-build-step.sh');
const repos: string[] = [];
/** The pre-push hook exports `GIT_DIR`; without this every fixture commits to the real checkout. */
const ENV = hermeticGitEnv();

function git(dir: string, args: string[]): string {
  return execFileSync('git', args, { cwd: dir, env: ENV, encoding: 'utf8' }).trim();
}

function commit(dir: string, message: string): string {
  execFileSync('git', ['add', '.'], { cwd: dir, env: ENV });
  execFileSync('git', ['commit', '-qm', message], { cwd: dir, env: ENV });
  return git(dir, ['rev-parse', 'HEAD']);
}

function createRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'studiq-vercel-step-'));
  repos.push(dir);
  mkdirSync(join(dir, 'apps', 'web'), { recursive: true });
  copyFileSync(scriptPath, join(dir, 'vercel-ignored-build-step.sh'));
  execFileSync('git', ['init', '-q'], { cwd: dir, env: ENV });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, env: ENV });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, env: ENV });
  writeFileSync(join(dir, 'app.ts'), 'export const value = 1;\n');
  const base = commit(dir, 'base');

  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'guide.md'), '# guide\n');
  const docs = commit(dir, 'docs');

  mkdirSync(join(dir, 'apps'), { recursive: true });
  writeFileSync(join(dir, 'apps', 'web.ts'), 'export const value = 2;\n');
  const code = commit(dir, 'code');

  execFileSync('git', ['commit', '--allow-empty', '-qm', 'empty'], { cwd: dir, env: ENV });
  const empty = git(dir, ['rev-parse', 'HEAD']);

  return { dir, base, docs, code, empty };
}

// Production runs this from the Vercel project root, `apps/web`; `git diff`
// still prints repo-relative paths from there.
function run(dir: string, env: Record<string, string | undefined>): SpawnSyncReturns<string> {
  return spawnSync('bash', [join(dir, 'vercel-ignored-build-step.sh')], {
    cwd: join(dir, 'apps', 'web'),
    env: { ...ENV, ...env },
    encoding: 'utf8',
  });
}

afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('vercel-ignored-build-step', () => {
  it('skips a docs-only production diff', () => {
    const { dir, base, docs } = createRepo();
    const result = run(dir, {
      VERCEL_ENV: 'production',
      VERCEL_GIT_PREVIOUS_SHA: base,
      VERCEL_GIT_COMMIT_SHA: docs,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('skip: docs only');
  });

  it('builds a code diff', () => {
    const { dir, docs, code } = createRepo();
    const result = run(dir, {
      VERCEL_ENV: 'production',
      VERCEL_GIT_PREVIOUS_SHA: docs,
      VERCEL_GIT_COMMIT_SHA: code,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('build: code changes');
  });

  it('builds a same-commit redeploy', () => {
    const { dir, code } = createRepo();
    const result = run(dir, {
      VERCEL_ENV: 'production',
      VERCEL_GIT_PREVIOUS_SHA: code,
      VERCEL_GIT_COMMIT_SHA: code,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('build: same-commit redeploy');
  });

  it('builds an empty diff', () => {
    const { dir, code, empty } = createRepo();
    const result = run(dir, {
      VERCEL_ENV: 'production',
      VERCEL_GIT_PREVIOUS_SHA: code,
      VERCEL_GIT_COMMIT_SHA: empty,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('build: empty diff');
  });

  it('builds when the previous SHA is missing', () => {
    const { dir, code } = createRepo();
    const result = run(dir, {
      VERCEL_ENV: 'production',
      VERCEL_GIT_PREVIOUS_SHA: '',
      VERCEL_GIT_COMMIT_SHA: code,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('build: no previous deployment');
  });

  it('skips a preview', () => {
    const { dir, base, docs } = createRepo();
    const result = run(dir, {
      VERCEL_ENV: 'preview',
      VERCEL_GIT_PREVIOUS_SHA: base,
      VERCEL_GIT_COMMIT_SHA: docs,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('skip: preview deployment');
  });

  it('builds on an unknown VERCEL_ENV', () => {
    const { dir, base, docs } = createRepo();
    const result = run(dir, {
      VERCEL_ENV: 'staging',
      VERCEL_GIT_PREVIOUS_SHA: base,
      VERCEL_GIT_COMMIT_SHA: docs,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('build: unknown VERCEL_ENV');
  });
});
