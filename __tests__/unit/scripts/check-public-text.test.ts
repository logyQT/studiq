/**
 * The published-text guard is a merge gate for a pull-request body, so it must
 * fail on the line that started it (`Local evidence: /workspaces/…`) and stay
 * quiet on text a reader can act on: a commit SHA, a CI run URL, `path:line`,
 * and a `localhost` command inside a fenced block. Each test drives the real
 * script.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hermeticGitEnv } from '#test/helpers/hermetic-git';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../../scripts/check-public-text.ts', import.meta.url));

// The `pre-push` hook exports GIT_DIR, so an inherited environment would send
// the fixture's `git init` and `git commit` to the real checkout.
const ENV = hermeticGitEnv();

function run(args: string[], options: { input?: string; cwd?: string } = {}) {
  return spawnSync('bun', [SCRIPT, ...args], {
    input: options.input,
    cwd: options.cwd,
    env: ENV,
    encoding: 'utf8',
  });
}

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('check-public-text', () => {
  it('fails a body that cites a worktree path, and names the line', () => {
    const result = run(['--stdin'], {
      input: 'Verdict: PASS\n\nLocal evidence: `/workspaces/studiq/.dev/track/1678/`.\n',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('stdin:3');
    expect(result.stderr).toContain('/workspaces/');
  });

  it.each([
    ['a relative .dev path', 'See `.dev/track/1678/findings.md`.'],
    ['a home path', 'Logs are in ~/studiq.log.'],
    ['a temp path', 'The report is at /tmp/opencode/run.json.'],
    ['a file URL', 'Open file:///home/node/report.html.'],
  ])('fails %s', (_label, body) => {
    expect(run(['--stdin'], { input: body }).status).toBe(1);
  });

  it('fails a localhost claim in prose', () => {
    expect(run(['--stdin'], { input: 'Reproduced on localhost:3000, then 404.\n' }).status).toBe(1);
  });

  it('accepts a localhost command in a fenced block', () => {
    const body = ['Run it:', '', '```bash', 'curl -s localhost:3000/api/v1/me', '```', ''].join(
      '\n',
    );

    expect(run(['--stdin'], { input: body }).status).toBe(0);
  });

  it('accepts the text that replaced the noise', () => {
    const body = [
      'Reproduced at `374f69f0` on the seeded teacher.',
      'Gates: https://github.com/logyQT/studiq/actions/runs/12345678901',
      'The copy is written at `packages/server/src/services/question.service.ts:649`.',
    ].join('\n');

    expect(run(['--stdin'], { input: body }).status).toBe(0);
  });

  it('keeps a line that says why it needs a local path', () => {
    const body =
      '<!-- allow-local-paths: the fixture is generated at build time -->\n' +
      '/workspaces/studiq/.dev/track/1/x.md\n';

    expect(run(['--stdin'], { input: body }).status).toBe(0);
  });

  it('reads a file and reports it by path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'public-text-'));
    dirs.push(dir);
    const file = join(dir, 'body.md');
    writeFileSync(file, 'Evidence: /workspaces/studiq/.dev/track/1/x.md\n');

    const result = run(['--file', file]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${file}:1`);
  });

  it('reads the commit text that gh --fill uses', () => {
    const dir = mkdtempSync(join(tmpdir(), 'public-text-git-'));
    dirs.push(dir);
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, env: ENV, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.test',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'fix: see /workspaces/studiq/.dev/track/1/x.md',
    );

    const result = run(['--commits', 'HEAD'], { cwd: dir });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('commit ');
    expect(result.stderr).toContain('/workspaces/');
  });

  it('refuses to run with no source', () => {
    const result = run([]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Give a source to check.');
  });
});
