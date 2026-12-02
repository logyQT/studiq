/**
 * The published-text guard is a merge gate for a pull-request title and body, so
 * it must fail on the line that started it (`Local evidence: /workspaces/…`) and
 * stay quiet on text a reader can act on: a commit SHA, a CI run URL, `path:line`,
 * a repo-relative name, and a `localhost` command in code. Each test drives the
 * real script.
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

/** A throwaway repository with one commit, committed with `message`. */
function repoWith(message: string): string {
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
    message,
  );
  return dir;
}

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
    ['a home path', 'Logs are in ~/studiq.log.'],
    ['a temp path', 'The report is at /tmp/opencode/run.json.'],
    ['a file URL', 'Open file:///home/node/report.html.'],
    ['a macOS home path', 'Saved to /Users/me/report.html.'],
    ['a Linux home path', 'Saved to /home/node/report.html.'],
  ])('fails %s', (_label, body) => {
    expect(run(['--stdin'], { input: body }).status).toBe(1);
  });

  it.each([
    ['after a colon', 'Local evidence:/workspaces/x'],
    ['after an equals sign', 'Evidence=/workspaces/x'],
    ['in a table cell', '| a |/workspaces/x | b |'],
  ])('fails a path %s', (_label, body) => {
    expect(run(['--stdin'], { input: body }).status).toBe(1);
  });

  it('keeps a repo-relative name, which every checkout writes', () => {
    expect(
      run(['--stdin'], { input: 'Read `.dev/env.json`, then `.tmp/jscpd-baseline.json`.\n' })
        .status,
    ).toBe(0);
  });

  it('keeps a prefix that is not a directory name', () => {
    expect(run(['--stdin'], { input: 'The module lives in /tmpfoo/x.\n' }).status).toBe(0);
  });

  it('fails a localhost claim in prose', () => {
    expect(run(['--stdin'], { input: 'Reproduced on localhost:3000, then 404.\n' }).status).toBe(1);
  });

  it.each([
    ['a fenced block', ['Run it:', '', '```bash', 'curl -s localhost:3000/api/v1/me', '```', '']],
    ['an inline code span', ['Run `curl localhost:3000/api/v1/me` from the checkout.']],
  ])('accepts a localhost command in %s', (_label, lines) => {
    expect(run(['--stdin'], { input: lines.join('\n') }).status).toBe(0);
  });

  it('accepts the text that replaced the noise', () => {
    const body = [
      'Reproduced at `374f69f0` on the seeded teacher.',
      'Gates: https://github.com/logyQT/studiq/actions/runs/12345678901',
      'The copy is written at `packages/server/src/services/question.service.ts:649`.',
    ].join('\n');

    expect(run(['--stdin'], { input: body }).status).toBe(0);
  });

  it('keeps the paragraph under a lone marker, and checks the next one', () => {
    const body = [
      '<!-- allow-local-paths: the PR quotes the line it removes -->',
      'Local evidence: /workspaces/studiq/.dev/track/1678/',
      '',
      'Next paragraph /workspaces/studiq/other',
    ].join('\n');

    const result = run(['--stdin'], { input: body });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('/workspaces/studiq/other');
    expect(result.stderr).not.toContain('track/1678');
  });

  it('keeps an inline marker on its own line only', () => {
    const body = [
      'Local evidence: /workspaces/a <!-- allow-local-paths: quoted from the review -->',
      'And /workspaces/b',
    ].join('\n');

    const result = run(['--stdin'], { input: body });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('/workspaces/b');
    expect(result.stderr).not.toContain('/workspaces/a');
  });

  it.each([
    ['an empty reason', '<!-- allow-local-paths: -->'],
    ['the usage placeholder', '<!-- allow-local-paths: <reason> -->'],
  ])('does not let %s waive the text', (_label, marker) => {
    const result = run(['--stdin'], { input: `${marker}\n/workspaces/leak\n` });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('/workspaces/leak');
  });

  it('keeps a local path that sits inside a URL query or fragment', () => {
    const body = [
      'See https://example.com/?path=/tmp/x',
      'and [run](https://example.com/?path=/tmp/x)',
      'and **https://example.com/redirect?to=/home/user**',
      'and href="https://example.com/docs#/workspaces/x"',
    ].join('\n');

    expect(run(['--stdin'], { input: body }).status).toBe(0);
  });

  it('ignores a marker inside a fenced example', () => {
    const body = [
      '```md',
      '<!-- allow-local-paths: quoted example -->',
      '```',
      '/workspaces/leak',
    ].join('\n');

    expect(run(['--stdin'], { input: body }).status).toBe(1);
  });

  it('accepts a reason that starts with a dash or contains a bracket', () => {
    const body = [
      '<!-- allow-local-paths: - quoted line from the review -->',
      '/workspaces/quoted',
      '',
      '<!-- allow-local-paths: a > b in the diff -->',
      '/workspaces/other',
    ].join('\n');

    expect(run(['--stdin'], { input: body }).status).toBe(0);
  });

  it('refuses an empty commit range without leaking git output', () => {
    const result = run(['--commits', '']);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("'--commits' needs a value.");
    expect(result.stderr).not.toContain('fatal:');
  });

  it('accepts any valid marker when one line carries two', () => {
    const body = [
      '<!-- allow-local-paths: --> <!-- allow-local-paths: the second one counts -->',
      '/workspaces/quoted',
    ].join('\n');

    expect(run(['--stdin'], { input: body }).status).toBe(0);
  });

  it('refuses a flag used as a value, so nothing goes unchecked', () => {
    const result = run(['--title', '--stdin'], { input: '/workspaces/x\n' });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("'--title' needs a value.");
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

  it('checks a title, which gh publishes beside the body', () => {
    const result = run(['--title', 'feat: see /workspaces/studiq/x']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('title:1');
  });

  it('reads the whole message of one commit, which gh publishes whole', () => {
    const dir = repoWith('feat: a clean subject\n\nSee /workspaces/studiq/x.md');

    const result = run(['--commits', 'HEAD'], { cwd: dir });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('commit ');
    expect(result.stderr).toContain('/workspaces/');
  });

  it('reads subjects only when the branch has more than one commit', () => {
    const dir = repoWith('fix: a clean subject\n\nSee /workspaces/studiq/x.md');
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.test',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'test: a second commit',
      ],
      { cwd: dir, env: ENV, encoding: 'utf8' },
    );

    expect(run(['--commits', 'HEAD'], { cwd: dir }).status).toBe(0);
  });

  it('refuses to run with no source', () => {
    const result = run([]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Give a source to check.');
  });
});
