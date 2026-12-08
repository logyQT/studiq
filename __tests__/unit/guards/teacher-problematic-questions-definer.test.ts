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
 * exempt), `visible_students` admits only learners of an organisation where the
 * caller covers `stats.read` at `group` or stronger (or the service role), and
 * `attempt_answers` keeps, when an organization is given, only an attempt
 * stamped with that organization or an unstamped practice attempt; with no
 * organization the stamp check does not run.
 *
 * The security boundary itself is asserted against a real database (#1788) in
 * `__tests__/integration/teacher-problematic-questions-access.test.ts`.
 *
 * This file is the fast early warning, a source scan: it needs no database,
 * and it fails in both directions — a later definition that returns to
 * `INVOKER`, drops a guard or widens the grants is reported, and a scan that
 * finds no definition at all is reported too (a scan that matches nothing must
 * not pass). The matcher is exercised against a synthetic source below, so it
 * cannot silently stop matching.
 *
 * The scan reads every migration that names the function, whatever statement it
 * uses, and evaluates the newest definition plus every later statement.
 * `CREATE FUNCTION` counts as a definition, not only `CREATE OR REPLACE
 * FUNCTION`. `ALTER FUNCTION … SECURITY INVOKER`, `ALTER FUNCTION … SET
 * search_path` and `ALTER FUNCTION … RESET search_path` change the effective
 * state without a new definition, so they are rejected anywhere in the chain. A
 * grant in any migration — `GRANT EXECUTE` or `GRANT ALL`, with or without the
 * argument list, or `ON ALL FUNCTIONS IN SCHEMA public` — must hand the function
 * to `authenticated` and `service_role` only: a later migration that adds `anon`
 * or `PUBLIC` is a widening the newest definition cannot show.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.join(process.cwd(), 'supabase/migrations');
const FUNCTION_NAME = 'get_teacher_problematic_questions';
const NAME = `public\\.${FUNCTION_NAME}`;
/** `CREATE OR REPLACE FUNCTION` and a bare `CREATE FUNCTION` both define it. */
const CREATE = `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${NAME}\\s*\\(`;
const ALTER = `ALTER\\s+FUNCTION\\s+${NAME}\\s*\\(`;
const MENTION = new RegExp(`\\b${FUNCTION_NAME}\\b`, 'i');

/**
 * `\s+` → one space, so a grant split across lines still matches. Line comments
 * go first: the migration header explains why the directive changed and names
 * both spellings, and a scan must read code, not prose.
 */
const flatten = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');

/** Every migration that names the function, oldest first. */
function migrations(): Array<{ file: string; sql: string }> {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .toSorted()
    .flatMap((file) => {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      // A migration that only grants, revokes or alters the function still
      // changes it, so the chain collects it by name and not by statement.
      return MENTION.test(flatten(sql)) ? [{ file, sql }] : [];
    });
}

/** The definition in one migration, or '' when it defines nothing. */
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
    code.match(new RegExp(`(?:REVOKE|GRANT)[^;]*ON FUNCTION\\s+${NAME}\\s*\\([^;]*;`, 'gi')) ?? [];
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

/** The `attempt_answers` CTE, so its predicate is checked where it runs. */
function attemptAnswers(def: string): string {
  const start = def.indexOf('attempt_answers AS (');
  const end = def.indexOf('answer_stats AS (');
  return start === -1 || end === -1 ? '' : def.slice(start, end);
}

/**
 * The attempt predicate as one grouped expression. Its three tokens survive an
 * `OR` → `AND` swap on their own, and that swap makes the function return no
 * rows, so the boolean structure is part of the match.
 */
const ATTEMPT_PREDICATE = `(
  p_organization_id IS NULL
  OR qa.organization_id IS NULL
  OR qa.organization_id = p_organization_id
)`;

/** Whitespace-free form, so indentation and line breaks cannot hide a mismatch. */
const compact = (sql: string) => sql.replace(/\s+/g, '');

/**
 * Every grant of EXECUTE on the function must hand it to `authenticated` and
 * `service_role` only. A later migration that adds `anon` or `PUBLIC` is a
 * widening the newest definition cannot show, so the whole chain is checked.
 * Both grammars count: `GRANT ALL` grants EXECUTE like `GRANT EXECUTE` does, the
 * argument list is optional, and `ON ALL FUNCTIONS IN SCHEMA public` reaches the
 * function too.
 */
const GRANT = `GRANT\\s+(?:ALL(?:\\s+PRIVILEGES)?|EXECUTE)\\s+ON\\s+(?:FUNCTION\\s+${NAME}(?:\\s*\\([^;]*?\\))?|ALL\\s+FUNCTIONS\\s+IN\\s+SCHEMA\\s+public)\\s+TO\\s+[^;]*;`;

function grantViolations(sql: string): string[] {
  const grants = flatten(sql).match(new RegExp(GRANT, 'gi')) ?? [];
  return grants.flatMap((grant) => {
    const roles = (grant.split(/\s+TO\s+/i)[1] ?? '')
      .replace(/;$/, '')
      .split(',')
      .map((role) => role.trim().toLowerCase())
      .toSorted();
    if (roles.includes('anon') || roles.includes('public')) {
      return ['a GRANT names anon or PUBLIC'];
    }
    if (roles.join(', ') !== 'authenticated, service_role') {
      return ['a GRANT names a role other than authenticated and service_role'];
    }
    return [];
  });
}

/** `ALTER FUNCTION` shapes that change the effective state without a definition. */
function alterViolations(sql: string): string[] {
  const flat = flatten(sql);
  return (flat.match(new RegExp(`${ALTER}[^;]*;`, 'gi')) ?? []).flatMap((alter) => [
    ...(/\bSECURITY\s+INVOKER\b/i.test(alter) ? ['an ALTER FUNCTION sets SECURITY INVOKER'] : []),
    ...(/\bSET\s+search_path\b/i.test(alter) ? ['an ALTER FUNCTION sets search_path'] : []),
    ...(/\bRESET\s+(?:search_path|ALL)\b/i.test(alter)
      ? ['an ALTER FUNCTION resets search_path']
      : []),
  ]);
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
  const attempts = attemptAnswers(def);
  if (!compact(attempts).includes(compact(ATTEMPT_PREDICATE))) {
    found.push('the attempt organization predicate is not the three-branch OR');
  }
  if (
    !/GRANT EXECUTE ON FUNCTION public\.get_teacher_problematic_questions\(uuid, uuid, uuid, boolean\) TO authenticated, service_role;/i.test(
      flat,
    )
  ) {
    found.push('EXECUTE is not granted to authenticated and service_role only');
  }
  if (!/FROM PUBLIC, anon, authenticated;/.test(flat)) {
    found.push('PUBLIC and anon still hold EXECUTE');
  }
  found.push(...grantViolations(sql), ...alterViolations(sql));
  return found;
}

/**
 * A source that satisfies every rule. Each negative case below changes exactly
 * one thing, so its expected list names that change and nothing else.
 */
const VALID = `
  CREATE OR REPLACE FUNCTION public.get_teacher_problematic_questions(
    p_user_id uuid, p_organization_id uuid DEFAULT NULL, p_bank_id uuid DEFAULT NULL,
    p_personal_only boolean DEFAULT false
  ) RETURNS jsonb LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = ''
  AS $$ BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role'
       AND p_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'nope' USING ERRCODE = '42501';
    END IF;
    RETURN (
      WITH attempt_answers AS (
        SELECT sa.question_id, sa.attempt_id
        FROM public.student_answers sa
        JOIN public.quiz_attempts qa ON qa.id = sa.attempt_id
        WHERE qa.completed_at IS NOT NULL
          AND (
            p_organization_id IS NULL
            OR qa.organization_id IS NULL
            OR qa.organization_id = p_organization_id
          )
        GROUP BY sa.question_id, sa.attempt_id
      ),
      answer_stats AS (SELECT question_id FROM attempt_answers)
      SELECT jsonb_agg(om.user_id)
      FROM public.org_members om
      WHERE auth.role() = 'service_role'
         OR public.rls_caller_covers_permission(om.organization_id, 'stats.read', 'group')
    );
  END; $$;
  REVOKE ALL ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid, boolean)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid, boolean)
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

  it('grants EXECUTE to authenticated and service_role only, in every migration', () => {
    const found = migrations().flatMap(({ file, sql }) =>
      grantViolations(sql).map((violation) => `${file}: ${violation}`),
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

  it('rejects an attempt set that ignores the attempt organization', () => {
    const source = VALID.replace(
      /AND \(\s*p_organization_id IS NULL\s*OR qa\.organization_id IS NULL\s*OR qa\.organization_id = p_organization_id\s*\)/,
      '',
    );
    expect(violations(source)).toEqual([
      'the attempt organization predicate is not the three-branch OR',
    ]);
  });

  it('rejects an attempt set that drops the unstamped practice attempts', () => {
    const source = VALID.replace(/\s*OR qa\.organization_id IS NULL/, '');
    expect(violations(source)).toEqual([
      'the attempt organization predicate is not the three-branch OR',
    ]);
  });

  it('rejects an attempt predicate whose branches are ANDed together', () => {
    const source = VALID.replace(
      /\(\s*p_organization_id IS NULL\s*OR qa\.organization_id IS NULL\s*OR qa\.organization_id = p_organization_id\s*\)/,
      `(
        p_organization_id IS NULL
        AND qa.organization_id IS NULL
        AND qa.organization_id = p_organization_id
      )`,
    );
    expect(violations(source)).toEqual([
      'the attempt organization predicate is not the three-branch OR',
    ]);
  });

  it('rejects an attempt predicate with an extra always-true branch', () => {
    const source = VALID.replace(
      'OR qa.organization_id = p_organization_id',
      'OR qa.organization_id = p_organization_id OR true',
    );
    expect(violations(source)).toEqual([
      'the attempt organization predicate is not the three-branch OR',
    ]);
  });

  it('sees a definition written without OR REPLACE', () => {
    const source = VALID.replace('CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION');
    expect(violations(source)).toEqual([]);
  });

  it('rejects a GRANT EXECUTE to anon or PUBLIC', () => {
    const source = `${VALID}
      GRANT EXECUTE ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
        TO anon;`;
    expect(grantViolations(source)).toEqual(['a GRANT names anon or PUBLIC']);
  });

  it('rejects a GRANT ALL to anon', () => {
    const source = `${VALID}
      GRANT ALL ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid) TO anon;`;
    expect(grantViolations(source)).toEqual(['a GRANT names anon or PUBLIC']);
  });

  it('accepts a GRANT ALL to authenticated and service_role', () => {
    const source = `${VALID}
      GRANT ALL ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
        TO authenticated, service_role;`;
    expect(grantViolations(source)).toEqual([]);
  });

  it('rejects a grant without the argument list', () => {
    const source = `${VALID}
      GRANT EXECUTE ON FUNCTION public.get_teacher_problematic_questions TO anon;`;
    expect(grantViolations(source)).toEqual(['a GRANT names anon or PUBLIC']);
  });

  it('rejects a grant on every function in the schema', () => {
    const source = `${VALID}
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon;`;
    expect(grantViolations(source)).toEqual(['a GRANT names anon or PUBLIC']);
  });

  it('rejects a GRANT EXECUTE to another role', () => {
    const source = VALID.replace('TO authenticated, service_role;', 'TO service_role;');
    expect(grantViolations(source)).toEqual([
      'a GRANT names a role other than authenticated and service_role',
    ]);
  });

  it('rejects an ALTER FUNCTION that sets SECURITY INVOKER', () => {
    const source = `${VALID}
      ALTER FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid) SECURITY INVOKER;`;
    expect(violations(source)).toEqual(['an ALTER FUNCTION sets SECURITY INVOKER']);
  });

  it('rejects an ALTER FUNCTION that sets search_path', () => {
    const source = `${VALID}
      ALTER FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid) SET search_path = 'public';`;
    expect(violations(source)).toEqual(['an ALTER FUNCTION sets search_path']);
  });

  it('rejects an ALTER FUNCTION that resets search_path', () => {
    const source = `${VALID}
      ALTER FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid) RESET search_path;`;
    expect(violations(source)).toEqual(['an ALTER FUNCTION resets search_path']);
  });

  it('rejects an ALTER FUNCTION that resets every setting', () => {
    const source = `${VALID}
      ALTER FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid) RESET ALL;`;
    expect(violations(source)).toEqual(['an ALTER FUNCTION resets search_path']);
  });
});
