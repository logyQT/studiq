import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { latestShippedFunction } from '#test/integration/test-utils';

/**
 * `latestShippedFunction` installs the newest shipped body of a function, so it must read both
 * dollar-quote shapes the migrations use and must not mistake a `$function$` body for the `$$`
 * one. The real corpus carries both, and the `$$`-only scan threw on `get_due_flashcards` in
 * `20260702063644_mig.sql` (#1605).
 */

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'latest-shipped-function-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function migration(file: string, sql: string): void {
  writeFileSync(join(dir, file), `${sql}\n`);
}

describe('latestShippedFunction', () => {
  beforeEach(() => {
    // Both files write the header in upper case: the match is case-insensitive.
    migration(
      '20260101000000_first.sql',
      `CREATE OR REPLACE FUNCTION public.dollar_body()
RETURNS integer LANGUAGE sql AS $$
  SELECT 1
$$;

CREATE OR REPLACE FUNCTION public.tagged_body()
RETURNS integer LANGUAGE sql AS $function$
  SELECT 1
$function$
;`,
    );
    migration(
      '20260102000000_second.sql',
      `CREATE OR REPLACE FUNCTION public.dollar_body()
RETURNS integer LANGUAGE sql AS $$
  SELECT 2
$$;

CREATE OR REPLACE FUNCTION public.tagged_body()
RETURNS integer LANGUAGE sql AS $function$
  SELECT 2
$function$
;`,
    );
  });

  it('reads a $$ body', () => {
    const shipped = latestShippedFunction('dollar_body', dir);

    expect(shipped).toContain('SELECT 2');
    expect(shipped).not.toContain('SELECT 1');
    expect(shipped.trimEnd()).toMatch(/\$\$;$/);
  });

  it('reads a $function$ body that closes on its own line', () => {
    const shipped = latestShippedFunction('tagged_body', dir);

    expect(shipped).toContain('SELECT 2');
    expect(shipped).not.toContain('SELECT 1');
    expect(shipped.trimEnd()).toMatch(/\$function\$\n;$/);
  });

  it('keeps the last definition inside one file', () => {
    migration(
      '20260103000000_same_file.sql',
      `CREATE OR REPLACE FUNCTION public.dollar_body()
RETURNS integer LANGUAGE sql AS $$
  SELECT 3
$$;

CREATE OR REPLACE FUNCTION public.dollar_body()
RETURNS integer LANGUAGE sql AS $$
  SELECT 4
$$;`,
    );

    expect(latestShippedFunction('dollar_body', dir)).toContain('SELECT 4');
  });
});
