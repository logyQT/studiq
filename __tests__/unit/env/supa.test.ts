import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  REPO_ROOT,
  stoppedStackFixture,
  type Harness,
} from '#test/unit/env/support';

const harnesses: Harness[] = [];

const OWN_ID = 'a'.repeat(64);
const FOREIGN_ID = 'b'.repeat(64);

/** One `stack list` entry; the project root defaults to this checkout. */
function stackEntry(options: {
  id: string;
  name: string;
  projectRoot?: string;
  branch?: string;
  runtime?: string;
}): Record<string, unknown> {
  return {
    id: options.id,
    name: options.name,
    project_root: options.projectRoot ?? REPO_ROOT,
    branch_context: options.branch ?? 'refs/heads/feat/env',
    runtime: options.runtime ?? 'native',
  };
}

/** Two stacks, one this checkout owns and one it does not. */
function listFixture(): unknown {
  return {
    stacks: [
      stackEntry({ id: OWN_ID, name: 'default' }),
      stackEntry({
        id: FOREIGN_ID,
        name: 'foreign',
        projectRoot: '/tmp/foreign-checkout',
        branch: 'refs/heads/other',
        runtime: 'docker',
      }),
    ],
  };
}

/** Two stacks of this checkout whose ids share the prefix `a`. */
function ambiguousPrefixFixture(): unknown {
  return {
    stacks: [
      stackEntry({ id: `${'a'.repeat(63)}1`, name: 'one' }),
      stackEntry({ id: `${'a'.repeat(63)}2`, name: 'two' }),
    ],
  };
}

/** Two stacks of this checkout, with different ids and names. */
function ownedPairFixture(): unknown {
  return {
    stacks: [
      stackEntry({ id: 'c'.repeat(64), name: 'one' }),
      stackEntry({ id: 'd'.repeat(64), name: 'two' }),
    ],
  };
}

/**
 * This checkout's stack plus a foreign stack whose name `b` is also the prefix of
 * its own id. The CLI misses the name in this project, then matches the id.
 */
function foreignNameShadowingIdPrefixFixture(): unknown {
  return {
    stacks: [
      stackEntry({ id: OWN_ID, name: 'default' }),
      stackEntry({
        id: 'b'.repeat(64),
        name: 'b',
        projectRoot: '/tmp/foreign-checkout',
        branch: 'refs/heads/other',
        runtime: 'docker',
      }),
    ],
  };
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

function newHarness(): Harness {
  const harness = createHarness();
  harnesses.push(harness);
  return harness;
}

/** The last spawned command: a substring match cannot show that nothing else ran. */
function lastCall(harness: Harness): string {
  return harness.bunxCalls().trim().split('\n').at(-1) ?? '';
}

/** The `SUPABASE_STACK` the last spawned command received (the CLI's `--stack` default). */
function lastStackSelector(harness: Harness): string {
  return harness.bunxStackSelectors().at(-1) ?? '';
}

function readAppUrl(harness: Harness): string {
  return readFileSync(join(harness.dir, 'supa-app-url.txt'), 'utf8').trim();
}

describe('env:supa', () => {
  it('strips the -- separator and forwards every argument', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', '--', '--version'], {
      FAKE_SUPA_STDOUT: 'fake-supa 9.9.9',
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('fake-supa 9.9.9');
    expect(harness.bunxCalls().trim()).toBe('--version');
  });

  it('passes --json to the Supabase CLI instead of interpreting it', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', '--json'], {});

    expect(result.status).toBe(0);
    expect(harness.bunxCalls().trim()).toBe('--json');
  });

  it('exports APP_URL from APP_PORT for config.toml env()', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'status'], { APP_PORT: '3210' });

    expect(result.status).toBe(0);
    expect(readAppUrl(harness)).toBe('http://localhost:3210');
  });

  it('lets an explicit APP_URL win', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'status'], {
      APP_PORT: '3210',
      APP_URL: 'https://staging.example.test',
    });

    expect(result.status).toBe(0);
    expect(readAppUrl(harness)).toBe('https://staging.example.test');
  });

  it('propagates the child exit code', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'bogus'], { FAKE_SUPA_EXIT: '7' });
    expect(result.status).toBe(7);
  });

  it('rejects stop --all with exit 2 and never spawns the CLI', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'stop', '--all']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('stop --all');
    expect(result.stderr).toContain('stack stop --stack');
    expect(harness.bunxCalls()).toBe('');
  });

  it('rejects stop --all in any argument order', async () => {
    const variants = [
      ['stop', '--all'],
      ['--all', 'stop'],
      ['stop', '--project-id', 'abc', '--all'],
      ['stop', '--', '--all'],
    ];
    for (const args of variants) {
      const harness = newHarness();
      const result = await harness.run(['supa', ...args]);
      expect(result.status, args.join(' ')).toBe(2);
      expect(result.stdout, args.join(' ')).toBe('');
      expect(harness.bunxCalls(), args.join(' ')).toBe('');
    }
  });

  it('rejects --all=true for stop/restart (exit 2, no spawn)', async () => {
    const harness = newHarness();

    const stop = await harness.run(['supa', 'stop', '--stack', 'default', '--all=true']);
    expect(stop.status).toBe(2);
    expect(stop.stdout).toBe('');
    expect(harness.bunxCalls()).toBe('');

    const restart = await harness.run(['supa', 'restart', '--stack', 'default', '--all=false']);
    expect(restart.status).toBe(2);
    expect(restart.stdout).toBe('');
    expect(harness.bunxCalls()).toBe('');
  });

  it('parses the command after global flags with values', async () => {
    const harness = newHarness();

    const stop = await harness.run(['supa', '--output-format', 'json', 'stop', '--all']);
    expect(stop.status).toBe(2);
    expect(stop.stdout).toBe('');
    expect(harness.bunxCalls()).toBe('');

    const start = await harness.run([
      'supa',
      '--output-format',
      'json',
      'stack',
      'start',
      '--stack',
      'x',
    ]);
    expect(start.status).toBe(0);
    expect(lastCall(harness)).toBe('--output-format json stack start --stack x');
  });

  it('skips separated boolean global values before the command', async () => {
    const harness = newHarness();

    const stop = await harness.run(['supa', '--debug', 'false', 'stop', '--all']);
    expect(stop.status).toBe(2);
    expect(stop.stdout).toBe('');
    expect(harness.bunxCalls()).toBe('');

    const list = await harness.run(['supa', '--debug', 'false', 'stack', 'list']);
    expect(list.status).toBe(0);
    expect(harness.bunxCalls().trim()).toBe('--debug false stack list');
  });

  it('skips every separated boolean value before the command', async () => {
    const harness = newHarness();

    for (const value of ['no', 'yes', 'on', 'off', '0', '1']) {
      const result = await harness.run(['supa', '--debug', value, 'stop', '--all']);
      expect(result.status, value).toBe(2);
      expect(result.stdout, value).toBe('');
      expect(harness.bunxCalls(), value).toBe('');
    }

    const list = await harness.run(['supa', '--debug', 'no', 'stack', 'list']);
    expect(list.status).toBe(0);
    expect(harness.bunxCalls().trim()).toBe('--debug no stack list');
  });

  it('forwards start --stack stop (the stack name is a value, not a command)', async () => {
    const harness = newHarness();

    const result = await harness.run(['supa', 'start', '--stack', 'stop']);

    expect(result.status).toBe(0);
    expect(lastCall(harness)).toBe('start --stack stop');
  });

  it('forwards a db start outside shared mode', async () => {
    const harness = newHarness();

    const result = await harness.run(['supa', 'db', 'start'], { SUPABASE_STACK: '' });

    expect(result.status).toBe(0);
    expect(harness.bunxCalls().trim()).toBe('db start');
  });

  it('reads the stack list and forwards a start for a name it does not know', async () => {
    const harness = newHarness();

    const result = await harness.run(['supa', 'start', '--stack', 'test']);

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).toContain('start --stack test');
  });

  it('forwards a start for a --stack name this checkout owns', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'start', '--stack', 'default']);

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).toContain('start --stack default');
  });

  it("forwards a start for a name that matches only another checkout's stack", async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'start', '--stack', 'foreign']);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).toContain('start --stack foreign');
  });

  it("refuses a --stack value that is another checkout's name and id prefix (exit 6)", async () => {
    for (const verb of ['start', 'stop']) {
      const harness = newHarness();
      harness.setListFixture(foreignNameShadowingIdPrefixFixture());

      const result = await harness.run(['supa', verb, '--stack', 'b']);

      expect(result.status, verb).toBe(6);
      expect(result.stdout, verb).toBe('');
      expect(result.stderr, verb).toContain('owned by /tmp/foreign-checkout');
      expect(result.stderr, verb).toContain('--stack b');
      const calls = harness.bunxCalls();
      expect(calls, verb).toContain('stack list --output-format json');
      expect(calls, verb).not.toContain(`${verb} `);
    }
  });

  it('forwards a start for an id prefix this checkout owns', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'start', '--stack', 'aaaa']);

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).toContain('start --stack aaaa');
  });

  it('refuses to start an id prefix owned by another checkout (exit 6, no spawn)', async () => {
    const variants = [
      ['start', '--stack', 'bbbb'],
      ['stack', 'start', '--stack=bbbb'],
    ];
    for (const args of variants) {
      const harness = newHarness();
      harness.setListFixture(listFixture());

      const result = await harness.run(['supa', ...args]);

      expect(result.status, args.join(' ')).toBe(6);
      expect(result.stdout, args.join(' ')).toBe('');
      expect(result.stderr, args.join(' ')).toContain('owned by /tmp/foreign-checkout');
      expect(result.stderr, args.join(' ')).toContain('--stack bbbb');
      const calls = harness.bunxCalls();
      expect(calls, args.join(' ')).toContain('stack list --output-format json');
      expect(calls, args.join(' ')).not.toContain('start ');
    }
  });

  it('refuses an ambiguous id prefix on start (exit 6, no spawn)', async () => {
    const harness = newHarness();
    harness.setListFixture(ambiguousPrefixFixture());

    const result = await harness.run(['supa', 'start', '--stack', 'a']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("'--stack a'");
    expect(result.stderr).toContain('prefix matches more than one stack');
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).not.toContain('start ');
  });

  it('refuses two different --stack names on start (exit 6, no spawn)', async () => {
    const harness = newHarness();
    harness.setListFixture(ownedPairFixture());

    const result = await harness.run(['supa', 'start', '--stack', 'one', '--stack', 'two']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("'--stack' names more than one stack");
    expect(harness.bunxCalls()).not.toContain('start ');
  });

  it('refuses a start --stack value when stack list cannot be read (exit 6, no spawn)', async () => {
    const variants = [
      ['start', '--stack', 'aaaa'],
      ['stack', 'start', '--stack=aaaa'],
    ];
    for (const args of variants) {
      const harness = newHarness();
      harness.setListFixture('not-json');
      const result = await harness.run(['supa', ...args]);
      const label = args.join(' ');

      expect(result.status, label).toBe(6);
      expect(result.stdout, label).toBe('');
      expect(result.stderr, label).toContain(
        "cannot read 'supabase stack list' to verify ownership",
      );
      expect(result.stderr, label).toContain('aaaa');
      const calls = harness.bunxCalls();
      expect(calls, label).toContain('stack list --output-format json');
      expect(calls, label).not.toContain('start ');
    }
  });

  it('refuses an empty start --workdir (exit 6, no spawn)', async () => {
    const variants = [
      ['start', '--workdir', ''],
      ['start', '--workdir='],
      ['stack', 'start', '--workdir='],
      ['db', 'start', '--workdir', ''],
    ];
    for (const args of variants) {
      const harness = newHarness();
      const result = await harness.run(['supa', ...args]);
      const label = args.join(' ');

      expect(result.status, label).toBe(6);
      expect(result.stdout, label).toBe('');
      expect(result.stderr, label).toContain("--workdir '(empty)'");
      expect(harness.bunxCalls(), label).toBe('');
    }
  });

  it('refuses a start whose --workdir is another checkout (exit 6, no spawn)', async () => {
    const harness = newHarness();

    const result = await harness.run(['supa', 'start', '--workdir', '/tmp/foreign-checkout']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--workdir');
    expect(result.stderr).toContain(REPO_ROOT);
    expect(harness.bunxCalls()).toBe('');
  });

  it('refuses a start when SUPABASE_WORKDIR is another checkout (exit 6)', async () => {
    const harness = newHarness();

    const result = await harness.run(['supa', 'db', 'start'], {
      SUPABASE_WORKDIR: '/tmp/foreign-checkout',
    });

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--workdir');
    expect(harness.bunxCalls()).toBe('');
  });

  it('allows a start workdir that resolves to this checkout', async () => {
    const harness = newHarness();

    const result = await harness.run(['supa', 'start', '--workdir', REPO_ROOT]);

    expect(result.status).toBe(0);
    expect(harness.bunxCalls()).toContain(`start --workdir ${REPO_ROOT}`);
  });

  it('still guards stop --stack stop', async () => {
    const harness = newHarness();
    harness.setListFixture({
      stacks: [
        {
          id: 'c'.repeat(64),
          name: 'stop',
          project_root: REPO_ROOT,
          branch_context: 'refs/heads/feat/env',
          runtime: 'native',
        },
      ],
    });

    const result = await harness.run(['supa', 'stop', '--stack', 'stop']);

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).toContain('stop --stack stop');
  });

  it('forwards a scoped stack stop for a stack this checkout owns', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'stop', '--stack', 'default']);

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).toContain('stop --stack default');
  });

  it('forwards a stop for an id prefix this checkout owns', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'stop', '--stack', 'aaaa']);

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).toContain('stop --stack aaaa');
  });

  it('forwards a scoped stack restart for a stack this checkout owns', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'stack', 'restart', '--stack', 'default']);

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).toContain('stack restart --stack default');
  });

  it('refuses restart without a stack scope (exit 2, no spawn)', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'restart'], { SUPABASE_STACK: '' });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--stack <name or id>');
    expect(harness.bunxCalls()).toBe('');
  });

  it('rejects restart --all (exit 2, no spawn)', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'stack', 'restart', '--all']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('restart --all');
    expect(harness.bunxCalls()).toBe('');
  });

  it("refuses to restart a name that is only another checkout's stack (exit 6)", async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'restart', '--stack', 'foreign']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--stack foreign');
    expect(result.stderr).toContain('no stack of this checkout');
    expect(harness.bunxCalls()).not.toContain('restart');
  });

  it('rejects a malformed --stack value (exit 2) and still accepts a real id prefix', async () => {
    const variants = [
      ['start', '--stack', 'bad stack'],
      ['stop', '--stack', 'bad stack'],
      ['db', 'start', '--stack', 'bad stack'],
      ['stack', 'start', '--stack=bad stack'],
    ];
    for (const args of variants) {
      const harness = newHarness();
      const result = await harness.run(['supa', ...args]);
      const label = args.join(' ');

      expect(result.status, label).toBe(2);
      expect(result.stdout, label).toBe('');
      expect(result.stderr, label).toContain(
        "--stack 'bad stack' is not a valid stack name (letters, digits, - and _).",
      );
      expect(harness.bunxCalls(), label).toBe('');
    }

    // The shape rule must not reject a legitimate id prefix: the lookup decides
    // where the value points, not the validation.
    const harness = newHarness();
    harness.setListFixture(listFixture());
    const started = await harness.run(['supa', 'start', '--stack', 'aaaa']);
    expect(started.status).toBe(0);
    expect(lastCall(harness)).toBe('start --stack aaaa');
  });

  it('rejects db reset outright (exit 2, no spawn)', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'db', 'reset']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('env:down --all');
    expect(harness.bunxCalls()).toBe('');
  });

  it('refuses a stop whose --workdir is another checkout (exit 6, no spawn)', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run([
      'supa',
      'stop',
      '--stack',
      'default',
      '--workdir',
      '/tmp/foreign-checkout',
    ]);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--workdir');
    expect(result.stderr).toContain(REPO_ROOT);
    expect(harness.bunxCalls()).toBe('');
  });

  it('refuses a restart when SUPABASE_WORKDIR is another checkout (exit 6)', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'restart', '--stack', 'default'], {
      SUPABASE_WORKDIR: '/tmp/foreign-checkout',
    });

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--workdir');
    expect(harness.bunxCalls()).toBe('');
  });

  it('allows a workdir that resolves to this checkout', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run([
      'supa',
      'stop',
      '--stack',
      'default',
      '--workdir',
      REPO_ROOT,
    ]);

    expect(result.status).toBe(0);
    expect(harness.bunxCalls()).toContain(`stop --stack default --workdir ${REPO_ROOT}`);
  });

  it('refuses to stop an id prefix owned by another checkout (exit 6)', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'stop', '--stack', 'bbbb']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('owned by /tmp/foreign-checkout');
    expect(result.stderr).toContain('--stack bbbb');
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).not.toContain('stop ');
  });

  it('refuses to stop a --stack value that is not a stack of this checkout (exit 6)', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'stop', '--stack', 'missing']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--stack missing');
    expect(result.stderr).toContain('no stack of this checkout');
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(calls).not.toContain('stop ');
  });

  it('refuses to stop when stack list cannot be read (exit 6)', async () => {
    const harness = newHarness();
    harness.setListFixture('not-json');

    const result = await harness.run(['supa', 'stop', '--stack', 'default']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("cannot read 'supabase stack list' to verify ownership");
    expect(result.stderr).toContain('--stack default');
    expect(harness.bunxCalls()).not.toContain('stop ');
  });

  it('refuses an ambiguous id prefix on stop (exit 6)', async () => {
    const harness = newHarness();
    harness.setListFixture(ambiguousPrefixFixture());

    const result = await harness.run(['supa', 'stop', '--stack', 'a']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('prefix matches more than one stack');
    expect(harness.bunxCalls()).not.toContain('stop ');
  });

  it('refuses two different --stack names on stop (exit 6)', async () => {
    const harness = newHarness();
    harness.setListFixture(ownedPairFixture());

    const result = await harness.run(['supa', 'stop', '--stack', 'one', '--stack', 'two']);

    expect(result.status).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("'--stack' names more than one stack");
    expect(harness.bunxCalls()).not.toContain('stop ');
  });

  it('refuses an empty --workdir (exit 6)', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const variants = [
      ['stop', '--stack', 'default', '--workdir', ''],
      ['stop', '--stack', 'default', '--workdir='],
    ];
    for (const args of variants) {
      const result = await harness.run(['supa', ...args]);
      expect(result.status, args.join(' ')).toBe(6);
      expect(result.stdout, args.join(' ')).toBe('');
      expect(harness.bunxCalls(), args.join(' ')).not.toContain('stop');
    }
  });

  it('refuses stop without a stack scope (exit 2, no spawn)', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'stop'], { SUPABASE_STACK: '' });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--stack <name or id>');
    expect(result.stderr).toContain('SUPABASE_STACK');
    expect(harness.bunxCalls()).toBe('');
  });

  it('rejects a stop that still carries the removed --stack-id (exit 2, no spawn)', async () => {
    const variants = [
      ['stop', '--stack-id', 'deadbeef'],
      ['stack', 'stop', '--stack-id=deadbeef'],
    ];
    for (const args of variants) {
      const harness = newHarness();
      const result = await harness.run(['supa', ...args]);
      const label = args.join(' ');

      expect(result.status, label).toBe(2);
      expect(result.stdout, label).toBe('');
      expect(result.stderr, label).toContain("'--stack-id' was removed in supabase 3.3.0");
      expect(result.stderr, label).toContain("'--stack <name or id>'");
      expect(harness.bunxCalls(), label).toBe('');
    }
  });

  it('rejects a start that still carries the removed --stack-id (exit 2, no spawn)', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'start', '--stack-id', 'deadbeef']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("'--stack-id' was removed in supabase 3.3.0");
    expect(harness.bunxCalls()).toBe('');
  });

  it('forwards a read-only command that carries --stack-id to the CLI', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'stack', 'logs', '--stack-id', 'deadbeef']);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(lastCall(harness)).toBe('stack logs --stack-id deadbeef');
  });

  it('rejects stack destroy outright (exit 2, no spawn)', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'stack', 'destroy', '--stack', 'default']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('destroy');
    expect(result.stderr).toContain('env:down --all --yes');
    expect(harness.bunxCalls()).toBe('');
  });

  it('rejects a bare destroy outright (exit 2, no spawn)', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'destroy', '--yes']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(harness.bunxCalls()).toBe('');
  });

  it('forwards a stack list unchanged', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'stack', 'list']);

    expect(result.status).toBe(0);
    expect(harness.bunxCalls().trim()).toBe('stack list');
  });
});

describe('env:supa stack selector from SUPABASE_STACK', () => {
  it('forwards a start for a SUPABASE_STACK name this checkout owns', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'start'], { SUPABASE_STACK: 'default' });

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(lastCall(harness)).toBe('start');
    // The CLI's `--stack` default is this variable: dropping it starts `default`.
    expect(lastStackSelector(harness)).toBe('default');
  });

  it('forwards a stop for a SUPABASE_STACK name this checkout owns', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'stop'], { SUPABASE_STACK: 'default' });

    expect(result.status).toBe(0);
    const calls = harness.bunxCalls();
    expect(calls).toContain('stack list --output-format json');
    expect(lastCall(harness)).toBe('stop');
    expect(lastStackSelector(harness)).toBe('default');
  });

  it('forwards a start for a SUPABASE_STACK name it does not know', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'start'], { SUPABASE_STACK: 'test' });

    expect(result.status).toBe(0);
    expect(lastCall(harness)).toBe('start');
  });

  it("refuses a SUPABASE_STACK that reaches another checkout's stack (exit 6, no spawn)", async () => {
    // `b` is the foreign stack's name and its id prefix; `bbbb` is only a prefix.
    const cases = [
      { value: 'b', fixture: foreignNameShadowingIdPrefixFixture() },
      { value: 'bbbb', fixture: listFixture() },
    ];
    for (const { value, fixture } of cases) {
      for (const verb of ['start', 'stop']) {
        const harness = newHarness();
        harness.setListFixture(fixture);
        const label = `${verb} ${value}`;

        const result = await harness.run(['supa', verb], { SUPABASE_STACK: value });

        expect(result.status, label).toBe(6);
        expect(result.stdout, label).toBe('');
        expect(result.stderr, label).toContain('owned by /tmp/foreign-checkout');
        const calls = harness.bunxCalls();
        expect(calls, label).toContain('stack list --output-format json');
        expect(calls, label).not.toContain(`${verb} `);
      }
    }
  });

  it('refuses a SUPABASE_STACK name that no stack has on stop and restart (exit 6)', async () => {
    for (const verb of ['stop', 'restart']) {
      const harness = newHarness();
      harness.setListFixture(listFixture());

      const result = await harness.run(['supa', verb], { SUPABASE_STACK: 'nobody' });

      expect(result.status, verb).toBe(6);
      expect(result.stdout, verb).toBe('');
      expect(result.stderr, verb).toContain('no stack of this checkout has that name or id prefix');
      expect(harness.bunxCalls(), verb).not.toContain(`${verb} `);
    }
  });

  it('refuses a malformed SUPABASE_STACK before forwarding (exit 2, no spawn)', async () => {
    for (const verb of ['start', 'stop']) {
      const harness = newHarness();

      const result = await harness.run(['supa', verb], { SUPABASE_STACK: 'bad stack' });

      expect(result.status, verb).toBe(2);
      expect(result.stdout, verb).toBe('');
      expect(result.stderr, verb).toContain("SUPABASE_STACK='bad stack' is not a valid stack name");
      expect(harness.bunxCalls(), verb).toBe('');
    }
  });

  it('names SUPABASE_STACK, not a typed --stack, in an env-sourced refusal', async () => {
    const cases = [
      {
        verb: 'start',
        value: 'bbbb',
        list: listFixture(),
        reason: 'owned by /tmp/foreign-checkout',
      },
      { verb: 'stop', value: 'nobody', list: listFixture(), reason: 'has that name or id prefix' },
      { verb: 'start', value: 'aaaa', list: 'not-json', reason: 'cannot read' },
    ];
    for (const { verb, value, list, reason } of cases) {
      const harness = newHarness();
      harness.setListFixture(list);
      const label = `${verb} ${value}`;

      const result = await harness.run(['supa', verb], { SUPABASE_STACK: value });

      expect(result.status, label).toBe(6);
      expect(result.stdout, label).toBe('');
      expect(result.stderr, label).toContain(`SUPABASE_STACK=${value}`);
      expect(result.stderr, label).toContain(reason);
      expect(result.stderr, label).not.toContain(`--stack ${value}`);
      expect(harness.bunxCalls(), label).not.toContain(`${verb} `);
    }
  });

  it('lets an explicit --stack win over SUPABASE_STACK', async () => {
    const harness = newHarness();
    harness.setListFixture(listFixture());

    const result = await harness.run(['supa', 'start', '--stack', 'default'], {
      SUPABASE_STACK: 'bbbb',
    });

    expect(result.status).toBe(0);
    expect(lastCall(harness)).toBe('start --stack default');
  });
});

describe('env:supa under SUPABASE_SHARED=1', () => {
  const sharedEnv = { SUPABASE_SHARED: '1', SUPABASE_SHARED_OWNER: 'qa-crew' };

  const rejected = [
    ['start'],
    ['stack', 'start'],
    ['stop'],
    ['stack', 'stop'],
    ['restart'],
    ['stack', 'restart'],
    ['destroy'],
    ['stack', 'destroy'],
    ['db', 'reset'],
    ['db', 'start'],
    ['migration', 'down'],
    ['storage', 'rm'],
  ];

  it('refuses every stop-capable or destructive form (exit 6, no spawn)', async () => {
    for (const args of rejected) {
      const harness = newHarness();
      const result = await harness.run(['supa', ...args], sharedEnv);
      const label = args.join(' ');

      expect(result.status, label).toBe(6);
      expect(result.stdout, label).toBe('');
      expect(result.stderr, label).toContain('SUPABASE_SHARED');
      expect(result.stderr, label).toContain('qa-crew');
      expect(harness.bunxCalls(), label).toBe('');
    }
  });

  it('refuses stack start (exit 6, no spawn) even behind global flags', async () => {
    const variants = [
      ['stack', 'start', '--stack', 'test'],
      ['stack', 'start'],
      ['start'],
      ['--output-format', 'json', 'stack', 'start', '--stack', 'test'],
    ];
    for (const args of variants) {
      const harness = newHarness();
      const result = await harness.run(['supa', ...args], sharedEnv);
      const label = args.join(' ');

      expect(result.status, label).toBe(6);
      expect(result.stdout, label).toBe('');
      expect(result.stderr, label).toContain('SUPABASE_SHARED');
      expect(result.stderr, label).toContain('qa-crew');
      expect(harness.bunxCalls(), label).toBe('');
    }
  });

  it('forwards stack start outside shared mode', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'stack', 'start', '--stack', 'test']);

    expect(result.status).toBe(0);
    expect(lastCall(harness)).toBe('stack start --stack test');
  });

  it('still forwards read-only forms', async () => {
    const list = newHarness();
    const listResult = await list.run(['supa', 'stack', 'list'], sharedEnv);
    expect(listResult.status).toBe(0);
    expect(list.bunxCalls().trim()).toBe('stack list');

    const status = newHarness();
    status.setStatusFixture(stoppedStackFixture());
    const statusResult = await status.run(['supa', 'stack', 'status'], sharedEnv);
    expect(statusResult.status).toBe(0);
    expect(status.bunxCalls().trim()).toBe('stack status');

    const version = newHarness();
    const versionResult = await version.run(['supa', '--version'], sharedEnv);
    expect(versionResult.status).toBe(0);
    expect(version.bunxCalls().trim()).toBe('--version');
  });

  it('rejects a non-boolean SUPABASE_SHARED before forwarding a mutation', async () => {
    const harness = newHarness();
    const result = await harness.run(['supa', 'migration', 'down'], {
      SUPABASE_SHARED: 'true',
      SUPABASE_SHARED_OWNER: 'qa-crew',
    });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('SUPABASE_SHARED must be 0 or 1');
    expect(harness.bunxCalls()).toBe('');
  });
});
