# ADR-0020: Gate database linter findings against a committed baseline

## Status

Accepted (2026-12-12). Tooling + CI change; no product code.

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

Three properties decide the design:

- The schema is already in scope for the app, not a greenfield database. A gate
  that fails on the current tree would be turned off on the first PR.
- A finding must be attributable: a policy that becomes a per-row call is a new
  finding, and a table that gains a third permissive policy is the same key with
  a worse detail.
- The rule set has to read the schema only. Statistics and environment rules
  describe the machine, not the migration, and a fresh database would report
  every index as unused.

## Decision

1. **Vendor the linter.** `supabase/lint/splinter.sql` is the upstream file at
   one commit, with the commit and license in its header. The script runs it in
   one transaction; the file is a `SET`, a `DO` block and the lint query, and the
   last result set is the finding list. The hosted dashboard applies these same
   rules, so against the same schema it reports the same findings. Parity is
   limited to the enabled rules: a statistic rule and an object created outside
   the migrations are the two cases the dashboard can report and this gate
   cannot.
2. **Use `cache_key` as the finding identity.** Splinter emits one row per policy,
   index, constraint or function with a stable key such as
   `auth_rls_init_plan_public_topics_own`; the key, not a line number, is what
   the baseline stores.
3. **Keep only deterministic rules.** Four rules are excluded with a written
   reason in `EXCLUDED_RULES` (`scripts/db-lint.ts`): `unused_index`,
   `table_bloat`, `extension_versions_outdated` and `autovacuum_disabled`. Each
   reads a counter, a catalogue or a per-table maintenance setting rather than
   the schema.
4. **Baseline the accepted debt.** `supabase/lint/baseline.json` lists the
   current findings with a reason and an adoption date. A finding whose key is
   absent fails the gate, and so does a listed finding whose `detail` changed —
   that is how a table gaining another permissive policy is caught while its key
   stays the same. A baseline entry with no current finding is stale: it reports
   and prunes on the next `--update`, because the object it named is gone.
5. **Require a reason to suppress.** `--update` writes the baseline and refuses
   a new finding or a changed detail without `--reason`, so an added or rewritten
   suppression is always a visible, justified line in the diff. A re-vendored
   linter refuses an old baseline until it is regenerated in the same change.
6. **Run where a migrated database exists.** The `integration` job starts the
   stack and runs `bun run db:lint` before the suites, which inject triggers of
   their own. Locally the same command reads this checkout's stack. Both this
   checkout and CI build the schema from the same migrations, so they compare
   against one baseline.
7. **Refuse a remote database by default.** A URL whose host is not loopback
   needs `--allow-remote`. The gate only reads, but a mistyped URL must not
   point a development check at a hosted project.

## Consequences

- A new `auth_rls_initplan`, `unindexed_foreign_keys`, `function_search_path_mutable`
  or similar finding fails a PR with the advisor's own detail and remediation
  link. The failure names the rule and the cache key, and the remedy is either
  the fix or a reviewed baseline entry.
- The baseline starts with 83 accepted findings: 82 accepted at adoption, plus
  the `org-logos` bucket's public-listing finding, whose entry records its own
  reason. They are visible and dated, not silent. A fix removes its entry;
  `--update` prunes it.
- Updating the linter is a two-file change: re-vendor the SQL and regenerate the
  baseline. A rule that changes shape moves details, which the gate reports as
  changed findings rather than as new ones.
- The gate runs only where a stack runs: app PRs and the nightly job. A docs-,
  QA- or admin-only PR skips it, and none of them can change the schema.
- It does not judge data or query plans. A fast-looking policy that returns the
  wrong rows is a correctness bug, and the integration suites and RLS tests own
  that.

## Alternatives rejected

- **`supabase db lint`**: it runs `plpgsql_check` on function bodies. It does not
  read `pg_policies`, so it cannot see either finding that caused this ADR.
- **Static analysis of migrations**: policies are created and then `ALTER`ed
  across 243 migrations, and a later migration can fix an earlier one. Only the
  built catalogue answers what the schema is.
- **A whole-tree threshold**: the tree already carries accepted findings. A
  count threshold either changes nothing (findings trade places) or fails every
  PR.
- **No baseline, fix everything first**: the fix is larger than this gate and
  would block the gate on unrelated work. The baseline records the debt now.
