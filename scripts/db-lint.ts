#!/usr/bin/env bun
/**
 * Database lint gate: the Supabase advisor over a migrated schema.
 *
 * The advisor reports the shapes that made an RLS query slow
 * (`auth_rls_initplan`, `multiple_permissive_policies`), missing indexes, RLS
 * that is disabled or has no policy, and a `SECURITY DEFINER` function that
 * `authenticated` can execute. Its SQL is vendored from `supabase/splinter` in
 * `supabase/lint/splinter.sql` at one commit: every rule below reads the
 * schema, so it matches a project with the same schema, not its statistics.
 *
 * There is no baseline: any finding fails the gate. The schema is at zero. The
 * five excluded rules cannot describe a migration (statistics, a catalogue, a
 * per-table setting) except the last, whose findings are all deliberate and are
 * pinned by `__tests__/integration/db-lint-definer-set.test.ts`.
 *
 * Usage: `bun scripts/db-lint.ts [--json] [--db <url>] [--allow-remote]`.
 * Exit: 0 clean, 1 findings, 2 could not run.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SPLINTER_FILE = join(ROOT, 'supabase/lint/splinter.sql');

/**
 * Rules this gate does not run. The first four read a counter, a catalogue or a
 * per-table maintenance setting instead of the schema, so on a fresh database
 * they describe the machine rather than the migration. The last one is a
 * deliberate design: every finding is a policy helper or an app RPC that must
 * bypass RLS and be callable by `authenticated`. The guard test pins the exact
 * set, so a new function still fails.
 */
export const EXCLUDED_RULES: Readonly<Record<string, string>> = {
  unused_index: 'reads pg_stat_user_indexes, so every index on a fresh database is unused',
  table_bloat: 'reads dead-tuple counters, which a fresh database does not have',
  extension_versions_outdated:
    'compares installed extensions with an upgrade catalogue, not the schema',
  autovacuum_disabled: 'a per-table maintenance setting, not a query or policy shape',
  authenticated_security_definer_function_executable:
    'every finding is a deliberate helper or RPC that must bypass RLS; pinned in ' +
    '__tests__/integration/db-lint-definer-set.test.ts',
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

/** What the migrated-schema sentinel saw on the target database. */
export interface SchemaProbe {
  /** `to_regclass('public.profiles')`, or null when the table is absent. */
  profiles: string | null;
  /** Rows the database records in `supabase_migrations.schema_migrations`. */
  migrations: number;
}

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

/**
 * Null when the target is the migrated schema. A database without it can
 * return an empty finding list, so the gate must refuse it instead of passing.
 */
export function schemaSentinelFailure(probe: SchemaProbe): string | null {
  if (probe.profiles === null) return 'public.profiles is missing';
  if (probe.migrations < 1) return 'supabase_migrations.schema_migrations is empty';
  return null;
}

export function renderReport(findings: Finding[]): string {
  if (findings.length === 0) return 'db:lint  0 finding(s)';
  return [
    `db:lint  ${findings.length} finding(s) the gate does not allow:`,
    ...findings.map(
      (finding) =>
        `  [${finding.rule}] ${finding.detail}\n    ${finding.key}\n    ${finding.remediation}`,
    ),
  ].join('\n');
}

interface Options {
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
  const known = new Set(['--db', '--allow-remote', '--json', '--help', '-h']);
  for (const arg of argv) {
    if (arg.startsWith('-') && !known.has(arg)) throw new GateError(`unknown option ${arg}`);
  }
  return {
    database: option(argv, '--db'),
    allowRemote: argv.includes('--allow-remote'),
    json: argv.includes('--json'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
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
    console.log('db:lint [--json] [--db <url>] [--allow-remote]');
    return 0;
  }

  try {
    const database = options.database ?? (await resolveDatabase());
    if (!database) {
      throw new GateError(
        'no database URL: start this checkout’s stack (`bun run env:ensure --profile db`) or pass --db',
      );
    }
    assertLocalDatabase(database, options.allowRemote);

    const findings = toFindings(await runLint(database));
    console.log(
      options.json
        ? JSON.stringify({ total: findings.length, findings }, null, 2)
        : renderReport(findings),
    );
    return findings.length > 0 ? 1 : 0;
  } catch (error) {
    return fail(error, wantsJson);
  }
}

if (import.meta.main) {
  process.exit(await main());
}
