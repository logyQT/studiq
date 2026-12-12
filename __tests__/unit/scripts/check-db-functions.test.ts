/**
 * The database function marker check decides whether a new `public` function is
 * a deliberate API endpoint. This file pins the marker grammar, the requirement
 * that the marker sits on the line above, and the rule that `private` functions
 * need none.
 *
 * The CLI is driven against a git fixture so the diff parser and the file
 * discovery are real, not mocked.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AddedLine } from '#root/scripts/check-db-functions';

const MODULE = fileURLToPath(new URL('../../../scripts/check-db-functions.ts', import.meta.url));

interface GateModule {
  unmarkedPublicFunctions: (
    lines: AddedLine[],
  ) => Array<{ file: string; line: number; text: string }>;
  addedLines: (ref: string, files: string[], cwd: string) => AddedLine[];
}

function load(): Promise<GateModule> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- dynamic module boundary; `scripts/**` has no alias
  return import(pathToFileURL(MODULE).href) as Promise<GateModule>;
}

const TEST_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: process.env.HOME ?? tmpdir(),
  LANG: process.env.LANG,
  LC_ALL: process.env.LC_ALL,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'check-db-functions-test',
  GIT_AUTHOR_EMAIL: 'check-db-functions-test@example.com',
  GIT_COMMITTER_NAME: 'check-db-functions-test',
  GIT_COMMITTER_EMAIL: 'check-db-functions-test@example.com',
};

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: TEST_ENV });
}

function fixture(): { repo: string; file: string } {
  const repo = mkdtempSync(join(tmpdir(), 'check-db-functions-'));
  roots.push(repo);
  git(repo, 'init', '-q');
  mkdirSync(join(repo, 'supabase/migrations'), { recursive: true });
  const file = 'supabase/migrations/001_base.sql';
  writeFileSync(join(repo, file), '-- base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  return { repo, file };
}

function lines(...texts: string[]): AddedLine[] {
  return texts.map((text, index) => ({
    file: 'supabase/migrations/002.sql',
    line: index + 1,
    text,
  }));
}

describe('unmarkedPublicFunctions', () => {
  it('flags a public function with no marker', async () => {
    const { unmarkedPublicFunctions } = await load();
    const findings = unmarkedPublicFunctions(
      lines('create or replace function public.get_teacher_stats(p_user_id uuid)'),
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]?.line).toBe(1);
  });

  it('accepts each of the three marker forms', async () => {
    const { unmarkedPublicFunctions } = await load();

    for (const marker of [
      '-- public-rpc: actor=auth.uid()',
      '-- public-rpc: target=checked by rls_caller_has_permission',
      '-- public-rpc: no-actor=catalog read',
    ]) {
      expect(unmarkedPublicFunctions(lines(marker, 'create function public.x()'))).toEqual([]);
    }
  });

  it('accepts a marker on the statement line', async () => {
    const { unmarkedPublicFunctions } = await load();

    expect(
      unmarkedPublicFunctions(lines('create function public.x() -- public-rpc: actor=auth.uid()')),
    ).toEqual([]);
  });

  it('rejects a marker with an unknown form', async () => {
    const { unmarkedPublicFunctions } = await load();

    expect(
      unmarkedPublicFunctions(lines('-- public-rpc: because', 'create function public.x()')),
    ).toHaveLength(1);
  });

  it('requires the marker immediately above, not separated by a blank line', async () => {
    const { unmarkedPublicFunctions } = await load();

    expect(
      unmarkedPublicFunctions(
        lines('-- public-rpc: actor=auth.uid()', '', 'create function public.x()'),
      ),
    ).toHaveLength(1);
  });

  it('does not require a marker for a private function', async () => {
    const { unmarkedPublicFunctions } = await load();

    expect(unmarkedPublicFunctions(lines('create function private.x()'))).toEqual([]);
  });

  it('flags a public function in any case', async () => {
    const { unmarkedPublicFunctions } = await load();

    expect(unmarkedPublicFunctions(lines('CREATE OR REPLACE FUNCTION PUBLIC.x()'))).toHaveLength(1);
  });

  it('checks every function in a file, not only the first', async () => {
    const { unmarkedPublicFunctions } = await load();

    const findings = unmarkedPublicFunctions(
      lines(
        '-- public-rpc: actor=auth.uid()',
        'create function public.a()',
        'create function public.b()',
      ),
    );

    expect(findings.map((finding) => finding.text)).toEqual(['create function public.b()']);
  });
});

describe('addedLines', () => {
  it('returns only the lines the branch adds to a tracked migration', async () => {
    const { repo, file } = fixture();
    writeFileSync(
      join(repo, file),
      '-- base\ncreate or replace function public.x() returns int language sql as $$ select 1 $$;\n',
    );

    const added = (await load()).addedLines('HEAD', [file], repo);

    expect(added.some((line) => line.text.includes('create or replace function public.x'))).toBe(
      true,
    );
    expect(added.some((line) => line.text === '-- base')).toBe(false);
  });

  it('returns every line of an untracked migration', async () => {
    const { repo } = fixture();
    const file = 'supabase/migrations/002_new.sql';
    writeFileSync(
      join(repo, file),
      'create function public.y() returns int language sql as $$ select 1 $$;\n',
    );

    const added = (await load()).addedLines('HEAD', [file], repo);

    expect(added.filter((line) => line.text.trim().length > 0)).toHaveLength(1);
    expect(added.some((line) => line.text.includes('create function public.y'))).toBe(true);
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function runGate(repo: string): number | null {
  try {
    execFileSync('bun', [MODULE, '--ref', 'HEAD'], {
      cwd: repo,
      env: TEST_ENV,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return 0;
  } catch (error) {
    return isRecord(error) && typeof error.status === 'number' ? error.status : null;
  }
}

describe('CLI', () => {
  it('exits 1 for an unmarked public function and 0 after the marker is added', () => {
    const { repo } = fixture();
    const file = 'supabase/migrations/002_new.sql';
    writeFileSync(
      join(repo, file),
      'create function public.y() returns int language sql as $$ select 1 $$;\n',
    );

    expect(runGate(repo)).toBe(1);

    writeFileSync(
      join(repo, file),
      '-- public-rpc: actor=auth.uid()\ncreate function public.y() returns int language sql as $$ select 1 $$;\n',
    );
    expect(runGate(repo)).toBe(0);
  });
});
