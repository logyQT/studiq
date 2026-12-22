import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../../scripts/demo-scale.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: process.env.HOME ?? '/tmp',
  LANG: process.env.LANG,
  LC_ALL: process.env.LC_ALL,
};

function run(...args: string[]) {
  return spawnSync('bun', [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', env: ENV });
}

describe('demo-scale CLI', () => {
  it('plans 29 extra copies (30x total) for the English tenant by default', () => {
    const result = run('--dry-run');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'would add 29 copies of tenant d0000000-0000-4000-8000-000000000001 (30x total)',
    );
  });

  it('accepts inline and separate --locale and --copies values with --json', () => {
    const result = run('--dry-run', '--locale=pl', '--copies', '2', '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      dryRun: {
        locale: 'pl',
        orgId: 'e0000000-0000-4000-8000-000000000001',
        copies: 2,
        totalMultiplier: 3,
      },
    });
  });

  it.each([
    {
      name: '--copies at the end of argv',
      args: ['--dry-run', '--copies'],
      expected: '--copies needs a value',
    },
    {
      name: '--copies with an empty inline value',
      args: ['--dry-run', '--copies='],
      expected: '--copies needs a value',
    },
    {
      name: '--copies before another flag',
      args: ['--dry-run', '--copies', '--json'],
      expected: '--copies needs a value',
    },
    {
      name: '--locale at the end of argv',
      args: ['--dry-run', '--locale'],
      expected: '--locale needs a value',
    },
    {
      name: '--locale with an empty inline value',
      args: ['--dry-run', '--locale='],
      expected: '--locale needs a value',
    },
    {
      name: '--locale before another flag',
      args: ['--dry-run', '--locale', '--json'],
      expected: '--locale needs a value',
    },
  ])('rejects a missing option value: $name', ({ args, expected }) => {
    const result = run(...args);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('usage: bun scripts/demo-scale.ts');
    expect(result.stderr).toContain(expected);
  });

  it('rejects an unknown locale, an invalid copy count and a stray argument', () => {
    const locale = run('--dry-run', '--locale', 'fr');
    expect(locale.status).toBe(2);
    expect(locale.stderr).toContain('unknown --locale "fr"');

    for (const copies of ['0', '100', 'abc']) {
      const result = run('--dry-run', '--copies', copies);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('--copies must be an integer from 1 to 99');
    }

    const stray = run('--dry-run', '--force');
    expect(stray.status).toBe(2);
    expect(stray.stderr).toContain('unknown argument(s): --force');
  });

  it('refuses a write run without --yes and points to --dry-run', () => {
    const result = run('--copies', '2');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('needs --yes');
    expect(result.stderr).toContain('--dry-run');
  });
});
