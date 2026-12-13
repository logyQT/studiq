/**
 * The database lint gate's decisions: which findings it runs, what it refuses
 * to read, and what a failure prints.
 *
 * Each case guards a step that could turn a finding into a pass: a dropped
 * exclusion check runs the statistic rules on a fresh database, a lenient
 * sentinel passes an unmigrated one, and an unknown-flag parser would let a
 * removed `--update` silently do nothing.
 */
import { describe, expect, it } from 'vitest';
import {
  EXCLUDED_RULES,
  type Finding,
  type RawFinding,
  assertLocalDatabase,
  parseArgs,
  renderReport,
  schemaSentinelFailure,
  toFindings,
} from '#root/scripts/db-lint';

function raw(overrides: Partial<RawFinding> = {}): RawFinding {
  return {
    name: 'auth_rls_initplan',
    level: 'WARN',
    detail: 'Table `public.topics` has a policy `own` that re-evaluates auth.uid().',
    remediation: 'https://supabase.com/docs/guides/database/database-linter?lint=0003_rls_initplan',
    cache_key: 'auth_rls_init_plan_public_topics_own',
    ...overrides,
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: 'auth_rls_initplan',
    key: 'auth_rls_init_plan_public_topics_own',
    level: 'WARN',
    detail: raw().detail,
    remediation: raw().remediation,
    ...overrides,
  };
}

describe('toFindings', () => {
  it('excludes exactly the five pinned rules, each with a written reason', () => {
    expect(Object.keys(EXCLUDED_RULES).toSorted()).toEqual([
      'authenticated_security_definer_function_executable',
      'autovacuum_disabled',
      'extension_versions_outdated',
      'table_bloat',
      'unused_index',
    ]);
    expect(Object.values(EXCLUDED_RULES).every((reason) => reason.trim().length > 0)).toBe(true);
  });

  it('runs a schema rule but drops every rule the gate excludes', () => {
    const rows = Object.keys(EXCLUDED_RULES).map((name, index) =>
      raw({ name, cache_key: `excluded_${index}` }),
    );
    rows.push(raw());

    const findings = toFindings(rows);

    expect(findings.map((item) => item.key)).toEqual(['auth_rls_init_plan_public_topics_own']);
  });

  it('drops the deliberate SECURITY DEFINER finding, which the guard test pins instead', () => {
    const rows = [
      raw({
        name: 'authenticated_security_definer_function_executable',
        cache_key: 'authenticated_security_definer_function_executable_public_rls_x',
      }),
    ];

    expect(toFindings(rows)).toEqual([]);
  });

  it('keeps one row per cache key, so a repeated finding cannot double-count', () => {
    const rows = [raw(), raw({ detail: 'the later row wins' })];

    const findings = toFindings(rows);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toBe('the later row wins');
  });
});

describe('schemaSentinelFailure', () => {
  it('refuses a database without public.profiles', () => {
    expect(schemaSentinelFailure({ profiles: null, migrations: 0 })).toBe(
      'public.profiles is missing',
    );
  });

  it('refuses a database that records no applied migration', () => {
    expect(schemaSentinelFailure({ profiles: 'public.profiles', migrations: 0 })).toBe(
      'supabase_migrations.schema_migrations is empty',
    );
  });

  it('accepts the migrated schema', () => {
    expect(schemaSentinelFailure({ profiles: 'public.profiles', migrations: 252 })).toBeNull();
  });
});

describe('assertLocalDatabase', () => {
  it('refuses a remote host unless the caller opts in', () => {
    expect(() =>
      assertLocalDatabase('postgresql://postgres:pw@db.example.com:5432/postgres', false),
    ).toThrow(/--allow-remote/);
    expect(() =>
      assertLocalDatabase('postgresql://postgres:pw@db.example.com:5432/postgres', true),
    ).not.toThrow();
  });

  it('allows a loopback database', () => {
    expect(() =>
      assertLocalDatabase('postgresql://postgres:postgres@127.0.0.1:54322/postgres', false),
    ).not.toThrow();
  });
});

describe('renderReport', () => {
  it('prints a clean run as zero findings', () => {
    expect(renderReport([])).toBe('db:lint  0 finding(s)');
  });

  it('names the rule, the detail, the key and the remediation', () => {
    const report = renderReport([finding()]);

    expect(report).toContain('1 finding(s) the gate does not allow');
    expect(report).toContain('[auth_rls_initplan]');
    expect(report).toContain(finding().detail);
    expect(report).toContain(finding().key);
    expect(report).toContain(finding().remediation);
  });
});

describe('parseArgs', () => {
  it('rejects the option that no longer exists instead of ignoring it', () => {
    expect(() => parseArgs(['--update'])).toThrow(/unknown option/);
    expect(() => parseArgs(['--reason', 'because'])).toThrow(/unknown option/);
  });

  it('rejects an unknown flag', () => {
    expect(() => parseArgs(['--jsn'])).toThrow(/unknown option/);
  });

  it('reads the database and the flags it supports', () => {
    expect(parseArgs(['--db', 'postgresql://x', '--allow-remote', '--json'])).toMatchObject({
      database: 'postgresql://x',
      allowRemote: true,
      json: true,
    });
  });
});
