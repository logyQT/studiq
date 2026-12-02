import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const QUEUE_SCRIPT = fileURLToPath(new URL('../../../scripts/merge-queue.sh', import.meta.url));
const PR = 42;

// Never inherit the harness git context: GIT_DIR/GIT_WORK_TREE from a hook would
// redirect the script's `git rev-parse` at the real checkout instead of the temp
// repo.
const TEST_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: process.env.HOME ?? tmpdir(),
  LANG: process.env.LANG,
  LC_ALL: process.env.LC_ALL,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'merge-queue-test',
  GIT_AUTHOR_EMAIL: 'merge-queue-test@example.com',
  GIT_COMMITTER_NAME: 'merge-queue-test',
  GIT_COMMITTER_EMAIL: 'merge-queue-test@example.com',
};

// A fake gh that never contacts GitHub. `pr view` answers each field from a file
// (`$GH_DIR/pr-<n>/<field>`), so a test writes the GitHub verdict it wants. Checks
// come from one `buckets` file. The merge and update-branch calls are recorded,
// and `update-branch` moves the head so the script's wait returns at once.
const FAKE_GH = `#!/usr/bin/env bash
(IFS=$'\\x1f'; printf '%s\\n' "$*") >> "$GH_DIR/calls"
case "$1 $2" in
  "pr view")
    pr=$3
    field=""
    while [ $# -gt 0 ]; do
      [ "$1" != "--json" ] || field=$2
      shift
    done
    case "$field" in
      mergeCommit) printf 'abc12345\\n' ;;
      *) cat "$GH_DIR/pr-$pr/$field" 2>/dev/null ;;
    esac
    ;;
  "pr checks")
    # Real gh pr checks exits 1 when a check failed even though it prints the
    # JSON, so the status is not the answer: the queue must parse the output.
    cat "$GH_DIR/buckets" 2>/dev/null
    exit "\${GH_CHECKS_EXIT:-0}"
    ;;
  "pr update-branch")
    printf 'sha-updated\\n' > "$GH_DIR/pr-$3/headRefOid"
    printf 'CLEAN\\n' > "$GH_DIR/pr-$3/mergeStateStatus"
    ;;
esac
exit 0
`;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: TEST_ENV }).trim();
}

const merges = (calls: string[][]) => calls.filter(([a, b]) => a === 'pr' && b === 'merge');
const updates = (calls: string[][]) =>
  calls.filter(([a, b]) => a === 'pr' && b === 'update-branch');

type QueueRecord = { verdict: string; detail: string };

function isQueueRecord(value: unknown): value is QueueRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'verdict' in value &&
    typeof value.verdict === 'string' &&
    'detail' in value &&
    typeof value.detail === 'string'
  );
}

// `SECONDS` in bash counts whole clock seconds, so a limit of 2 can end after
// little more than 1 second. Only a test that expects TIMEOUT uses it. The other
// tests get a limit that a slow computer does not reach.
const SHORT_TIMEOUT_SECONDS = 2;
const DEFAULT_TIMEOUT_SECONDS = 20;

type Verdict = {
  state?: string;
  mergeable?: string;
  mergeStateStatus?: string;
  headRefOid?: string;
};

describe('scripts/merge-queue.sh', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function setup(
    verdict: Verdict,
    buckets: Array<{ name: string; bucket: string }>,
    options: { checksExit?: number; timeoutSeconds?: number } = {},
  ) {
    const parent = mkdtempSync(join(tmpdir(), 'merge-queue-test-'));
    tempDirs.push(parent);
    const repo = join(parent, 'repo');
    const bin = join(parent, 'bin');
    const ghDir = join(parent, 'gh');
    const stateDir = join(parent, 'state');
    const prDir = join(ghDir, `pr-${PR}`);
    for (const dir of [repo, bin, ghDir, stateDir, prDir]) mkdirSync(dir, { recursive: true });
    git(parent, 'init', '-q', '-b', 'main', repo);
    writeFileSync(join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
    writeFileSync(join(ghDir, 'buckets'), `${JSON.stringify(buckets)}\n`);
    writeFileSync(join(ghDir, 'calls'), '');
    const fields: Required<Verdict> = {
      state: 'OPEN',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      headRefOid: 'sha-head',
      ...verdict,
    };
    for (const [field, value] of Object.entries(fields)) {
      writeFileSync(join(prDir, field), `${value}\n`);
    }
    const queueFile = join(parent, 'merge-queue.txt');
    writeFileSync(queueFile, `${PR}\n`);

    const env: NodeJS.ProcessEnv = {
      ...TEST_ENV,
      PATH: `${bin}:${TEST_ENV.PATH ?? ''}`,
      GH_DIR: ghDir,
      GH_CHECKS_EXIT: options.checksExit === undefined ? '' : String(options.checksExit),
      QUEUE_FILE: queueFile,
      STATE_DIR: stateDir,
      POLL_SECONDS: '1',
      PR_TIMEOUT_SECONDS: String(options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS),
      BASE_BRANCH: 'main',
    };

    const read = (name: string) => readFileSync(join(ghDir, name), 'utf8');

    return {
      repo,
      run: (args: string[] = ['once']) =>
        spawnSync('bash', [QUEUE_SCRIPT, ...args], {
          cwd: repo,
          encoding: 'utf8',
          env,
          timeout: 30_000,
        }),
      /** Every gh invocation, as argv arrays. */
      calls: () =>
        read('calls')
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split('\x1f')),
      record: () => {
        const parsed: unknown = JSON.parse(readFileSync(join(stateDir, `${PR}.json`), 'utf8'));
        if (!isQueueRecord(parsed)) throw new Error(`bad state record: ${JSON.stringify(parsed)}`);
        return parsed;
      },
    };
  }

  it('merges CLEAN and MERGEABLE once, with --squash --delete-branch', () => {
    const t = setup({}, [{ name: 'checks', bucket: 'pass' }]);

    const result = t.run();

    expect(result.status).toBe(0);
    expect(merges(t.calls())).toEqual([['pr', 'merge', String(PR), '--squash', '--delete-branch']]);
    expect(t.record()).toMatchObject({ verdict: 'MERGED', detail: 'squash merge' });
  });

  it('does not merge CLEAN while mergeable is CONFLICTING', () => {
    const t = setup({ mergeable: 'CONFLICTING' }, [{ name: 'checks', bucket: 'pass' }], {
      timeoutSeconds: SHORT_TIMEOUT_SECONDS,
    });

    const result = t.run();

    expect(result.status).toBe(1);
    expect(merges(t.calls())).toEqual([]);
    expect(t.record()).toMatchObject({ verdict: 'TIMEOUT' });
  });

  it('halts BLOCKED on a fail bucket without merging', () => {
    const t = setup({ mergeable: 'UNKNOWN', mergeStateStatus: 'BLOCKED' }, [
      { name: 'checks', bucket: 'fail' },
    ]);

    const result = t.run();

    expect(result.status).toBe(1);
    expect(merges(t.calls())).toEqual([]);
    expect(t.record()).toMatchObject({ verdict: 'BLOCKED', detail: 'check failure' });
  });

  it('waits out BLOCKED with only pending buckets, then times out', () => {
    const t = setup(
      { mergeable: 'UNKNOWN', mergeStateStatus: 'BLOCKED' },
      [{ name: 'checks', bucket: 'pending' }],
      { timeoutSeconds: SHORT_TIMEOUT_SECONDS },
    );

    const result = t.run();

    expect(result.status).toBe(1);
    expect(merges(t.calls())).toEqual([]);
    // TIMEOUT, not BLOCKED: a BLOCKED verdict would mean it halted on the
    // pending bucket instead of polling until the budget ran out.
    expect(t.record()).toMatchObject({ verdict: 'TIMEOUT' });
  });

  it('keeps waiting BLOCKED when the checks call itself fails', () => {
    const t = setup({ mergeable: 'UNKNOWN', mergeStateStatus: 'BLOCKED' }, [], {
      checksExit: 1,
      timeoutSeconds: SHORT_TIMEOUT_SECONDS,
    });

    const result = t.run();

    expect(result.status).toBe(1);
    expect(merges(t.calls())).toEqual([]);
    expect(t.record()).toMatchObject({ verdict: 'TIMEOUT' });
  });

  it('halts BLOCKED when gh prints a failing bucket and exits 1', () => {
    // `gh pr checks` exits 1 for a red PR *and* prints the answer. Reading the
    // exit status instead of the output would wait out the whole budget here.
    const t = setup(
      { mergeable: 'UNKNOWN', mergeStateStatus: 'BLOCKED' },
      [{ name: 'qa-suite', bucket: 'fail' }],
      { checksExit: 1 },
    );

    const result = t.run();

    expect(result.status).toBe(1);
    expect(merges(t.calls())).toEqual([]);
    expect(t.record()).toMatchObject({ verdict: 'BLOCKED', detail: 'check failure' });
  });

  it('updates a BEHIND branch, then merges the new head', () => {
    const t = setup({ mergeStateStatus: 'BEHIND' }, [{ name: 'checks', bucket: 'pass' }]);

    const result = t.run();

    // The script output names the reason for a halt.
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(updates(t.calls())).toEqual([['pr', 'update-branch', String(PR), '--rebase']]);
    expect(merges(t.calls())).toHaveLength(1);
    const order = t.calls().map(([a, b]) => `${a} ${b}`);
    expect(order.indexOf('pr update-branch')).toBeLessThan(order.indexOf('pr merge'));
    expect(t.record()).toMatchObject({ verdict: 'MERGED' });
  });

  it.each([
    ['DIRTY', 'conflicting'],
    ['DRAFT', 'draft'],
  ])('halts %s without merging', (mergeStateStatus, detail) => {
    const t = setup({ mergeStateStatus }, []);

    const result = t.run();

    expect(result.status).toBe(1);
    expect(merges(t.calls())).toEqual([]);
    expect(t.record()).toMatchObject({ verdict: 'BLOCKED', detail });
  });
});
