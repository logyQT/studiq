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
 * function itself. This is a source scan rather than a behavioural test: it
 * needs no database, and it fails in both directions — a later definition that
 * returns to `INVOKER`, drops the caller guard or widens the grants is
 * reported, and a scan that finds no definition at all is reported too (a scan
 * that matches nothing must not pass). The matcher is exercised against a
 * synthetic source below, so it cannot silently stop matching.
 *
 * It reads the **newest** definition, because `CREATE OR REPLACE FUNCTION` in a
 * later migration is what the database ends up with.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.join(process.cwd(), 'supabase/migrations');
const FUNCTION_NAME = 'get_teacher_problematic_questions';

/** Every migration that (re)defines the function, oldest first. */
function definitions(): Array<{ file: string; sql: string }> {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .toSorted()
    .flatMap((file) => {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      return sql.includes(`FUNCTION public.${FUNCTION_NAME}(`) ? [{ file, sql }] : [];
    });
}

/**
 * `\s+` → one space, so a grant split across lines still matches. Line comments
 * go first: the migration header explains why the directive changed and names
 * both spellings, and a scan must read code, not prose.
 */
const flatten = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');

/**
 * What a definition must not get wrong. Kept as a plain function so the test
 * can run it over a synthetic source as well as the real one.
 */
function violations(sql: string): string[] {
  const flat = flatten(sql);
  const found: string[] = [];
  if (!/FUNCTION public\.get_teacher_problematic_questions\(/.test(sql)) {
    found.push('no definition of the function in this source');
  }
  if (!/SECURITY DEFINER/.test(flat)) found.push('the function is not SECURITY DEFINER');
  if (/SECURITY INVOKER/.test(flat)) found.push('the function is SECURITY INVOKER');
  if (!/SET search_path = ''/.test(flat)) found.push('search_path is not emptied');
  if (!/p_user_id IS DISTINCT FROM auth\.uid\(\)/.test(flat)) {
    found.push('the caller guard is missing');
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
  return found;
}

describe('get_teacher_problematic_questions definition', () => {
  it('is declared SECURITY DEFINER in the newest migration, with its guard and grants', () => {
    const all = definitions();
    expect(all.length, `no migration defines ${FUNCTION_NAME}`).toBeGreaterThan(0);

    const newest = all.at(-1)!;
    expect(violations(newest.sql), `newest definition (${newest.file})`).toEqual([]);
  });

  it('rejects a definition that returns to INVOKER', () => {
    const source = `
      CREATE OR REPLACE FUNCTION public.get_teacher_problematic_questions(
        p_user_id uuid, p_organization_id uuid DEFAULT NULL, p_bank_id uuid DEFAULT NULL
      ) RETURNS jsonb LANGUAGE plpgsql STABLE
      SECURITY INVOKER
      SET search_path = ''
      AS $$ BEGIN
        IF auth.role() IS DISTINCT FROM 'service_role'
           AND p_user_id IS DISTINCT FROM auth.uid() THEN
          RAISE EXCEPTION 'nope' USING ERRCODE = '42501';
        END IF;
        RETURN '[]'::jsonb;
      END; $$;
      REVOKE ALL ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
        FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
        TO authenticated, service_role;
    `;
    expect(violations(source)).toEqual([
      'the function is not SECURITY DEFINER',
      'the function is SECURITY INVOKER',
    ]);
  });

  it('rejects a definition without the caller guard', () => {
    const source = `
      CREATE OR REPLACE FUNCTION public.get_teacher_problematic_questions(
        p_user_id uuid, p_organization_id uuid DEFAULT NULL, p_bank_id uuid DEFAULT NULL
      ) RETURNS jsonb LANGUAGE plpgsql STABLE
      SECURITY DEFINER
      SET search_path = ''
      AS $$ BEGIN RETURN '[]'::jsonb; END; $$;
      REVOKE ALL ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
        FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
        TO authenticated, service_role;
    `;
    expect(violations(source)).toEqual(['the caller guard is missing']);
  });
});
