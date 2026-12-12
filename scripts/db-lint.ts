#!/usr/bin/env bun
/**
 * Database lint gate: the Supabase advisor over a migrated schema, compared
 * with a committed baseline.
 *
 * The advisor reports the shapes that made an RLS query slow
 * (`auth_rls_initplan`, `multiple_permissive_policies`), missing indexes, RLS
 * that is disabled or has no policy, and a `SECURITY DEFINER` function that
 * `authenticated` can execute. Its SQL is vendored from `supabase/splinter` in
 * `supabase/lint/splinter.sql` at one commit: every rule below reads the
 * schema, so it matches a project with the same schema, not its statistics.
 *
 * `supabase/lint/baseline.json` records the debt the schema already carries. A
 * listed `cache_key` passes; an unlisted one fails, and so does a listed
 * finding whose `detail` moved. `--update` needs a `--reason` for each finding
 * it adds or rewrites, so a suppression is always a justified line in the diff.
 *
 * Usage: `bun scripts/db-lint.ts [--json] [--db <url>] [--allow-remote]`, or
 * `--update --reason "<why>"`. Exit: 0 clean, 1 new or changed, 2 could not run.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SPLINTER_FILE = join(ROOT, 'supabase/lint/splinter.sql');
const BASELINE_FILE = join(ROOT, 'supabase/lint/baseline.json');

/** The upstream commit `supabase/lint/splinter.sql` was copied from. */
export const SPLINTER_COMMIT = 'cc529aa9d3eeffd2e64576c7591e60b22abd205c';

/**
 * Rules this gate does not run. Each reads a counter, a catalogue or a
 * per-table maintenance setting instead of the schema, so on a fresh database
 * it describes the machine rather than the migration.
 */
export const EXCLUDED_RULES: Readonly<Record<string, string>> = {
  unused_index: 'reads pg_stat_user_indexes, so every index on a fresh database is unused',
  table_bloat: 'reads dead-tuple counters, which a fresh database does not have',
  extension_versions_outdated:
    'compares installed extensions with an upgrade catalogue, not the schema',
  autovacuum_disabled: 'a per-table maintenance setting, not a query or policy shape',
};

export interface RawFinding {
  name: string;
  level: string;
  detail: string;
  remediation: string;
  cache_key: string;
}

export interface Finding {
  rule: string;
  key: string;
  level: string;
  detail: string;
  remediation: string;
}

export type BaselineEntry = Pick<Finding, 'key' | 'rule' | 'level' | 'detail'> & {
  reason: string;
  since: string;
};

export interface Baseline {
  schema: 1;
  splinter: string;
  note: string;
  entries: BaselineEntry[];
}

export interface Comparison {
  added: Finding[];
  changed: Array<{ finding: Finding; was: string }>;
  stale: BaselineEntry[];
  known: number;
}

const BASELINE_NOTE =
  'Accepted linter findings. The 82 entries accepted when the gate landed ' +
  '(2026-12-12, PR #1924) describe debt that predates it; a later entry records its own ' +
  'reason. A key here passes the gate; a finding this file does not list fails it. ' +
  'Regenerate with `bun run db:lint:update -- --reason "<why>"` and review the diff.';

class GateError extends Error {}

/** Keep only the rules this gate runs, one row per cache key. */
export function toFindings(rows: RawFinding[]): Finding[] {
  const byKey = new Map<string, Finding>();
  for (const row of rows) {
    if (Object.hasOwn(EXCLUDED_RULES, row.name)) continue;
    byKey.set(row.cache_key, {
      rule: row.name,
      key: row.cache_key,
      level: row.level,
      detail: row.detail,
      remediation: row.remediation,
    });
  }
  return [...byKey.values()].sort((left, right) => left.key.localeCompare(right.key));
}

/**
 * What the baseline does not cover. **Added** means the key is absent.
 * **Changed** means the key is present and the detail moved — the same object
 * got worse without changing its identity. **Stale** means the baseline names
 * an object the schema no longer has; it reports and costs nothing.
 */
export function compareFindings(findings: Finding[], baseline: Baseline): Comparison {
  const entries = new Map(baseline.entries.map((entry) => [entry.key, entry]));
  const current = new Set(findings.map((finding) => finding.key));
  const added: Finding[] = [];
  const changed: Comparison['changed'] = [];
  for (const finding of findings) {
    const entry = entries.get(finding.key);
    if (entry === undefined) added.push(finding);
    else if (entry.detail !== finding.detail) changed.push({ finding, was: entry.detail });
  }
  return {
    added,
    changed,
    stale: baseline.entries.filter((entry) => !current.has(entry.key)),
    known: findings.length - added.length - changed.length,
  };
}

/**
 * Whether `--update` must be told why: an added key is new debt, and a changed
 * detail is the same key made worse, which a reviewer must accept too.
 */
export function needsReason(comparison: Comparison): boolean {
  return comparison.added.length > 0 || comparison.changed.length > 0;
}

/** The next baseline, sorted. An existing entry keeps its reason and date. */
export function nextBaseline(
  previous: Baseline,
  findings: Finding[],
  reason: string | undefined,
  since: string,
): Baseline {
  const entries = new Map(previous.entries.map((entry) => [entry.key, entry]));
  const next = findings.map((finding) => {
    const prior = entries.get(finding.key);
    return {
      key: finding.key,
      rule: finding.rule,
      level: finding.level,
      detail: finding.detail,
      reason: prior?.reason ?? reason ?? '',
      since: prior?.since ?? since,
    };
  });
  return {
    schema: 1,
    splinter: SPLINTER_COMMIT,
    note: BASELINE_NOTE,
    entries: next.sort((left, right) => left.key.localeCompare(right.key)),
  };
}

/** Parse and validate the committed baseline. */
export function parseBaseline(text: string): Baseline {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new GateError(`supabase/lint/baseline.json is not JSON: ${String(error)}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new GateError('supabase/lint/baseline.json is not an object');
  }
  const value = parsed as Partial<Baseline>;
  if (value.schema !== 1 || !Array.isArray(value.entries)) {
    throw new GateError('supabase/lint/baseline.json has no schema 1 entry list');
  }
  if (value.splinter !== SPLINTER_COMMIT) {
    throw new GateError(
      `baseline.json was generated from splinter ${value.splinter ?? '(none)'} but the vendored ` +
        `file is ${SPLINTER_COMMIT}; regenerate it with --update`,
    );
  }
  return value as Baseline;
}

/** A URL this gate may read. A remote target needs an explicit opt-in. */
export function assertLocalDatabase(url: string, allowRemote: boolean): void {
  if (allowRemote) return;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new GateError(`cannot parse the database URL (${url})`);
  }
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return;
  throw new GateError(
    `refusing ${host}: this gate reads a local stack by default; pass --allow-remote to override`,
  );
}

/** What the migrated-schema sentinel saw on the target database. */
export interface SchemaProbe {
  /** `to_regclass('public.profiles')`, or null when the table is absent. */
  profiles: string | null;
  /** Rows the database records in `supabase_migrations.schema_migrations`. */
  migrations: number;
}

/**
 * Null when the target is the migrated schema. A database without it reports
 * every baseline entry as stale and no finding as new, so the gate would pass
 * without reading a schema at all.
 */
export function schemaSentinelFailure(probe: SchemaProbe): string | null {
  if (probe.profiles === null) return 'public.profiles is missing';
  if (probe.migrations < 1) return 'supabase_migrations.schema_migrations is empty';
  return null;
}

function section(title: string, rows: string[]): string[] {
  return rows.length === 0 ? [] : ['', `${title} (${rows.length}):`, ...rows];
}

export function renderReport(comparison: Comparison, total: number): string {
  const added = comparison.added.map(
    (finding) =>
      `  [${finding.rule}] ${finding.detail}\n    ${finding.key}\n    ${finding.remediation}`,
  );
  const changed = comparison.changed.map(
    ({ finding, was }) =>
      `  [${finding.rule}] ${finding.key}\n    was: ${was}\n    now: ${finding.detail}`,
  );
  const stale =
    comparison.stale.length === 0
      ? []
      : [
          '',
          `${comparison.stale.length} stale baseline ` +
            `${comparison.stale.length === 1 ? 'entry describes an object' : 'entries describe objects'} ` +
            'that are gone; `--update` prunes them.',
        ];
  const remedy =
    comparison.added.length === 0 && comparison.changed.length === 0
      ? []
      : [
          '',
          'Fix the finding, or record it with:',
          '  bun run db:lint:update -- --reason "<why this is accepted>"',
        ];
  const header =
    `db:lint  ${total} finding(s), ${comparison.known} known, ` +
    `${comparison.added.length} new, ${comparison.changed.length} changed` +
    (comparison.stale.length > 0 ? `, ${comparison.stale.length} stale` : '');
  return [
    header,
    ...section('New findings the baseline does not record', added),
    ...section('Baseline entries whose detail changed', changed),
    ...stale,
    ...remedy,
  ].join('\n');
}

interface Options {
  update: boolean;
  reason: string | undefined;
  database: string | undefined;
  allowRemote: boolean;
  json: boolean;
  help: boolean;
}

function option(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new GateError(`${name} requires a value`);
  }
  return value;
}

export function parseArgs(argv: string[]): Options {
  const known = new Set([
    '--update',
    '--reason',
    '--db',
    '--allow-remote',
    '--json',
    '--help',
    '-h',
  ]);
  for (const arg of argv) {
    if (arg.startsWith('-') && !known.has(arg)) throw new GateError(`unknown option ${arg}`);
  }
  const options: Options = {
    update: argv.includes('--update'),
    reason: option(argv, '--reason'),
    database: option(argv, '--db'),
    allowRemote: argv.includes('--allow-remote'),
    json: argv.includes('--json'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
  if (options.reason !== undefined && !options.update) {
    throw new GateError('--reason only applies with --update');
  }
  return options;
}

async function resolveDatabase(): Promise<string | undefined> {
  // The seed CLI owns discovery but imports Bun's `SQL` at load; the unit tests
  // import the pure functions above under Node, so this waits for a real run.
  const { resolveDbUrl } = await import('./seed/cli');
  return resolveDbUrl(ROOT);
}

/** The database this gate expects: a local stack the migrations built. */
const MIGRATED_STACK =
  'the database a local stack migrated; start it with `bun run env:ensure --profile db`';

async function probeSchema(sql: ReturnType<typeof postgres>): Promise<SchemaProbe> {
  const profiles = await sql<{ profiles: string | null }[]>`
    select to_regclass('public.profiles')::text as profiles
  `;
  const table = profiles[0]?.profiles ?? null;
  if (table === null) return { profiles: null, migrations: 0 };
  const migrations = await sql<{ count: number }[]>`
    select count(*)::int as count from supabase_migrations.schema_migrations
  `;
  return { profiles: table, migrations: migrations[0]?.count ?? 0 };
}

async function assertMigratedSchema(sql: ReturnType<typeof postgres>): Promise<void> {
  let probe: SchemaProbe;
  try {
    probe = await probeSchema(sql);
  } catch (error) {
    throw new GateError(
      `cannot prove --db is the migrated schema (${(error as Error).message}); ` +
        `this gate reads ${MIGRATED_STACK}`,
    );
  }
  const failure = schemaSentinelFailure(probe);
  if (failure !== null) {
    throw new GateError(`refusing --db: ${failure}; this gate reads ${MIGRATED_STACK}`);
  }
}

async function runLint(database: string): Promise<RawFinding[]> {
  const sql = postgres(database, { max: 1, connect_timeout: 15, idle_timeout: 5 });
  try {
    await assertMigratedSchema(sql);
    // The file is a SET, a DO block and the lint query. A transaction keeps the
    // `set local` in effect; the simple protocol returns one result per
    // statement, and the lint query is the last one.
    const body = readFileSync(SPLINTER_FILE, 'utf8');
    const results = await sql.begin(async (transaction) => transaction.unsafe(body));
    const rows = Array.isArray(results) ? results.at(-1) : results;
    if (!Array.isArray(rows)) throw new GateError('the linter query returned no result set');
    return rows as unknown as RawFinding[];
  } finally {
    await sql.end({ timeout: 5 });
  }
}

function fail(error: unknown, json: boolean): number {
  const message = (error as Error).message;
  if (json) console.log(JSON.stringify({ error: message }, null, 2));
  else console.error(`db:lint: ${message}`);
  return 2;
}

async function main(): Promise<number> {
  const wantsJson = process.argv.slice(2).includes('--json');
  let options: Options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    return fail(error, wantsJson);
  }
  if (options.help) {
    console.log('db:lint [--json] [--db <url>] [--allow-remote] | --update --reason "<why>"');
    return 0;
  }

  try {
    if (!existsSync(BASELINE_FILE) && !options.update) {
      throw new GateError(
        'supabase/lint/baseline.json is missing; record the current findings with ' +
          '`bun run db:lint:update -- --reason "<why this is accepted>"`',
      );
    }
    const previous = existsSync(BASELINE_FILE)
      ? parseBaseline(readFileSync(BASELINE_FILE, 'utf8'))
      : { schema: 1 as const, splinter: SPLINTER_COMMIT, note: BASELINE_NOTE, entries: [] };
    const database = options.database ?? (await resolveDatabase());
    if (!database) {
      throw new GateError(
        'no database URL: start this checkout’s stack (`bun run env:ensure --profile db`) or pass --db',
      );
    }
    assertLocalDatabase(database, options.allowRemote);

    const findings = toFindings(await runLint(database));
    const comparison = compareFindings(findings, previous);

    if (options.update) {
      if (needsReason(comparison) && !options.reason) {
        const rows = [
          ...comparison.added.map(
            (finding) => `  [${finding.rule}] ${finding.key}\n    ${finding.detail}`,
          ),
          ...comparison.changed.map(
            ({ finding, was }) =>
              `  [${finding.rule}] ${finding.key}\n    was: ${was}\n    now: ${finding.detail}`,
          ),
        ];
        throw new GateError(
          `${comparison.added.length} new and ${comparison.changed.length} changed ` +
            `finding(s) need --reason:\n${rows.join('\n')}`,
        );
      }
      const since = new Date().toISOString().slice(0, 10);
      const next = nextBaseline(previous, findings, options.reason, since);
      writeFileSync(BASELINE_FILE, `${JSON.stringify(next, null, 2)}\n`);
      console.log(
        `db:lint: baseline written: ${next.entries.length} entries ` +
          `(${comparison.added.length} added, ${comparison.changed.length} rewritten, ` +
          `${comparison.stale.length} pruned)`,
      );
      return 0;
    }

    console.log(
      options.json
        ? JSON.stringify(
            {
              total: findings.length,
              known: comparison.known,
              added: comparison.added,
              changed: comparison.changed,
              stale: comparison.stale.map((entry) => entry.key),
            },
            null,
            2,
          )
        : renderReport(comparison, findings.length),
    );
    return comparison.added.length > 0 || comparison.changed.length > 0 ? 1 : 0;
  } catch (error) {
    return fail(error, wantsJson);
  }
}

if (import.meta.main) {
  process.exit(await main());
}
