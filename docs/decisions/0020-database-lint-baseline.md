# ADR-0020: Gate database linter findings with zero tolerance

## Status

Accepted (2026-12-12). Amended the same day: the committed baseline was removed
after the findings were fixed, and the gate now fails on any finding.

## Context

A slow query traced to RLS policy shape reached staging twice: a policy called
`auth.uid()` per row (`auth_rls_initplan`) and several permissive policies ran
for one table and role (`multiple_permissive_policies`). Both are reported by
the Supabase database linter, which the hosted dashboard shows on the project's
database page. Nothing in the repo read those findings, so the next agent could
reintroduce the shape without a red check.

The local CLI cannot run them. `supabase db lint` lints PL/pgSQL function bodies
with `plpgsql_check`. The RLS rules live in `splinter`, and the local Postgres
image does not ship that extension, so the dashboard's query has to be vendored.

The schema already carried 82 findings when the gate was proposed. A gate that
failed on the current tree would be turned off on the first PR, so the first
version recorded them in `supabase/lint/baseline.json`. The fixes then landed:
unindexed foreign keys, mutable `search_path`, permissive policy overlap, the
service-only tables and the public logo bucket. The baseline is gone.

## Decision

1. **Vendor the linter.** `supabase/lint/splinter.sql` is the upstream file at
   one commit, with the commit and license in its header. The script runs it in
   one transaction; the file is a `SET`, a `DO` block and the lint query, and the
   last result set is the finding list. The hosted dashboard applies these same
   rules, so against the same schema it reports the same findings. Parity is
   limited to the enabled rules: a statistic rule and an object created outside
   the migrations are the two cases the dashboard can report and this gate
   cannot.
2. **Zero tolerance, no baseline.** Any finding fails. The linter's `cache_key`
   names the finding in the report, with the rule and the remediation link.
   There is no committed suppression file, no `--update` and no reason ledger. A
   fix removes the finding from the schema; it cannot be hidden by a diff.
3. **Run only rules a migration can change.** Four rules are excluded with a
   written reason in `EXCLUDED_RULES` (`scripts/db-lint.ts`): `unused_index`,
   `table_bloat`, `extension_versions_outdated` and `autovacuum_disabled`. Each
   reads a counter, a catalogue or a per-table maintenance setting rather than
   the schema.
4. **Exclude the deliberate definer set, and pin it elsewhere.**
   `authenticated_security_definer_function_executable` reports the policy
   helpers and app RPCs that must bypass RLS and be callable by `authenticated`.
   Revoking `EXECUTE` breaks every policy that calls a helper, and moving 600+
   references to a private schema is a larger change than the gate. The rule is
   excluded, and `__tests__/integration/db-lint-definer-set.test.ts` pins the
   exact 19 signatures against `pg_proc`, so a new definer function still fails.
5. **Prove the target is the migrated schema.** A database without
   `public.profiles`, or with no applied migration, is refused (exit 2). A
   schema-less target would return no findings and pass.
6. **Run where a migrated database exists.** The `integration` job starts the
   stack and runs `bun run db:lint` before the suites, which inject triggers of
   their own. Locally the same command reads this checkout's stack.
7. **Refuse a remote database by default.** A URL whose host is not loopback
   needs `--allow-remote`. The gate only reads, but a mistyped URL must not
   point a development check at a hosted project.

## Consequences

- A new `auth_rls_initplan`, `unindexed_foreign_keys`, `function_search_path_mutable`,
  `public_bucket_allows_listing` or similar finding fails a PR with the advisor's
  own detail and remediation link. The fix is the schema change, not an entry in
  a file.
- The schema is at zero for every enabled rule. `auth_rls_initplan`,
  `multiple_permissive_policies`, `unindexed_foreign_keys`,
  `rls_enabled_no_policy`, `function_search_path_mutable` and the bucket listing
  finding were all fixed before the baseline was deleted.
- Updating the linter is a one-file change: re-vendor the SQL. A rule that
  changes shape reports its findings directly, and the PR fixes them or adjusts
  the documented exclusion.
- The gate runs only where a stack runs: app PRs and the nightly job. A docs-,
  QA- or admin-only PR skips it, and none of them can change the schema.
- It does not judge data or query plans. A fast-looking policy that returns the
  wrong rows is a correctness bug, and the integration suites and RLS tests own
  that.

## Alternatives rejected

- **`supabase db lint`**: it runs `plpgsql_check` on function bodies. It does not
  read `pg_policies`, so it cannot see either finding that caused this ADR.
- **Static analysis of migrations**: policies are created and then `ALTER`ed
  across 252 migrations, and a later migration can fix an earlier one. Only the
  built catalogue answers what the schema is.
- **A committed baseline**: it did its job during adoption, then became a place
  where a new finding could be hidden with a one-line diff. The fixes made zero
  reachable, so the file was deleted.
- **Base-versus-head comparison**: run the linter against the base commit's
  schema and fail only on new keys. It would remove the baseline without the
  definer exclusion, but it needs a second Supabase stack per PR: a plain
  database on the same cluster lacks the `extensions` schema and roles the
  migrations need, and a DB-only stack lacks `auth`/`storage`. It remains an
  option if the zero-tolerance set ever becomes noisy.
