/**
 * The database lint gate's decisions: which findings it runs, what counts as
 * new, what counts as worse, and what it refuses to read.
 *
 * Each case guards a step that could turn a regression into a pass (a dropped
 * excluded-rule filter changes nothing; a dropped `detail` check lets a table
 * gain another permissive policy silently; a lenient baseline parser accepts a
 * file generated from a different upstream commit).
 */
import { describe, expect, it } from 'vitest';
import {
  EXCLUDED_RULES,
  SPLINTER_COMMIT,
  type Baseline,
  type Comparison,
  type Finding,
  type RawFinding,
  assertLocalDatabase,
  compareFindings,
  needsReason,
  nextBaseline,
  parseArgs,
  parseBaseline,
  schemaSentinelFailure,
  toFindings,
} from '#root/scripts/db-lint';

function raw(overrides: Partial<RawFinding> = {}): RawFinding {
  return {
    name: 'auth_rls_initplan',
    title: 'Auth RLS Initialization Plan',
    level: 'WARN',
    categories: ['PERFORMANCE'],
    description: '',
    detail: 'Table `public.topics` has a policy `own` that re-evaluates auth.uid().',
    remediation: 'https://supabase.com/docs/guides/database/database-linter?lint=0003_rls_initplan',
    metadata: {},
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

function baseline(entries: Baseline['entries'] = []): Baseline {
  return { schema: 1, splinter: SPLINTER_COMMIT, note: 'test', entries };
}

describe('toFindings', () => {
  it('drops a rule the gate excludes for reading a statistic instead of the schema', () => {
    const rules = Object.keys(EXCLUDED_RULES);
    expect(rules.length).toBeGreaterThan(0);
    const rows = [
      raw({ name: rules[0]!, cache_key: 'unused_index_public_topics_idx' }),
      raw({ cache_key: 'auth_rls_init_plan_public_topics_own' }),
    ];

    expect(toFindings(rows).map((row) => row.key)).toEqual([
      'auth_rls_init_plan_public_topics_own',
    ]);
  });

  it('keeps one row per cache key, so a repeated finding cannot double-count', () => {
    const rows = [raw(), raw({ detail: 'the later row wins' })];

    const findings = toFindings(rows);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toBe('the later row wins');
  });
});

describe('compareFindings', () => {
  it('reports a cache key the baseline does not list as added', () => {
    const comparison = compareFindings([finding()], baseline());

    expect(comparison.added.map((item) => item.key)).toEqual([
      'auth_rls_init_plan_public_topics_own',
    ]);
    expect(comparison.changed).toEqual([]);
  });

  it('passes a finding the baseline already lists with the same detail', () => {
    const comparison = compareFindings(
      [finding()],
      baseline([
        {
          key: finding().key,
          rule: finding().rule,
          level: 'WARN',
          detail: finding().detail,
          reason: 'r',
          since: '2026-12-12',
        },
      ]),
    );

    expect(comparison.added).toEqual([]);
    expect(comparison.changed).toEqual([]);
    expect(comparison.known).toBe(1);
  });

  it('fails a listed finding whose detail moved, because the same key got worse', () => {
    const comparison = compareFindings(
      [finding({ detail: 'three permissive policies now' })],
      baseline([
        {
          key: finding().key,
          rule: finding().rule,
          level: 'WARN',
          detail: 'two permissive policies',
          reason: 'r',
          since: '2026-12-12',
        },
      ]),
    );

    expect(comparison.added).toEqual([]);
    expect(comparison.changed).toHaveLength(1);
    expect(comparison.changed[0]?.was).toBe('two permissive policies');
    expect(comparison.changed[0]?.finding.detail).toBe('three permissive policies now');
  });

  it('reports a baseline entry with no current finding as stale and does not count it as debt', () => {
    const comparison = compareFindings(
      [],
      baseline([
        {
          key: 'gone',
          rule: 'auth_rls_initplan',
          level: 'WARN',
          detail: 'x',
          reason: 'r',
          since: '2026-12-12',
        },
      ]),
    );

    expect(comparison.stale.map((entry) => entry.key)).toEqual(['gone']);
    expect(comparison.known).toBe(0);
  });
});

describe('needsReason', () => {
  const clean: Comparison = { added: [], changed: [], stale: [], known: 1 };

  it('requires a reason for an added finding', () => {
    expect(needsReason({ ...clean, added: [finding()], known: 0 })).toBe(true);
  });

  it('requires a reason for a changed finding, which keeps its key', () => {
    expect(
      needsReason({
        ...clean,
        changed: [{ finding: finding({ detail: 'worse' }), was: 'better' }],
        known: 0,
      }),
    ).toBe(true);
  });

  it('accepts an update that only prunes stale entries', () => {
    expect(
      needsReason({
        ...clean,
        stale: [
          {
            key: 'gone',
            rule: 'auth_rls_initplan',
            level: 'WARN',
            detail: 'x',
            reason: 'r',
            since: '2026-12-12',
          },
        ],
      }),
    ).toBe(false);
  });
});

describe('nextBaseline', () => {
  it('keeps the reason and adoption date of a listed finding', () => {
    const previous = baseline([
      {
        key: finding().key,
        rule: finding().rule,
        level: 'WARN',
        detail: 'old detail',
        reason: 'accepted in #1790',
        since: '2026-01-01',
      },
    ]);
    const next = nextBaseline(previous, [finding()], undefined, '2026-12-12');

    expect(next.entries[0]).toMatchObject({
      key: finding().key,
      detail: finding().detail,
      reason: 'accepted in #1790',
      since: '2026-01-01',
    });
  });

  it('stamps a new entry with the supplied reason and date', () => {
    const next = nextBaseline(
      baseline(),
      [finding()],
      'legacy table keeps its policy',
      '2026-12-12',
    );

    expect(next.entries[0]).toMatchObject({
      reason: 'legacy table keeps its policy',
      since: '2026-12-12',
    });
  });

  it('prunes an entry the schema no longer produces', () => {
    const previous = baseline([
      {
        key: 'gone',
        rule: 'auth_rls_initplan',
        level: 'WARN',
        detail: 'x',
        reason: 'r',
        since: '2026-01-01',
      },
    ]);

    expect(nextBaseline(previous, [finding()], 'r', '2026-12-12').entries).toHaveLength(1);
  });
});

describe('schemaSentinelFailure', () => {
  it('refuses a database whose profiles table the migrations did not create', () => {
    expect(schemaSentinelFailure({ profiles: null, migrations: 0 })).toMatch(/public\.profiles/);
  });

  it('refuses a database that records no applied migration', () => {
    expect(schemaSentinelFailure({ profiles: 'public.profiles', migrations: 0 })).toMatch(
      /schema_migrations/,
    );
  });

  it('accepts the migrated schema', () => {
    expect(schemaSentinelFailure({ profiles: 'public.profiles', migrations: 243 })).toBeNull();
  });
});

describe('parseBaseline', () => {
  it('rejects a file generated from a different vendored linter commit', () => {
    const text = JSON.stringify({ schema: 1, splinter: 'deadbeef', note: '', entries: [] });

    expect(() => parseBaseline(text)).toThrow(/regenerate/);
  });

  it('accepts the committed shape', () => {
    const parsed = parseBaseline(JSON.stringify(baseline()));

    expect(parsed.schema).toBe(1);
    expect(parsed.entries).toEqual([]);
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

describe('parseArgs', () => {
  it('rejects --reason without --update', () => {
    expect(() => parseArgs(['--reason', 'because'])).toThrow(/only applies with --update/);
  });

  it('rejects an unknown flag instead of ignoring it', () => {
    expect(() => parseArgs(['--update', '--reasn', 'typo'])).toThrow(/unknown option/);
  });
});
