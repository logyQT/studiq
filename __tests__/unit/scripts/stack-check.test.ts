import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const STACK_SCRIPT = fileURLToPath(new URL('../../../scripts/stack-check.sh', import.meta.url));

// Never inherit the harness git context: GIT_DIR/GIT_WORK_TREE from a hook would
// redirect every git call at the real checkout instead of the temp repo.
const TEST_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: process.env.HOME ?? tmpdir(),
  LANG: process.env.LANG,
  LC_ALL: process.env.LC_ALL,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'stack-check-test',
  GIT_AUTHOR_EMAIL: 'stack-check-test@example.com',
  GIT_COMMITTER_NAME: 'stack-check-test',
  GIT_COMMITTER_EMAIL: 'stack-check-test@example.com',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: TEST_ENV }).trim();
}

// A fake gh that never contacts GitHub. Each PR answers from `$GH_DIR/<pr>.json`
// for `pr view` and `$GH_DIR/<pr>.checks.json` for `pr checks`, so a test states
// exactly the state GitHub would report. A missing fixture is a failed call, not
// an empty answer: the check must not read "gh did not answer" as "green".
const FAKE_GH = `#!/usr/bin/env bash
(IFS=$'\\x1f'; printf '%s\\n' "$*") >> "$GH_DIR/calls"
pr=$3
case "$1 $2" in
  "pr view")
    [ -f "$GH_DIR/$pr.json" ] || { echo "no pr fixture for $pr" >&2; exit 1; }
    cat -- "$GH_DIR/$pr.json"
    ;;
  "pr checks")
    [ -f "$GH_DIR/$pr.checks.json" ] || { echo "no checks fixture for $pr" >&2; exit 1; }
    cat -- "$GH_DIR/$pr.checks.json"
    # Real gh exits 1 when a check failed; the script must read the JSON.
    if jq -e 'any(.[]; .bucket == "fail" or .bucket == "cancel")' "$GH_DIR/$pr.checks.json" >/dev/null; then exit 1; fi
    ;;
  *)
    echo "unexpected gh call: $*" >&2
    exit 1
    ;;
esac
exit 0
`;

type Review = { state: string; sha: string };
type PrOptions = {
  base: string;
  head: string;
  sha: string;
  decision?: string | null;
  reviews?: Review[];
};
type Check = { name: string; state: string; bucket: string };

function commit(repo: string, message: string): void {
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
}

describe('scripts/stack-check', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A clone with a bare origin holding `feat/a` -> `feat/b` -> `feat/c` on main. */
  function setup() {
    const parent = mkdtempSync(join(tmpdir(), 'stack-check-test-'));
    tempDirs.push(parent);
    const repo = join(parent, 'studiq');
    const remote = join(parent, 'remote.git');
    const bin = join(parent, 'bin');
    const ghDir = join(parent, 'gh');
    for (const dir of [repo, bin, ghDir]) mkdirSync(dir);
    git(parent, 'init', '-q', '--bare', '-b', 'main', remote);
    git(repo, 'init', '-q', '-b', 'main');
    commit(repo, 'init');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', 'origin', 'main');

    const branch = (name: string, from: string) => {
      git(repo, 'checkout', '-q', '-b', name, from);
      commit(repo, `feat: ${name}`);
      git(repo, 'push', '-q', 'origin', name);
    };
    branch('feat/a', 'main');
    branch('feat/b', 'feat/a');
    branch('feat/c', 'feat/b');
    git(repo, 'checkout', '-q', 'main');

    writeFileSync(join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = {
      ...TEST_ENV,
      PATH: `${bin}:${TEST_ENV.PATH ?? ''}`,
      GH_DIR: ghDir,
    };

    const writePr = (pr: string, options: PrOptions) => {
      const decision = options.decision === undefined ? 'APPROVED' : options.decision;
      const reviews =
        options.reviews ??
        (decision === 'APPROVED' ? [{ state: 'APPROVED', sha: options.sha }] : []);
      const document = {
        baseRefName: options.base,
        headRefName: options.head,
        headRefOid: options.sha,
        reviewDecision: decision,
        latestReviews: reviews.map((review) => ({
          state: review.state,
          commit: { oid: review.sha },
          author: { login: 'reviewer' },
        })),
      };
      writeFileSync(join(ghDir, `${pr}.json`), `${JSON.stringify(document, null, 2)}\n`);
    };

    const writeChecks = (pr: string, checks: Check[]) => {
      writeFileSync(join(ghDir, `${pr}.checks.json`), `${JSON.stringify(checks)}\n`);
    };

    // The raw writer states a payload gh could actually print: a warning line
    // before the JSON, or an object where an array belongs.
    const writeRaw = (name: string, content: string) => {
      writeFileSync(join(ghDir, name), content);
    };

    return {
      repo,
      writePr,
      writeChecks,
      writeRaw,
      sha: (ref: string) => git(repo, 'rev-parse', ref),
      run: (args: string[]) =>
        spawnSync('bash', [STACK_SCRIPT, ...args], { cwd: repo, encoding: 'utf8', env }),
      calls: () => {
        const log = join(ghDir, 'calls');
        if (!existsSync(log)) return [];
        return readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split('\x1f'));
      },
    };
  }

  type Harness = ReturnType<typeof setup>;

  /** Three linear PRs: #101 on main, #102 on feat/a, #103 on feat/b. */
  function linearStack(t: Harness) {
    const a = t.sha('feat/a');
    const b = t.sha('feat/b');
    const c = t.sha('feat/c');
    t.writePr('101', { base: 'main', head: 'feat/a', sha: a });
    t.writePr('102', { base: 'feat/a', head: 'feat/b', sha: b });
    t.writePr('103', { base: 'feat/b', head: 'feat/c', sha: c });
    t.writeChecks('101', [
      { name: 'checks', state: 'SUCCESS', bucket: 'pass' },
      { name: 'integration', state: 'SUCCESS', bucket: 'pass' },
      { name: 'docs', state: 'SKIPPED', bucket: 'skipping' },
    ]);
    return { a, b, c };
  }

  it('passes a linear stack and prints one line per PR', () => {
    const t = setup();
    linearStack(t);
    // No local branches: the heads must come from origin.
    git(t.repo, 'branch', '--quiet', '-D', 'feat/a', 'feat/b', 'feat/c');

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      '#101 ok: feat/a -> main\n#102 ok: feat/b -> feat/a\n#103 ok: feat/c -> feat/b\n',
    );
  });

  it('fails an upper PR whose base is not the head below it', () => {
    const t = setup();
    const { c } = linearStack(t);
    t.writePr('103', { base: 'main', head: 'feat/c', sha: c });

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("#103: base is 'main', expected 'feat/b'");
  });

  it('fails a head that does not contain the head below it', () => {
    const t = setup();
    linearStack(t);
    // feat/c was cut from main after feat/b moved, so its base branch's head
    // is not in its history even though the names line up.
    git(t.repo, 'checkout', '-q', '-B', 'feat/c', 'main');
    commit(t.repo, 'feat: c cut from main');
    git(t.repo, 'push', '-q', '--force', 'origin', 'feat/c');
    const head = t.sha('feat/c');
    const parent = t.sha('feat/b');
    t.writePr('103', { base: 'feat/b', head: 'feat/c', sha: head });

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `#103: 'feat/b' (${parent.slice(0, 8)}) is not an ancestor of 'feat/c' (${head.slice(0, 8)})`,
    );
  });

  it('fails the bottom PR when a check failed at head', () => {
    const t = setup();
    const { a } = linearStack(t);
    t.writeChecks('101', [
      { name: 'checks', state: 'SUCCESS', bucket: 'pass' },
      { name: 'integration', state: 'FAILURE', bucket: 'fail' },
    ]);

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`#101: check failed at head ${a.slice(0, 8)}: integration`);
  });

  it('fails a check whose state is outside the known lists but whose bucket is fail', () => {
    const t = setup();
    const { a } = linearStack(t);
    t.writeChecks('101', [
      { name: 'checks', state: 'SUCCESS', bucket: 'pass' },
      { name: 'deploy', state: 'STARTUP_FAILURE', bucket: 'fail' },
    ]);

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`#101: check failed at head ${a.slice(0, 8)}: deploy`);
  });

  it('fails the bottom PR while a check is still running', () => {
    const t = setup();
    const { a } = linearStack(t);
    t.writeChecks('101', [{ name: 'checks', state: 'IN_PROGRESS', bucket: 'pending' }]);

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `#101: 1 check(s) not green at head ${a.slice(0, 8)}: checks (pending)`,
    );
  });

  it('fails the bottom PR when no check is reported', () => {
    const t = setup();
    const { a } = linearStack(t);
    t.writeChecks('101', []);

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`#101: no checks reported at head ${a.slice(0, 8)}`);
  });

  it('fails a PR whose review requests changes', () => {
    const t = setup();
    const { a } = linearStack(t);
    t.writePr('101', {
      base: 'main',
      head: 'feat/a',
      sha: a,
      decision: 'CHANGES_REQUESTED',
      reviews: [{ state: 'CHANGES_REQUESTED', sha: a }],
    });

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`#101: review: changes requested at head ${a.slice(0, 8)}`);
  });

  it('fails an approval that is not for the current head', () => {
    const t = setup();
    const { a } = linearStack(t);
    const earlier = t.sha('feat/a~1');
    t.writePr('101', {
      base: 'main',
      head: 'feat/a',
      sha: a,
      decision: 'APPROVED',
      reviews: [{ state: 'APPROVED', sha: earlier }],
    });

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `#101: approval is for ${earlier.slice(0, 8)}, not for head ${a.slice(0, 8)}`,
    );
  });

  it('fails when gh cannot read the PR, naming the reason', () => {
    const t = setup();

    const result = t.run(['101']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('#101: could not read the PR from gh: no pr fixture for 101');
  });

  it('fails when the PR payload has no base branch', () => {
    const t = setup();
    const a = t.sha('feat/a');
    t.writePr('101', { base: '', head: 'feat/a', sha: a });

    const result = t.run(['101']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('#101: gh returned no base branch, head branch or head sha');
  });

  it('fails when gh prints a warning line before the PR JSON', () => {
    const t = setup();
    const a = t.sha('feat/a');
    const document = {
      baseRefName: 'main',
      headRefName: 'feat/a',
      headRefOid: a,
      reviewDecision: 'APPROVED',
      latestReviews: [{ state: 'APPROVED', commit: { oid: a } }],
    };
    t.writeRaw('101.json', `warning: ignoring untrusted repository\n${JSON.stringify(document)}\n`);

    const result = t.run(['101']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('#101: could not read the PR from gh');
  });

  it('fails when the head branch is gone from origin', () => {
    const t = setup();
    const a = t.sha('feat/a');
    t.writePr('101', { base: 'main', head: 'feat/gone', sha: a });

    const result = t.run(['101']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "#101: could not fetch 'feat/gone' from origin (branch deleted after merge?)",
    );
  });

  it('fails when gh cannot report the checks, naming the reason', () => {
    const t = setup();
    const a = t.sha('feat/a');
    t.writePr('101', { base: 'main', head: 'feat/a', sha: a });

    const result = t.run(['101']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '#101: could not read checks from gh: no checks fixture for 101',
    );
  });

  it('fails when the checks payload is not an array', () => {
    const t = setup();
    linearStack(t);
    t.writeRaw('101.checks.json', '{"message":"API rate limit exceeded"}\n');

    const result = t.run(['101', '102', '103']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('#101: could not read checks from gh');
  });

  it.each([
    ['no PRs', []],
    ['a word that is not a number', ['101', 'abc']],
    ['an unknown flag', ['101', '--all']],
    ['an empty argument', ['101', '']],
  ])('rejects bad usage: %s', (_label, args) => {
    const t = setup();

    const result = t.run(args);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('usage:');
    expect(t.calls()).toEqual([]);
  });
});
