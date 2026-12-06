/**
 * Guard for #1779: `get_teacher_problematic_questions` must stay `SECURITY DEFINER`.
 *
 * The function reads `student_answers` and `quiz_attempts`. Under RLS both row
 * policies run per row, and the `quiz_attempts` policy calls
 * `rls_caller_org_ids()` and up to eight `rls_caller_covers_permission()`
 * calls for every row. On a 1,200-member organization that took 8–15 s and the
 * teacher dashboard answered 500, so the function is declared `SECURITY
 * DEFINER`.
 *
 * That directive is only safe because the tenant boundary is written into the
 * function itself. The caller guard refuses a foreign `p_user_id` (service role
 * exempt), and `visible_students` admits only learners of an organisation where
 * the caller covers `stats.read` at `group` or stronger, or the service role.
 *
 * This is a source scan rather than a behavioural test: it needs no database,
 * and it fails in both directions — a later definition that returns to
 * `INVOKER`, drops a guard or widens the grants is reported, and a scan that
 * finds no definition at all is reported too (a scan that matches nothing must
 * not pass). The matcher is exercised against a synthetic source below, so it
 * cannot silently stop matching.
 *
 * The scan reads every statement that touches the function, `CREATE OR REPLACE
 * FUNCTION` and `ALTER FUNCTION`, and evaluates the newest definition plus every
 * later statement. `ALTER FUNCTION … SECURITY INVOKER` and `ALTER FUNCTION …
 * RESET search_path` change the effective state without a new definition, so
 * they are rejected anywhere in the chain.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.join(process.cwd(), 'supabase/migrations');
const FUNCTION_NAME = 'get_teacher_problematic_questions';
const CREATE = `CREATE OR REPLACE FUNCTION\\s+public\\.${FUNCTION_NAME}\\s*\\(`;
const ALTER = `ALTER FUNCTION\\s+public\\.${FUNCTION_NAME}\\s*\\(`;

/**
 * `\s+` → one space, so a grant split across lines still matches. Line comments
 * go first: the migration header explains why the directive changed and names
 * both spellings, and a scan must read code, not prose.
 */
const flatten = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');

/** Every migration that touches the function, oldest first. */
function migrations(): Array<{ file: string; sql: string }> {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .toSorted()
    .flatMap((file) => {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      return new RegExp(`(?:${CREATE}|${ALTER})`, 'i').test(flatten(sql)) ? [{ file, sql }] : [];
    });
}

/** The `CREATE OR REPLACE` block in one migration, or '' when it defines nothing. */
function definition(sql: string): string {
  const code = sql.replace(/--[^\n]*/g, ' ');
  return code.match(new RegExp(`${CREATE}[\\s\\S]*?\\$\\$;`, 'i'))?.[0] ?? '';
}

/**
 * The function's own statements in one migration: its definition, every
 * `ALTER FUNCTION` on it, and its grants. Scoping the checks to these keeps a
 * directive on another function in the same file from answering for this one.
 */
function statements(sql: string): string {
  const code = sql.replace(/--[^\n]*/g, ' ');
  const alters = code.match(new RegExp(`${ALTER}[^;]*;`, 'gi')) ?? [];
  const grants =
    code.match(
      new RegExp(
        `(?:REVOKE|GRANT)[^;]*ON FUNCTION\\s+public\\.${FUNCTION_NAME}\\s*\\([^;]*;`,
        'gi',
      ),
    ) ?? [];
  return [definition(sql), ...alters, ...grants].join('\n');
}

/**
 * The newest definition plus every later touch, so an `ALTER` that changes the
 * effective state is evaluated with the definition it changes.
 */
function effectiveState(
  all: Array<{ file: string; sql: string }>,
): { file: string; sql: string } | null {
  const newest = all.findLastIndex(({ sql }) => new RegExp(CREATE, 'i').test(flatten(sql)));
  if (newest === -1) return null;
  return {
    file: all[newest]!.file,
    sql: all
      .slice(newest)
      .map(({ sql }) => statements(sql))
      .join('\n'),
  };
}

/** `ALTER FUNCTION` shapes that change the effective state without a definition. */
function alterViolations(sql: string): string[] {
  const flat = flatten(statements(sql));
  const found: string[] = [];
  if (new RegExp(`${ALTER}[^;]*?SECURITY INVOKER`, 'i').test(flat)) {
    found.push('an ALTER FUNCTION sets SECURITY INVOKER');
  }
  if (new RegExp(`${ALTER}[^;]*?RESET search_path`, 'i').test(flat)) {
    found.push('an ALTER FUNCTION resets search_path');
  }
  return found;
}

/**
 * What a definition must not get wrong. Kept as a plain function so the test
 * can run it over a synthetic source as well as the real one.
 */
function violations(sql: string): string[] {
  const def = flatten(definition(sql));
  const flat = flatten(statements(sql));
  const found: string[] = [];
  if (!new RegExp(CREATE, 'i').test(def)) {
    found.push('no definition of the function in this source');
  }
  if (!/SECURITY DEFINER/.test(def)) found.push('the function is not SECURITY DEFINER');
  if (/SECURITY INVOKER/.test(def)) found.push('the function is SECURITY INVOKER');
  if (!/SET search_path = ''/.test(def)) found.push('search_path is not emptied');
  if (!/auth\.role\(\) IS DISTINCT FROM 'service_role'/.test(flat)) {
    found.push('the service-role exemption in the caller guard is missing');
  }
  if (!/p_user_id IS DISTINCT FROM auth\.uid\(\)/.test(flat)) {
    found.push('the caller guard is missing');
  }
  if (!/auth\.role\(\) = 'service_role'/.test(flat)) {
    found.push('the service-role branch of the capability guard is missing');
  }
  if (!/rls_caller_covers_permission\(om\.organization_id, 'stats\.read', 'group'\)/.test(flat)) {
    found.push('the stats.read capability guard is missing');
  }
  if (
    !/GRANT EXECUTE ON FUNCTION public\.get_teacher_problematic_questions\(uuid, uuid, uuid\) TO authenticated, service_role;/i.test(
      flat,
    )
  ) {
    found.push('EXECUTE is not granted to authenticated and service_role only');
  }
  if (!/FROM PUBLIC, anon, authenticated;/.test(flat)) {
    found.push('PUBLIC and anon still hold EXECUTE');
  }
  found.push(...alterViolations(sql));
  return found;
}

/**
 * A source that satisfies every rule. Each negative case below changes exactly
 * one thing, so its expected list names that change and nothing else.
 */
const VALID = `
  CREATE OR REPLACE FUNCTION public.get_teacher_problematic_questions(
    p_user_id uuid, p_organization_id uuid DEFAULT NULL, p_bank_id uuid DEFAULT NULL
  ) RETURNS jsonb LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = ''
  AS $$ BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role'
       AND p_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'nope' USING ERRCODE = '42501';
    END IF;
    RETURN (
      SELECT jsonb_agg(om.user_id)
      FROM public.org_members om
      WHERE auth.role() = 'service_role'
         OR public.rls_caller_covers_permission(om.organization_id, 'stats.read', 'group')
    );
  END; $$;
  REVOKE ALL ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
    TO authenticated, service_role;
`;

describe('get_teacher_problematic_questions definition', () => {
  it('is declared SECURITY DEFINER in the newest migration, with its guard and grants', () => {
    const all = migrations();
    expect(all.length, `no migration touches ${FUNCTION_NAME}`).toBeGreaterThan(0);

    const newest = effectiveState(all);
    expect(newest, `no migration defines ${FUNCTION_NAME}`).not.toBeNull();
    expect(violations(newest!.sql), `newest definition (${newest!.file})`).toEqual([]);
  });

  it('never changes the effective state with an ALTER in any migration', () => {
    const found = migrations().flatMap(({ file, sql }) =>
      alterViolations(sql).map((violation) => `${file}: ${violation}`),
    );
    expect(found).toEqual([]);
  });

  it('rejects a definition that returns to INVOKER', () => {
    const source = VALID.replace('SECURITY DEFINER', 'SECURITY INVOKER');
    expect(violations(source)).toEqual([
      'the function is not SECURITY DEFINER',
      'the function is SECURITY INVOKER',
    ]);
  });

  it('rejects a definition without the caller guard', () => {
    const source = VALID.replace('AND p_user_id IS DISTINCT FROM auth.uid()', 'AND true');
    expect(violations(source)).toEqual(['the caller guard is missing']);
  });

  it('rejects a caller guard without the service-role exemption', () => {
    const source = VALID.replace("auth.role() IS DISTINCT FROM 'service_role'", 'false');
    expect(violations(source)).toEqual([
      'the service-role exemption in the caller guard is missing',
    ]);
  });

  it('rejects a definition without the stats.read capability guard', () => {
    const source = VALID.replace(
      /OR public\.rls_caller_covers_permission\(om\.organization_id, 'stats\.read', 'group'\)/,
      'OR true',
    );
    expect(violations(source)).toEqual(['the stats.read capability guard is missing']);
  });

  it('rejects a capability guard without the service-role branch', () => {
    const source = VALID.replace("auth.role() = 'service_role'", 'false');
    expect(violations(source)).toEqual([
      'the service-role branch of the capability guard is missing',
    ]);
  });

  it('rejects an ALTER FUNCTION that sets SECURITY INVOKER', () => {
    const source = `${VALID}
      ALTER FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid) SECURITY INVOKER;`;
    expect(violations(source)).toEqual(['an ALTER FUNCTION sets SECURITY INVOKER']);
  });

  it('rejects an ALTER FUNCTION that resets search_path', () => {
    const source = `${VALID}
      ALTER FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid) RESET search_path;`;
    expect(violations(source)).toEqual(['an ALTER FUNCTION resets search_path']);
  });
});
