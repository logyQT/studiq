/**
 * Guard for #1787: `get_teacher_quiz_stats` stays a guarded SECURITY DEFINER
 * RPC, and `StatsService.getTeacherQuizStats` keeps calling it instead of
 * returning to the chunked table reads.
 *
 * The RPC reads `org_members`, `org_roles`, `quiz_attempts`,
 * `teacher_assignments` and `quizzes` without RLS, so its tenant boundary is
 * the function body and its grants: the actor is derived from `auth.uid()`
 * (marker plus no user parameter), the caller must belong to the organization
 * and cover `stats.read` at `group` (service role exempt), attempts include
 * the NULL-org practice stamp and exclude foreign stamps, and only
 * `authenticated` and `service_role` can execute it.
 *
 * The service method must make one RPC call with the active organization id
 * and no direct `.from(...)` read, `idChunks` or `learnerIds` call.
 *
 * The behaviour itself is asserted against a real database in
 * `__tests__/integration/teacher-quiz-stats-rpc.test.ts`. This file is the
 * fast source scan; its matchers are exercised against synthetic sources so
 * they cannot silently stop matching.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.join(process.cwd(), 'supabase/migrations');
const SERVICE_FILE = path.join(process.cwd(), 'packages/server/src/services/stats.service.ts');
const FUNCTION_NAME = 'get_teacher_quiz_stats';
const QUALIFIED = `public\\.${FUNCTION_NAME}`;
const CREATE = `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${QUALIFIED}\\s*\\(`;
const ALTER = `ALTER\\s+FUNCTION\\s+${QUALIFIED}\\s*\\(`;
const MENTION = new RegExp(`\\b${FUNCTION_NAME}\\b`, 'i');
const MARKER = '-- public-rpc: actor=auth.uid()';

const flatten = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');
const compact = (sql: string) => sql.replace(/\s+/g, '');

function migrations(): Array<{ file: string; sql: string }> {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .toSorted()
    .flatMap((file) => {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      return MENTION.test(flatten(sql)) ? [{ file, sql }] : [];
    });
}

function definition(sql: string): string {
  const code = sql.replace(/--[^\n]*/g, ' ');
  return code.match(new RegExp(`${CREATE}[\\s\\S]*?\\$\\$;`, 'i'))?.[0] ?? '';
}

function statements(sql: string): string {
  const code = sql.replace(/--[^\n]*/g, ' ');
  const alters = code.match(new RegExp(`${ALTER}[^;]*;`, 'gi')) ?? [];
  const grants =
    code.match(new RegExp(`(?:REVOKE|GRANT)[^;]*ON FUNCTION\\s+${QUALIFIED}\\s*\\([^;]*;`, 'gi')) ??
    [];
  return [definition(sql), ...alters, ...grants].join('\n');
}

function effectiveState(
  all: Array<{ file: string; sql: string }>,
): { file: string; sql: string; markerSql: string } | null {
  const newest = all.findLastIndex(({ sql }) => new RegExp(CREATE, 'i').test(flatten(sql)));
  if (newest === -1) return null;
  return {
    file: all[newest]!.file,
    sql: all
      .slice(newest)
      .map(({ sql }) => statements(sql))
      .join('\n'),
    markerSql: all[newest]!.sql,
  };
}

/** The marker must be the comment line directly above the newest definition. */
function hasActorMarker(rawSql: string): boolean {
  const lines = rawSql.split('\n');
  const creates = lines.flatMap((line, index) =>
    new RegExp(CREATE, 'i').test(line) ? [index] : [],
  );
  const at = creates.at(-1);
  return at !== undefined && lines[at - 1]?.trim() === MARKER;
}

const GRANT = `GRANT\\s+(?:ALL(?:\\s+PRIVILEGES)?|EXECUTE)\\s+ON\\s+(?:FUNCTION\\s+${QUALIFIED}(?:\\s*\\([^;]*?\\))?|ALL\\s+FUNCTIONS\\s+IN\\s+SCHEMA\\s+public)\\s+TO\\s+[^;]*;`;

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

function violations(sql: string, markerSql = sql): string[] {
  const def = flatten(definition(sql));
  const flat = flatten(statements(sql));
  const packed = compact(flat);
  const found: string[] = [];
  if (!new RegExp(CREATE, 'i').test(def)) {
    found.push('no definition of the function in this source');
  }
  if (!hasActorMarker(markerSql))
    found.push('the public-rpc actor marker is missing above the definition');
  if (!/SECURITY DEFINER/.test(def)) found.push('the function is not SECURITY DEFINER');
  if (/SECURITY INVOKER/.test(def)) found.push('the function is SECURITY INVOKER');
  if (!/SET search_path = ''/.test(def)) found.push('search_path is not emptied');
  if (/\bp_user_id\b/.test(flat)) found.push('the function takes or uses a p_user_id actor');
  if (!/auth\.role\(\) IS DISTINCT FROM 'service_role'/.test(flat)) {
    found.push('the service-role exemption is missing');
  }
  if (
    !packed.includes(
      compact(
        'p_organization_id NOT IN (SELECT c.organization_id FROM public.rls_caller_org_ids() c)',
      ),
    )
  ) {
    found.push('the caller organization guard is missing');
  }
  if (
    !packed.includes(
      compact("NOT public.rls_caller_covers_permission(p_organization_id, 'stats.read', 'group')"),
    )
  ) {
    found.push('the stats.read capability guard is missing');
  }
  if (
    !packed.includes(
      compact('qa.organization_id = p_organization_id OR qa.organization_id IS NULL'),
    )
  ) {
    found.push('the attempt stamp predicate is not the same-org OR NULL-org branch');
  }
  if (
    !/REVOKE ALL ON FUNCTION public\.get_teacher_quiz_stats\(uuid\) FROM PUBLIC, anon, authenticated;/i.test(
      flat,
    )
  ) {
    found.push('PUBLIC, anon and authenticated are not revoked');
  }
  if (
    !/GRANT EXECUTE ON FUNCTION public\.get_teacher_quiz_stats\(uuid\) TO authenticated, service_role;/i.test(
      flat,
    )
  ) {
    found.push('EXECUTE is not granted to authenticated and service_role only');
  }
  found.push(...grantViolations(sql), ...alterViolations(sql));
  return found;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function quizStatsMethod(source: string): string {
  const code = stripComments(source);
  const start = code.indexOf('async getTeacherQuizStats(');
  if (start === -1) return '';
  const tail = code.slice(start + 1);
  const next = tail.search(/\n\s+(?:async|private|public|protected)\s+/);
  return next === -1 ? code.slice(start) : code.slice(start, start + 1 + next);
}

function serviceViolations(source: string): string[] {
  const method = quizStatsMethod(source);
  if (method === '') return ['the getTeacherQuizStats method is missing'];
  const found: string[] = [];
  if (!/\.rpc\(\s*['"]get_teacher_quiz_stats['"]/.test(method)) {
    found.push('the method does not call the get_teacher_quiz_stats RPC');
  }
  if (!/p_organization_id\s*:\s*ctx\.activeOrgId/.test(method)) {
    found.push('the RPC call does not pass ctx.activeOrgId as p_organization_id');
  }
  if (/\.from\s*\(/.test(method)) found.push('the method reads a table directly');
  if (/\bidChunks\b/.test(method)) found.push('the method uses idChunks');
  if (/\blearnerIds\b/.test(method)) found.push('the method uses learnerIds');
  return found;
}

const VALID = `
  -- public-rpc: actor=auth.uid()
  CREATE OR REPLACE FUNCTION public.get_teacher_quiz_stats(p_organization_id uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
  AS $$ BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role' THEN
      IF p_organization_id NOT IN (SELECT c.organization_id FROM public.rls_caller_org_ids() c)
         OR NOT public.rls_caller_covers_permission(p_organization_id, 'stats.read', 'group') THEN
        RETURN '[]'::jsonb;
      END IF;
    END IF;
    RETURN (
      SELECT jsonb_agg(qa.id)
      FROM public.quiz_attempts qa
      WHERE (qa.organization_id = p_organization_id OR qa.organization_id IS NULL)
    );
  END; $$;
  REVOKE ALL ON FUNCTION public.get_teacher_quiz_stats(uuid) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.get_teacher_quiz_stats(uuid) TO authenticated, service_role;
`;

const VALID_SERVICE = `
class StatsService {
  async getTeacherQuizStats(ctx: RequestContext) {
    if (!ctx.activeOrgId || !ctx.orgRoleId) return success([]);
    const supabase = await this.clientFactory();
    const { data, error } = await supabase.rpc('get_teacher_quiz_stats', {
      p_organization_id: ctx.activeOrgId,
    });
    if (error) return toDbFailure(error);
    return success(data);
  }

  async getOther(ctx: RequestContext) {
    return this.supabase.from('quiz_attempts');
  }
}
`;

describe('get_teacher_quiz_stats RPC guard', () => {
  it('is declared SECURITY DEFINER in the newest migration, with its guards and grants', () => {
    const all = migrations();
    expect(all.length, `no migration touches ${FUNCTION_NAME}`).toBeGreaterThan(0);
    const newest = effectiveState(all);
    expect(newest, `no migration defines ${FUNCTION_NAME}`).not.toBeNull();
    expect(
      violations(newest!.sql, newest!.markerSql),
      `newest definition (${newest!.file})`,
    ).toEqual([]);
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

  it('keeps the service method on the RPC with no direct table reads or chunk helpers', () => {
    const source = fs.readFileSync(SERVICE_FILE, 'utf8');
    expect(serviceViolations(source)).toEqual([]);
  });

  it('rejects a definition without the actor marker', () => {
    const source = VALID.replace(`  ${MARKER}\n`, '');
    expect(violations(source)).toEqual([
      'the public-rpc actor marker is missing above the definition',
    ]);
  });

  it('rejects a marker that is not on the line directly above the definition', () => {
    const source = VALID.replace(`  ${MARKER}\n`, '').replace(
      'CREATE OR REPLACE FUNCTION',
      `${MARKER}\n  -- unrelated comment\n  CREATE OR REPLACE FUNCTION`,
    );
    expect(violations(source)).toEqual([
      'the public-rpc actor marker is missing above the definition',
    ]);
  });

  it('rejects a p_user_id parameter', () => {
    const source = VALID.replace(
      'p_organization_id uuid)',
      'p_organization_id uuid, p_user_id uuid)',
    );
    expect(violations(source)).toEqual(['the function takes or uses a p_user_id actor']);
  });

  it('rejects a definition that returns to INVOKER', () => {
    const source = VALID.replace('SECURITY DEFINER', 'SECURITY INVOKER');
    expect(violations(source)).toEqual([
      'the function is not SECURITY DEFINER',
      'the function is SECURITY INVOKER',
    ]);
  });

  it('rejects a definition without an empty search_path', () => {
    const source = VALID.replace("SET search_path = ''", "SET search_path = 'public'");
    expect(violations(source)).toEqual(['search_path is not emptied']);
  });

  it('rejects a definition without the service-role exemption', () => {
    const source = VALID.replace("auth.role() IS DISTINCT FROM 'service_role'", 'false');
    expect(violations(source)).toEqual(['the service-role exemption is missing']);
  });

  it('rejects a definition without the caller organization guard', () => {
    const source = VALID.replace(
      /p_organization_id NOT IN \(SELECT c\.organization_id FROM public\.rls_caller_org_ids\(\) c\)\s*OR /,
      '',
    );
    expect(violations(source)).toEqual(['the caller organization guard is missing']);
  });

  it('rejects a definition without the stats.read capability guard', () => {
    const source = VALID.replace(
      /\s*OR NOT public\.rls_caller_covers_permission\(p_organization_id, 'stats\.read', 'group'\)/,
      '',
    );
    expect(violations(source)).toEqual(['the stats.read capability guard is missing']);
  });

  it('rejects an attempt predicate that drops the NULL-org branch', () => {
    const source = VALID.replace(' OR qa.organization_id IS NULL', '');
    expect(violations(source)).toEqual([
      'the attempt stamp predicate is not the same-org OR NULL-org branch',
    ]);
  });

  it('rejects an attempt predicate whose branches are ANDed', () => {
    const source = VALID.replace(
      '(qa.organization_id = p_organization_id OR qa.organization_id IS NULL)',
      '(qa.organization_id = p_organization_id AND qa.organization_id IS NULL)',
    );
    expect(violations(source)).toEqual([
      'the attempt stamp predicate is not the same-org OR NULL-org branch',
    ]);
  });

  it('rejects a missing revoke from PUBLIC, anon and authenticated', () => {
    const source = VALID.replace(
      /REVOKE ALL ON FUNCTION public\.get_teacher_quiz_stats\(uuid\) FROM PUBLIC, anon, authenticated;/,
      '',
    );
    expect(violations(source)).toEqual(['PUBLIC, anon and authenticated are not revoked']);
  });

  it('rejects a grant to anon or PUBLIC', () => {
    const source = `${VALID}
      GRANT EXECUTE ON FUNCTION public.get_teacher_quiz_stats(uuid) TO anon;`;
    expect(grantViolations(source)).toEqual(['a GRANT names anon or PUBLIC']);
  });

  it('rejects a grant without the argument list to anon', () => {
    const source = `${VALID}
      GRANT EXECUTE ON FUNCTION public.get_teacher_quiz_stats TO anon;`;
    expect(grantViolations(source)).toEqual(['a GRANT names anon or PUBLIC']);
  });

  it('rejects a grant on every function in the schema', () => {
    const source = `${VALID}
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon;`;
    expect(grantViolations(source)).toEqual(['a GRANT names anon or PUBLIC']);
  });

  it('rejects an ALTER FUNCTION that changes the defined state', () => {
    const source = `${VALID}
      ALTER FUNCTION public.get_teacher_quiz_stats(uuid) SECURITY INVOKER;`;
    expect(violations(source)).toEqual(['an ALTER FUNCTION sets SECURITY INVOKER']);
  });

  it('accepts a valid service method even when another method reads the table', () => {
    expect(serviceViolations(VALID_SERVICE)).toEqual([]);
  });

  it('rejects a service method that returns to a direct table read', () => {
    const source = VALID_SERVICE.replace(
      "const { data, error } = await supabase.rpc('get_teacher_quiz_stats', {\n      p_organization_id: ctx.activeOrgId,\n    });",
      "const { data, error } = await supabase.from('quiz_attempts').select('id');",
    );
    expect(serviceViolations(source)).toEqual([
      'the method does not call the get_teacher_quiz_stats RPC',
      'the RPC call does not pass ctx.activeOrgId as p_organization_id',
      'the method reads a table directly',
    ]);
  });

  it('rejects a service method that uses idChunks or learnerIds', () => {
    const source = VALID_SERVICE.replace(
      'if (!ctx.activeOrgId || !ctx.orgRoleId) return success([]);',
      'if (!ctx.activeOrgId || !ctx.orgRoleId) return success([]);\n    const ids = idChunks(learnerIds([]));',
    );
    expect(serviceViolations(source)).toEqual([
      'the method uses idChunks',
      'the method uses learnerIds',
    ]);
  });
});
