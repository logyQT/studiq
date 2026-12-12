/**
 * The changed-file static gate (`scripts/check-changed-static.ts`) decides
 * which tool reads which changed path, so this file pins two things: the
 * classification (an unknown file must not reach a linter, a shebang script
 * must) and the verdict the CI step depends on (0 clean, 1 findings, 2 a gate
 * that could not run).
 *
 * The CLI is driven against a git fixture with stub tool binaries in the cache
 * directory, so the wiring is real and nothing downloads.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const MODULE = fileURLToPath(new URL('../../../scripts/check-changed-static.ts', import.meta.url));

type Target = 'shellcheck' | 'actionlint' | 'squawk';

interface GateModule {
  changedPaths: (ref: string, cwd: string) => string[];
  isShellScript: (path: string, cwd: string) => boolean;
  classify: (paths: string[], cwd: string) => Record<Target, string[]>;
  toolBinaryPath: (name: Target, cwd: string) => string;
}

function load(): Promise<GateModule> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- dynamic module boundary; `scripts/**` has no alias, as in __tests__/unit/scripts/dup-baseline.test.ts
  return import(pathToFileURL(MODULE).href) as Promise<GateModule>;
}

// Never inherit the harness git context (GIT_DIR/GIT_WORK_TREE would redirect
// the fixture commits at the real checkout).
const TEST_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: process.env.HOME ?? tmpdir(),
  LANG: process.env.LANG,
  LC_ALL: process.env.LC_ALL,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'check-changed-static-test',
  GIT_AUTHOR_EMAIL: 'check-changed-static-test@example.com',
  GIT_COMMITTER_NAME: 'check-changed-static-test',
  GIT_COMMITTER_EMAIL: 'check-changed-static-test@example.com',
};

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: TEST_ENV });
}

function write(repo: string, path: string, content: string, mode?: number): void {
  const full = join(repo, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, mode === undefined ? undefined : { mode });
}

/** A repository whose base commit holds `files`, published as `origin/main`. */
function repoWith(files: Record<string, string>): string {
  const repo = mkdtempSync(join(tmpdir(), 'check-changed-static-'));
  roots.push(repo);
  git(repo, 'init', '-q', '-b', 'main');
  // The tool cache lives under `.dev/`, which the real repository ignores; the
  // fixture ignores it too, so a stub binary is never read as a changed file.
  write(repo, '.gitignore', '.dev/\n');
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
}

describe('classify', () => {
  it('routes each file type to the one tool that reads it', async () => {
    const repo = repoWith({ 'README.md': '# fixture\n' });
    // Untracked, so every path below is part of the branch's change.
    write(repo, 'scripts/deploy.sh', '#!/bin/sh\necho ok\n');
    write(repo, 'scripts/lib.sh', 'echo sourced\n');
    write(repo, 'scripts/release', '#!/usr/bin/env bash\necho ok\n');
    write(repo, 'scripts/build.ts', '#!/usr/bin/env bun\nconsole.log("ok");\n');
    write(repo, 'docs/run.sh', '#!/bin/sh\necho ok\n');
    write(repo, '.github/workflows/verify.yml', 'name: verify\non: push\n');
    write(repo, '.github/workflows/notes.txt', 'not a workflow\n');
    write(repo, '.github/workflows/nested/verify.yml', 'name: nested\non: push\n');
    write(repo, 'supabase/migrations/20260101000000_init.sql', 'select 1;\n');
    write(repo, 'supabase/seed.sql', 'select 1;\n');
    const gate = await load();

    const targets = gate.classify(gate.changedPaths('origin/main', repo), repo);

    expect(targets.shellcheck).toEqual([
      'docs/run.sh',
      'scripts/deploy.sh',
      'scripts/lib.sh',
      'scripts/release',
    ]);
    expect(targets.actionlint).toEqual(['.github/workflows/verify.yml']);
    expect(targets.squawk).toEqual(['supabase/migrations/20260101000000_init.sql']);
  });

  it('reads a shell script by its shebang, and a Bun script is not one', async () => {
    const repo = repoWith({
      'scripts/release': '#!/usr/bin/env bash\nset -euo pipefail\n',
      'scripts/build.ts': '#!/usr/bin/env bun\nconsole.log("ok");\n',
      'scripts/plain': 'no shebang here\n',
    });
    const gate = await load();

    expect(gate.isShellScript('scripts/release', repo)).toBe(true);
    expect(gate.isShellScript('scripts/build.ts', repo)).toBe(false);
    expect(gate.isShellScript('scripts/plain', repo)).toBe(false);
  });
});

describe('changedPaths', () => {
  it('returns edits and untracked files, and drops a deleted one', async () => {
    const repo = repoWith({
      'scripts/keep.sh': '#!/bin/sh\necho base\n',
      'scripts/gone.sh': '#!/bin/sh\necho gone\n',
      'scripts/same.sh': '#!/bin/sh\necho same\n',
    });
    write(repo, 'scripts/keep.sh', '#!/bin/sh\necho changed\n');
    rmSync(join(repo, 'scripts/gone.sh'));
    write(repo, 'scripts/new.sh', '#!/bin/sh\necho new\n');
    const gate = await load();

    expect(gate.changedPaths('origin/main', repo)).toEqual(['scripts/keep.sh', 'scripts/new.sh']);
  });
});

describe('toolBinaryPath', () => {
  it('keeps the binary inside the tool directory the archive unpacks into', async () => {
    const repo = repoWith({ 'README.md': '# fixture\n' });
    const gate = await load();

    // shellcheck's release unpacks `shellcheck-vX/shellcheck`. Treating the
    // binary's own directory as the install root would unpack a second copy
    // there and leave the resolved path empty.
    expect(gate.toolBinaryPath('shellcheck', repo)).toMatch(
      /\/\.dev\/tools\/shellcheck-[^/]+\/shellcheck-v[^/]+\/shellcheck$/,
    );
  });
});

interface Verdict {
  status: number | null;
  stdout: string;
  stderr: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function runGate(repo: string, args: string[], env: NodeJS.ProcessEnv = {}): Verdict {
  try {
    const stdout = execFileSync('bun', [MODULE, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...TEST_ENV, ...env },
      stdio: 'pipe',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    // A red gate exits 1 or 2; `execFileSync`'s error carries the child's status
    // and captured output.
    return {
      status: isRecord(error) && typeof error.status === 'number' ? error.status : null,
      stdout: isRecord(error) && typeof error.stdout === 'string' ? error.stdout : '',
      stderr: isRecord(error) && typeof error.stderr === 'string' ? error.stderr : '',
    };
  }
}

/** A stub binary that records its arguments and exits with `STUB_EXIT`. */
function stubTool(repo: string, name: Target, gate: GateModule): string {
  const binary = gate.toolBinaryPath(name, repo);
  const log = `${binary}.args`;
  write(
    repo,
    binary.slice(repo.length + 1),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nexit "\${STUB_EXIT:-0}"\n`,
    0o755,
  );
  return log;
}

describe('CLI', () => {
  it('passes the changed file to its tool and exits 0 when the tool is clean', async () => {
    const repo = repoWith({ 'scripts/deploy.sh': '#!/bin/sh\necho base\n' });
    write(repo, 'scripts/deploy.sh', '#!/bin/sh\necho changed\n');
    const gate = await load();
    const log = stubTool(repo, 'shellcheck', gate);

    const verdict = runGate(repo, ['--ref', 'origin/main'], { STUB_EXIT: '0' });

    expect(verdict.status).toBe(0);
    expect(verdict.stdout).toContain('review:changed: clean');
    expect(readFileSync(log, 'utf8').split('\n')).toContain('scripts/deploy.sh');
  });

  it('exits 1 when a tool reports findings', async () => {
    const repo = repoWith({ 'scripts/deploy.sh': '#!/bin/sh\necho base\n' });
    write(repo, 'scripts/deploy.sh', '#!/bin/sh\necho changed\n');
    const gate = await load();
    stubTool(repo, 'shellcheck', gate);

    const verdict = runGate(repo, ['--ref', 'origin/main'], { STUB_EXIT: '1' });

    expect(verdict.status).toBe(1);
    expect(verdict.stderr).toContain('shellcheck reported findings');
  });

  it('exits 2 when a tool cannot run, instead of reporting findings', async () => {
    const repo = repoWith({ 'scripts/deploy.sh': '#!/bin/sh\necho base\n' });
    write(repo, 'scripts/deploy.sh', '#!/bin/sh\necho changed\n');
    const gate = await load();
    stubTool(repo, 'shellcheck', gate);

    for (const code of ['2', '3']) {
      const verdict = runGate(repo, ['--ref', 'origin/main'], { STUB_EXIT: code });

      expect(verdict.status).toBe(2);
      expect(verdict.stderr).toContain('could not run');
    }
  });

  it('hands actionlint the shellcheck binary and the changed workflow', async () => {
    const repo = repoWith({ '.github/workflows/verify.yml': 'name: base\non: push\n' });
    write(repo, '.github/workflows/verify.yml', 'name: changed\non: push\n');
    const gate = await load();
    stubTool(repo, 'shellcheck', gate);
    const actionlintLog = stubTool(repo, 'actionlint', gate);

    const verdict = runGate(repo, ['--ref', 'origin/main'], { STUB_EXIT: '0' });

    expect(verdict.status).toBe(0);
    const args = readFileSync(actionlintLog, 'utf8').split('\n').filter(Boolean);
    expect(args[0]).toBe(`-shellcheck=${gate.toolBinaryPath('shellcheck', repo)}`);
    expect(args).toContain('.github/workflows/verify.yml');
  });

  it('reports a changed public function without an actor marker as db-functions', async () => {
    const repo = repoWith({ 'supabase/migrations/001_base.sql': 'select 1;\n' });
    write(
      repo,
      'supabase/migrations/002_new.sql',
      'create function public.x() returns int language sql as $$ select 1 $$;\n',
    );
    const gate = await load();
    stubTool(repo, 'squawk', gate);

    const verdict = runGate(repo, ['--ref', 'origin/main'], { STUB_EXIT: '0' });

    expect(verdict.status).toBe(1);
    expect(verdict.stderr).toContain('db-functions');
    expect(verdict.stderr).toContain('supabase/migrations/002_new.sql:1');

    // The same file with the marker above the statement is clean.
    write(
      repo,
      'supabase/migrations/002_new.sql',
      '-- public-rpc: actor=auth.uid()\ncreate function public.x() returns int language sql as $$ select 1 $$;\n',
    );

    expect(runGate(repo, ['--ref', 'origin/main'], { STUB_EXIT: '0' }).status).toBe(0);
  });

  it('exits 2 on an unknown argument instead of treating it as clean', () => {
    const repo = repoWith({ 'README.md': '# fixture\n' });

    expect(runGate(repo, ['--bogus']).status).toBe(2);
    expect(runGate(repo, ['--ref']).status).toBe(2);
  });

  it('reads the repository it runs in, not the one a hook points GIT_DIR at', async () => {
    // lefthook sets GIT_DIR for a hook, and this gate may run inside one. Both
    // checkouts hold `scripts/notes.sh` with different content, so a diff of
    // the wrong one reaches shellcheck and shows up in the stub's arguments.
    const repo = repoWith({
      'scripts/notes.sh': '#!/bin/sh\necho the checkout this gate runs in\n',
      'scripts/deploy.sh': '#!/bin/sh\necho base\n',
    });
    write(repo, 'scripts/deploy.sh', '#!/bin/sh\necho changed\n');
    const other = repoWith({
      'scripts/notes.sh': '#!/bin/sh\necho the checkout that started the hook\n',
      'scripts/other.sh': '#!/bin/sh\necho other\n',
    });
    const gate = await load();
    const log = stubTool(repo, 'shellcheck', gate);

    const verdict = runGate(repo, ['--ref', 'origin/main'], {
      STUB_EXIT: '0',
      GIT_DIR: join(other, '.git'),
    });

    expect(verdict.status).toBe(0);
    const pushed = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    expect(pushed).toContain('scripts/deploy.sh');
    expect(pushed).not.toContain('scripts/notes.sh');
  });
});
