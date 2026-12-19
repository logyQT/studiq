# CI

GitHub Actions is the merge gate. `main` is the only long-lived branch; PRs
target it directly.

## Required checks

The `main` ruleset requires seven contexts:

- `checks`
- `unit`
- `integration`
- `e2e (chromium)`
- `qa-suite`
- `ai-suite`
- `pr-text`

`qa-suite` is an aggregate over the QA shards: the matrix job reports
`qa-suite (<shard>)` and the `qa-suite-gate` job reports `qa-suite`, so a new
shard needs no ruleset edit. The jobs a PR cannot affect are skipped with
success, which satisfies their context.

`pr-triage` is separate and currently advisory. It becomes a gate only when the
`PR_SIZE_ENFORCE` repository variable is `true` **and** the `pr-triage` check is
added to the ruleset. The check-run name is `pr-triage` because that is the job
id; the workflow is also named `pr-triage`, so the two match on purpose.

`pr-text` is a required check. It fails a pull-request title or body that names
a location on this machine (see `AGENTS.md`, Writing Style). The check-run name
is `pr-text` because that is the job id, and the workflow is also named
`pr-text`, so the two match. The workflow runs on `opened`, `edited`, `reopened`
and `synchronize`: `edited` clears a body-only fix, and `synchronize` gives the
required context a run on every new head SHA. `scripts/pr` runs the same check
for the pull requests agents create.

## Merging

`main` also requires an up-to-date head (`strict_required_status_checks_policy`),
so a merge moves the base and every other open PR is `BEHIND` again. Landing two
PRs means: update → merge → repeat.

GitHub's native merge queue cannot do this here: it is available only on
**organization-owned** repositories (public, or private on Enterprise Cloud), and
this repository is user-owned. The ruleset API rejects a `merge_queue` rule on it
(`data matches no possible input`) and GraphQL returns `mergeQueue: null`;
`verify.yml` already handles a `merge_group` run, so moving the repository under
an organization is the only missing piece.

Until then, `scripts/merge-queue.sh` serializes the same loop locally:

```bash
bun run merge:queue status   # the queue file and the verdict for each PR
bun run merge:queue once     # drain the queue, then exit (the CI/agent path)
bun run merge:queue daemon   # keep draining as the file grows
bun run merge:queue run 1234 # one PR now
```

The queue is `.dev/merge-queue.txt` (Git-ignored), one PR number per line in
landing order; `#` holds an entry. For each PR it merges only when GitHub
reports the PR `CLEAN` and `MERGEABLE` — the gate is GitHub's own
`mergeStateStatus`, so the script keeps no list of required contexts. It updates
a `BEHIND` branch first. It halts on the first conflict, draft, failed required
check or timeout rather than skipping ahead, because landing order can matter.
`DRY_RUN=1` reports what it would do without merging.

It never bypasses a gate (no `--admin`) and never merges two PRs concurrently.

### Stack pre-flight

The queue lands PRs that target `main`. A stack of PRs needs a check of its own:
GitHub prints `Blocked by a downstack pull request` for any PR whose base is the
head of an open PR, and that message does not prove the branch has its base. Run
`scripts/stack-check.sh` before the stack enters the queue:

```bash
bun run stack:check -- 1400 1401 1402   # PRs in landing order, bottom first
```

For each PR, bottom-up, it checks four things. The base is the branch below it
(`main` for the bottom PR). The head below is an ancestor of this head, compared
with `git merge-base --is-ancestor` after `git fetch origin <head>`, so no local
branch is required. The bottom PR's checks are green at the current head: every
reported check's `bucket` is `pass` or `skipping`, and a PR with no reported
check fails, so an empty list cannot read as green. The `main` ruleset covers
only the default branch, so an upper PR is not checked. The review does not
request changes, and an approval counts only for the commit it was given at
(`latestReviews` matched against `headRefOid`), because GitHub can keep
`APPROVED` after a push.

A failure names the PR and the broken condition and exits `1`; a good stack
prints one line per PR and exits `0`. Bad usage exits `2`. It reads PR state from
`gh`, does not merge, and does not use `--admin`.

## Workflows

| File                               | Trigger                                                | Role                                                          |
| ---------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------- |
| `.github/workflows/verify.yml`     | every PR, nightly 03:00 UTC, manual                    | The gate: `scope` router → `checks` + unit/integration/QA/e2e |
| `.github/workflows/pr-triage.yml`  | PR opened/synchronize/reopened/ready/labeled/unlabeled | Size and migration labels; optional budget gate               |
| `.github/workflows/pr-text.yml`    | PR opened/edited/reopened/synchronize                  | Fails a title or body that names a location on this machine   |
| `.github/workflows/cache-warm.yml` | push to `main`, manual                                 | Refreshes bun/Playwright/Next caches; not a gate              |

### `verify.yml` jobs

- `scope` — diff router. Publishes `app`, `mutation_surface`, `qa_shards` and
  `ai_suite`; docs-only, `apps/admin`-only and QA-only PRs skip the jobs they
  cannot affect. `checks` is deliberately ungated (ADR-0008).
- `checks` — `format:check`, `lint`, `review:static --rules-only` (the ast-grep
  tautology rules and their tests), `env:check`, `env:scan`, `knip`,
  `typecheck:all`, `review:changed` (shellcheck, actionlint and squawk on the
  branch's own changed files, plus the actor-marker check for a new
  exposed-schema function, see [Changed-file checks](#changed-file-checks)),
  then the duplication gate (PR: new clones vs the base branch; nightly:
  dashboard + trend report, see [Duplication](#duplication)).
- `unit` / `integration` — gated on `scope.app`. `integration` starts the stack,
  runs the [database lint](#database-lint) against the migrated schema, then runs
  the suites.
- `mutation` — the mutation gate on pull requests that touch
  `packages/server/src/**` or `apps/web/src/lib/**`. Not a required context; see
  [Mutation gate](#mutation-gate).
- `stripe-sandbox` — the dedicated Stripe test account (#1636). It runs only
  when `STRIPE_SANDBOX_ENABLED` is `true` and the run is scheduled/manual, the
  PR carries the `payments` label, or the diff touches the payment surface:
  `packages/server/src/lib/payment/**`, `services/stripe-webhook.service.ts`,
  `services/billing.service.ts`, `controllers/stripe*`, `controllers/billing*`,
  `apps/web/src/components/checkout/**`, `apps/web/src/components/billing/**`,
  `apps/web/src/lib/billing-*.ts`, the `apps/web/src/app/(frontend)/billing/**`
  page, the `apps/web/src/app/(backend)/api/v1/billing/**` and
  `api/v1/stripe/**` routes, or the suite itself. It is **not** a
  required context, so an ordinary PR never waits for Stripe.
- `qa-suite` — one runner per shard from `scope.qa_shards`; the `qa-suite-gate`
  job reports the required `qa-suite` context over the shards that ran.
- `ai-suite` — the QA cases that need a model (`__tests__/qa/AI`), run against
  the fake inference server (`scripts/fake-llm`, see
  [its design](ai/fake-inference-server.md)) so no job calls a provider. Starts
  when `scope.ai_suite` is true: the AI files, the code the chat is made of, the
  nightly run and a manual dispatch. One worker: the server's reset and journal
  are global. Files that belong to it alone never start a `qa-suite` shard.
- `e2e` — runs chromium on every app change and adds firefox and webkit on the
  nightly schedule and manual dispatch. Chromium is the only PR leg and the only
  required e2e context; `e2e (firefox)` and `e2e (webkit)` exist only on
  nightly/manual runs. The steps no-op when `scope.app` is false. Each leg builds
  and starts its own app, then Playwright only drives the browser. WebKit has
  known deferred failures (see `__tests__/KNOWN-FAILURES.json`).

CI runs its own Supabase instance per job with the native runtime; see the
`env:` block and the Supabase steps in `verify.yml`. It is not the local
`bun dev:up` stack.

## Stripe sandbox suite

The money paths that need a real provider run against a **dedicated Stripe test
account**, never the operator's dev account. The e2e and QA suites stay on the
mock driver.

### Trigger and account

- Repository variable `STRIPE_SANDBOX_ENABLED=true` turns the job on. It is
  consent, not a secret. When it is on and the secret is empty, the job **fails**
  with an explicit message: a rotated secret must not pass as a green skip.
- The job runs on `schedule`, `workflow_dispatch`, a PR labelled `payments`, or
  a PR that changes the payment surface (`packages/server/src/lib/payment/**`,
  the Stripe webhook and billing services, the Stripe/billing controllers, the
  checkout and billing components, `apps/web/src/lib/billing-*.ts`, the
  `billing` page, the `api/v1/billing/**` and `api/v1/stripe/**` routes, or
  `__tests__/stripe/**`).

The suite has one secret and five variables. All use the `<AREA>_<NAME>` naming
rule above; none may start with `GITHUB_`.

| Name                                     | Kind     | Read by                         | Notes                                                                                                                                                                                                        |
| ---------------------------------------- | -------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `STRIPE_SANDBOX_ENABLED`                 | variable | job gate                        | `true` turns it on. Consent, not a secret.                                                                                                                                                                   |
| `STRIPE_SANDBOX_SECRET_KEY`              | secret   | suite and canary                | A full `sk_test_...`; a live, restricted (`rk_test_...`) or publishable key fails loudly. Passed only to the steps that read it.                                                                             |
| `STRIPE_SANDBOX_BROWSER`                 | variable | canary gate                     | `true` runs the hosted-page canary.                                                                                                                                                                          |
| `STRIPE_SANDBOX_APP_URL`                 | variable | canary base URL, job app origin | Bare `http(s)://host[:port]`; default `http://localhost:3000`. The served port and `NEXT_PUBLIC_SITE_URL` derive from it, so the app and Stripe's return cannot drift. A browser run needs an explicit port. |
| `STRIPE_SANDBOX_PRODUCT_TAX_CODE`        | variable | bootstrap                       | Managed Payments product tax code.                                                                                                                                                                           |
| `STRIPE_SANDBOX_PORTAL_CONFIGURATION_ID` | variable | app boot check                  | A `bpc_...` value; a placeholder is enough for the canary.                                                                                                                                                   |

- `STRIPE_SANDBOX_APP_URL` rejects a value that is not a bare origin. The canary
  uses it when set and otherwise falls back to the repository's e2e app
  resolution.
- The canary uses two namespaces: `STRIPE_SANDBOX_*` configures the test (the
  key, the opt-in, the app URL); `STRIPE_*` configures the app it drives
  (`PAYMENT_DRIVER=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
  `STRIPE_PORTAL_CONFIGURATION_ID`). The job maps the sandbox secret into both.
- You can run the suite locally without the secret: every spec in
  `__tests__/stripe/` skips. In CI the validation step above refuses that state
  when `STRIPE_SANDBOX_ENABLED` is on, so a missing secret cannot pass as a
  green skip.

The suite's `ensureSandboxCatalog` is idempotent: it finds a Product by its
`studiq_plan_key` metadata and a Price by its lookup key, and creates only what
the catalog is missing. The account invariant then fails the run when the active
Products or the active Prices on those Products do not match
`subscription_plans`, including an extra Product someone added by hand (named by
id and name) or an extra yearly/one-off Price (named by id and lookup key). An
empty catalogue fails too, so two empty sets cannot pass as "no drift".

Provision the account once, from a checkout with the local stack and catalog.
`STRIPE_PRODUCT_TAX_CODE` and `STRIPE_PRODUCT_TAX_CODE_CONFIRMED=1` are
**required** for this write run, test mode included: Managed Payments needs an
eligible product tax code, and Stripe does not expose the eligible flag, so the
confirmation is the only proof.

```bash
STRIPE_SECRET_KEY="$STRIPE_SANDBOX_SECRET_KEY" \
STRIPE_PRODUCT_TAX_CODE=txcd_... \
STRIPE_PRODUCT_TAX_CODE_CONFIRMED=1 \
APP_ENV=development \
bun scripts/stripe-bootstrap.ts
```

Copy the printed `STRIPE_PORTAL_CONFIGURATION_ID=bpc_...` into the repository
variable. The suite reuses the Products and Prices on every later run. It does
not require the tax code: it only refreshes what the script already created, and
a null code never clears an existing classification. A Product the suite itself
creates on an empty account would carry no tax code, which is why the account is
provisioned once with the script.

### Run locally

```bash
# API-level suite (needs the local Supabase stack, like test:integration)
STRIPE_SANDBOX_SECRET_KEY=sk_test_... bun run test:stripe:sandbox

# Hosted Checkout canary: serve the app with the same key first
#   PAYMENT_DRIVER=stripe STRIPE_SECRET_KEY=sk_test_... \
#   STRIPE_WEBHOOK_SECRET=whsec_local_canary \
#   STRIPE_PORTAL_CONFIGURATION_ID=bpc_sandbox_local \
#   APP_ENV=test bun run env:ensure --profile web
STRIPE_SANDBOX_BROWSER=true STRIPE_SANDBOX_SECRET_KEY=sk_test_... \
  STRIPE_SANDBOX_APP_URL=http://localhost:3000 \
  bun run test:stripe:browser
```

The API suite uses test clocks for purchase, upgrade, downgrade at the boundary
and a fence-mismatch refund. Each case creates one clock, one customer and one
subscription; cleanup expires open Checkout Sessions, cancels the subscription
and deletes the test-clock customer. Products and Prices stay: they are the
catalog, and the account invariant guards them.

The browser canary is the only automated payment on Stripe's hosted page. It
seeds a paid subscription ("Plus"), chooses the next plan ("Pro") on
`/app/billing`, pays the prorated difference on the hosted page with the test
card, and asserts the plan moved, the period start did not move, one delta
`payments` row names the session, and its one-off invoice is paid. It is not part
of `bun run test:e2e`; it has its own Playwright config
(`__tests__/stripe/playwright.stripe.config.ts`) and refuses a run with no app
URL (`STRIPE_SANDBOX_APP_URL`, else the repository's e2e resolution).

## Changed-file checks

Three linters no other gate runs read the file types CodeRabbit used to cover
([ADR-0012](decisions/0012-pr-size-budget.md)): shell scripts (`shellcheck`),
workflow YAML (`actionlint`, which also runs `shellcheck` over each `run:`
block) and migrations (`squawk`). A fourth check reads the same changed
migrations for the actor marker below.

The scope is the branch's own change: the merge-base diff against the working
tree, plus untracked files. A file the branch does not touch cannot block it, so
the gate stays about the change and not the tree. An edited file is linted
whole, so its existing findings come with it. The base is the commit the run's
merge commit was built from (`pull_request.base.sha`), not the branch tip: the
tip can move after the run starts, and a moved tip has no merge base with the
checked-out commit once that tip is fetched shallow. A run with no base
(nightly, manual dispatch) skips the step; the required `checks` context still
reports.

`squawk` reads `.squawk.toml`. Its default rules price locks in downtime and
treat a dropped or renamed object as a broken client, which assumes a live
database. This app is pre-market, so those rules are off. The statements that
fail or mislead in any environment stay on: `ban-drop-database`,
`ban-char-field`, `prefer-timestamp-tz`, transaction nesting, duplicate column
assignments and the rest. The config reports nothing over the migrations on
`main`, so a red run is new code.

A changed migration that adds a function in an exposed schema — `public`,
`graphql_public`, or no schema qualifier, because an unqualified name resolves
through `search_path` to `public` — is an API endpoint, so it needs an actor
marker on the comment line above the `create [or replace] function`, or on the
statement line itself:

```sql
-- public-rpc: actor=auth.uid()
-- public-rpc: target=<why the target is checked>
-- public-rpc: no-actor=<why no user is involved>
```

A function in any other explicit schema needs none: put helpers in a non-exposed
schema (`private`), which is the follow-up in #1947. The check judges the added
lines, and reads the line above a finding so an existing marker counts; history
is not judged otherwise. It is a review aid, not a proof: a `create`
whose keyword and name are not on the added line, a name assembled by `format()`,
and a comment between `function` and the name evade it. The rule and its
rationale are [ADR-0021](decisions/0021-function-actor-binding.md).

The tools are pinned with the release asset's SHA-256 in
`scripts/check-changed-static.ts` and installed on first use into `.dev/tools`
(`STUDIQ_TOOL_CACHE` overrides the directory). A version bump changes the
version, URL and hash together.

```bash
bun run review:changed               # vs origin/main
bun run review:changed -- --ref HEAD # uncommitted work
```

Exit `0` clean, `1` findings, `2` bad usage or a tool that could not run.

## Database lint

The Supabase database linter reports the shapes that made an RLS query slow:
`auth_rls_initplan` (a policy calls `auth.uid()` per row) and
`multiple_permissive_policies` (two policies run for one table, role and
action). It also reports missing indexes, a public table without RLS, a public
bucket that allows listing, a `SECURITY DEFINER` function that `authenticated`
can execute and a function whose `search_path` is mutable.

The hosted dashboard runs this linter from `supabase/splinter`. The local CLI
does not: `supabase db lint` runs `plpgsql_check` over function bodies only, and
the Postgres image does not ship splinter. The advisor's SQL is therefore
vendored, pinned to one upstream commit, in `supabase/lint/splinter.sql`, with
the commit and license in the header.

Parity is by schema, not by server. The enabled rules read `pg_policies`,
`pg_proc`, `pg_constraint`, `pg_index` and role grants, so a fresh database
built from the same migrations reports the same findings the dashboard reports
for that schema. Two things the dashboard can show and this gate cannot: a rule
that reads statistics, project configuration or a per-table maintenance setting
(four of the five exclusions below), and an object created on a hosted project
outside the migrations. The vendored copy also moves only when it is re-vendored,
so a newer hosted rule is not enforced until then.

The gate has no baseline: any finding fails. The schema is at zero, so a new
finding is a direct failure, named by the linter's `cache_key` with the rule,
the object and the remediation link. There is no `--update` and no committed
suppression file.

The gate runs five rules fewer than the linter. `unused_index`, `table_bloat`,
`extension_versions_outdated` and `autovacuum_disabled` read a counter, a
catalogue or a per-table maintenance setting instead of the schema, so on a
freshly migrated database they describe the machine, not the migration. The
fifth, `authenticated_security_definer_function_executable`, reports the
deliberate policy helpers and app RPCs that must bypass RLS and be callable by
`authenticated`; `__tests__/integration/db-lint-definer-set.test.ts` pins the
exact 20 signatures, so a new one still fails. Each exclusion and its reason is
in `EXCLUDED_RULES` in `scripts/db-lint.ts`.

```bash
bun run db:lint             # gate against this checkout's stack
bun run db:lint -- --json   # machine output
```

`--db <url>` reads another database; a host that is not loopback also needs
`--allow-remote`. The sentinel refuses a database without `public.profiles` or
with no applied migration. It does not prove the migrations ran, so a target
that carries both still passes.

The `integration` job runs `bun run db:lint` after the stack starts and before
the suites, which inject triggers of their own. A docs-, QA- or admin-only PR
skips the job and cannot change the schema. Decision record:
[ADR-0020](decisions/0020-database-lint-baseline.md).

Exit `0` clean, `1` findings, `2` could not run (bad usage, no database, a failed
query, or a target without `public.profiles` or applied migrations).

## Mutation gate

A test can be green with and without the line it claims to guard. The suite
covers the line, the assertion runs, and the value it checks is not the value the
mutation changes — so an unpinned authorship filter, permission gate or
`SECURITY INVOKER` posture merges unnoticed. The `mutation` job deletes that
step from the review: it breaks a sampled added line one way and reports whether
any covering test noticed.

`scripts/mutate-diff.ts` (package script `mutation:diff`) reads
`git diff --unified=0 <base>...<head>` for `packages/server/src/**` and
`apps/web/src/lib/**`, applies a fixed operator table to the added lines, and
samples them per file: every changed file gets one mutant before any file gets a
second, a dropped row filter and then a condition line rank first within a file,
and ties break on `sha256(pr|file|line)`. The first `--max` (25) run; a diff with
more changed files than `--max` reports how many files it could not reach, and
`--max` must exceed the changed-file count for the run to cover the diff.

A row breaks the sampled occurrence alone. Its text grows with the neighbouring
lines until it occurs once in the file, so a line that also stands elsewhere
cannot borrow a kill from a copy nobody sampled: `KILLED` means the tests pin
that line. The operator table covers token swaps, a dropped row filter from a
builder chain, and a one-line negated guard whose condition becomes `false`
(`if (!(await can(ctx, P.X))) return …;` — the shape #1719 added).

Each mutant runs **every** unit test that reaches the module through the static
import graph, in one vitest invocation, with a 60 s budget; `scripts/mutate.ts`
does the break, the run and the revert, so there is one mutation implementation.
A `SURVIVED` therefore means every covering test passed with the line broken.

The job fails on a `SURVIVED` row, on an `ERROR` row (a timeout, no report, a
failed revert) and on a row the 12-minute cap cut before it ran — an error is
never a pass, and neither is a row nobody judged. `UNCOVERED` (no unit test
reaches the module) is reported and does not fail in v1. A skipped job — a docs,
admin or QA-only PR — reports success, the same shape as every other leg.

The job writes the NDJSON rows and a markdown table: the artifact
`mutation-report` holds both, and the table is appended to the run's step summary.
It is **not** a required context; the ruleset change is the operator's step once
the gate has earned it. Plan, operator table and roll-out:
[docs/plans/mutation-ci.md](plans/mutation-ci.md).

```bash
bun run mutation:diff -- --base origin/main --head HEAD --max 5
```

Exit `0` clean, `1` a survivor, an error or an unjudged row, `2` bad usage or a
precondition such as a dirty worktree.

## Flaky tests

A test that fails and then passes on retry is a **green leg**, so nothing used to
record it: the `line` reporter put a count in the job log and artifacts were
uploaded only `if: failure()`. Every Playwright step now runs
`--reporter=line,json` and uploads `test-results/` with `always()`, and writes a
**Flaky tests** table to the job summary — a flaky attempt's trace is in the
artifact too, because `trace: 'on-first-retry'` writes it for exactly those runs.

Both `PLAYWRIGHT_JSON_OUTPUT_DIR` and `PLAYWRIGHT_JSON_OUTPUT_NAME` are set, and
that is not redundant: Playwright resolves a bare `..._NAME` against the **config
file's** directory, so the QA runner (`__tests__/qa/playwright.qa.config.ts`)
would write its report to `__tests__/qa/test-results/`, where neither the summary
step nor the upload looks. `..._DIR` is resolved against the working directory.

`bun run flaky` (`scripts/flaky-report.ts`) reads those reports and ranks what
wobbles. It is built to be called by an agent, so the exit code is the verdict and
stdout is data:

```bash
bun run flaky                       # this checkout's test-results/ → JSON verdict
bun run flaky -- --text             # same, as a table
bun run flaky -- --runs 20          # last 20 verify runs, downloaded via gh
bun run flaky -- --runs 20 --branch main   # same, restricted to one branch
bun run flaky -- --dir path/to/dir  # any directory of reports (combines with --runs)
bun run flaky -- --summary          # GitHub step summary (what CI runs)
```

| exit | meaning                                                                    |
| ---- | -------------------------------------------------------------------------- |
| `0`  | no flakes in anything it could read                                        |
| `1`  | at least one flaky test, or a test that **failed** in the reports read     |
| `2`  | bad usage, or `--runs` could not list or download runs                     |
| `3`  | no Playwright report found — "clean" would be a lie, so it does not say it |

`--summary` always exits `0`: it displays on a leg that may already be red for an
unrelated reason, and it must not decide. The table above describes the query
modes (`--text`, and the default JSON).

"Failed" means the test was still red after every retry **in at least one of the
reports read** — with `--runs 20`, that can be a run from three weeks ago. The
payload dates the read: `reports.earliest`/`reports.latest` are the reports'
`stats.startTime`, and the text and summary modes print the same span. Read
`failed`/`seenIn` and `lastError` for when, rather than treating `verdict:
"failing"` as "red right now". For the same reason, a stale `test-results/` left
by an earlier run is read as current — check the span before believing a verdict.

**No local run produces a report by default** (`test:e2e` keeps the html reporter,
`test:qa` uses `list`), so a local `bun run flaky` answers `3`: nothing was
checked. Either read CI (`--runs N`, the better signal — flakes need CI's load) or
replay the suite with `--reporter=line,json` and

```bash
PLAYWRIGHT_JSON_OUTPUT_DIR=test-results PLAYWRIGHT_JSON_OUTPUT_NAME=e2e.json \
  bunx playwright test --reporter=line,json
```

Each entry carries `flaky`/`failed` counts per `seenIn` runs, the slowest failed
attempt (the signal that separates a slow-but-legitimate wait from a race) and a
`reproduce` command with `--repeat-each=5 --retries=0`, since the ledger already
knows the test is unreliable and the replay is for reproducing the failure. QA
cases replay through `-c __tests__/qa/playwright.qa.config.ts`; without it the
root config's `testDir` would not find the spec. Downloads are cached in
`.tmp/flaky/<runId>/` (only this repo's `playwright-report-*`/`qa-suite-report-*`/
`ai-suite-report` artifacts, marked complete when the download finishes so a
partial one is retried), so a repeat call re-reads instead of re-downloading.

Raising the shared action budget (see `playwright/base.ts`) moves the threshold,
it does not remove flakes — the ledger's counts across runs are what tell you
whether a spec is genuinely fast with a slow tail or waiting on something real.

## Duplication

[jscpd](https://jscpd.dev) (pinned in `devDependencies`, configured by
`.jscpd.json`) guards against copy/pasted code in `apps/web/src`, `packages` and
`scripts`. `__tests__` and `apps/admin` are deliberately out of scope for now:
their setup code repeats on purpose, and every other gate already treats admin
as outside the product. Vendored shadcn components, the generated database
types and the i18n message JSON are ignored in the config.

The gate is **new clones only**, so it works on a codebase that already has
duplication (measured at ~6% when this landed) without a baseline file to
maintain:

- **Pull request** — `scripts/dup-baseline.ts --ref origin/<base>`. The gate
  scans the base ref's tree (`git worktree`, that tree's own `.jscpd.json`) and
  the working tree with jscpd in JSON mode, then compares the reports itself. A
  clone is identified by its **normalised block** (whitespace- and
  comment-insensitive) and **the files that hold it** — never by a line number,
  and never by the file pair jscpd reported: jscpd pairs a block shared by
  several files with whichever two detection meets first, so one edit re-pairs
  it and `--baseline-from-ref` calls the new pair new. On PR #1398 that produced
  **9** "new" clones, only 1 of them real. A clone is new iff a file of its pair
  changed and the base did not already hold that block in both files, which
  keeps a copy of any existing route (duplicated or not) red while a re-pairing
  stays quiet. Measured on that PR: **9 → 1**. Exit `0` clean, `1` new clones,
  `2` the comparison could not run.
- **Nightly / manual dispatch** — `--dashboard --history --threshold 6.5`. The
  dashboard prints health, size, duplication, complexity and dead code;
  `--history` recomputes the last 30 commits' trend from git, so nothing is
  stored. The Markdown report goes to the run summary and the whole report
  directory is uploaded as the `jscpd-dashboard` artifact (90 days). Lower the
  threshold as the number drops.
- **Dead-code entry points** — the dashboard builds its import graph from
  `deadCode.entry` in `.jscpd.json`. Next.js file conventions
  (`app/**/page.tsx`, `layout.tsx`, `route.ts`, …), `proxy.ts`,
  `i18n/request.ts` and the operator scripts (`check-*.ts`, `qa-*.ts`,
  `load-test/*.ts`, …) are entry points by definition, not dead code. The globs
  are matched relative to each scan root (`proxy.ts`, not
  `apps/web/src/proxy.ts`). Without them 19 live files read as dead — 3.4%
  instead of 0.2% — and the health score shows C 64 instead of B 70.
- **Hooks** — `pre-commit` runs `bun run dup:changed` (working tree vs `HEAD`)
  and `pre-push` runs `bun run dup:base` (the same comparison as CI against
  `origin/main`); both are `scripts/dup-baseline.ts --ref <ref>`, so the local
  verdict and the CI one cannot disagree about what "new" means. Hooks are local
  feedback; the CI step is the actual gate, so `git push --no-verify` still gets
  caught.

Locally, `bun run dup` scans the whole configured scope (console report),
`bun run dup:changed` lists clones new against `HEAD`, and `bun run dup:base`
lists new clones against `origin/main`. `--threshold` is
deliberately **not** in `.jscpd.json`: it is whole-tree and would fail the
changed/new-clone runs on the duplication that already exists.

**SARIF / GitHub code scanning is deferred.** jscpd can emit SARIF
(`--reporters sarif`) for the Security tab, but it reports _every_ clone: 467
results today (3 `error`, 464 `warning`), which would open a large warning
backlog. Revisit when there is appetite to triage it, most likely on the nightly
run only.

## Repository variables

GitHub: **Settings → Secrets and variables → Actions → Variables**.

**Naming.** A repository variable or secret takes the same `<AREA>_<NAME>` shape
as an app env key: `PR_SIZE_LIMIT`, `STRIPE_SANDBOX_ENABLED`. The `GITHUB_`
prefix is reserved for GitHub's own context, and a secret name must not start
with it ([GitHub's naming rules](https://docs.github.com/en/actions/reference/security/secrets#naming-your-secrets)),
so repo-owned knobs never use it. The prefix names the area, not the platform.

The values are GitHub-only. The workflow maps each one into the process env the
job needs (`vars.STRIPE_SANDBOX_ENABLED` gates the job; the secret becomes
`STRIPE_SANDBOX_SECRET_KEY` in the two steps that read it). A local run sets the
same process-env names in `.env.local` or on the command line.

Variables are plaintext and **not masked**. Never put a secret in this tab.

| Name                                     | Default                         | Effect                                                                                                                                         |
| ---------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `PR_SIZE_ENFORCE`                        | unset (`false`)                 | `pr-triage` fails an over-budget PR unless it carries `size:exception`. Must be the literal string `true`.                                     |
| `PR_SIZE_LIMIT`                          | `400`                           | Reviewable-line budget passed to `scripts/pr-triage.ts` as `--limit`. Positive integer; set `300` to tighten.                                  |
| `STRIPE_SANDBOX_ENABLED`                 | unset (`false`)                 | Opt in to the dedicated Stripe sandbox job. Must be the literal string `true`.                                                                 |
| `STRIPE_SANDBOX_BROWSER`                 | unset (`false`)                 | Also run the one hosted Checkout browser canary. Must be the literal string `true`.                                                            |
| `STRIPE_SANDBOX_APP_URL`                 | unset (`http://localhost:3000`) | The app origin the canary drives and the job serves. Its port and `NEXT_PUBLIC_SITE_URL` derive from it; a browser run needs an explicit port. |
| `STRIPE_SANDBOX_PRODUCT_TAX_CODE`        | unset                           | Managed Payments product tax code passed to the suite's idempotent bootstrap.                                                                  |
| `STRIPE_SANDBOX_PORTAL_CONFIGURATION_ID` | unset                           | A `bpc_...` value for the browser canary's app boot check.                                                                                     |

`PR_SIZE_ENFORCE` only blocks a merge when the `pr-triage` check is also
required in the `main` ruleset. A non-numeric `PR_SIZE_LIMIT` is ignored with a
workflow warning and the default `400` is used.

## Secrets

The product jobs use `PAYMENT_DRIVER=mock`; the only workflow secret is
`STRIPE_SANDBOX_SECRET_KEY`, read by the opt-in `stripe-sandbox` job. It belongs
in **Settings → Secrets and variables → Actions → Secrets** (or an
`environment:` with reviewers). Never echo it. A fork PR cannot see it, so the
sandbox job stays skipped there. See [Stripe sandbox suite](#stripe-sandbox-suite)
for the account and the local workflow.

## Pinned versions

- Bun: `BUN_VERSION` in `verify.yml`, `cache-warm.yml`, `pr-triage.yml` and
  `pr-text.yml`.
  It is a **canary** (`1.4.5-canary.*`): stable Bun 1.4.5 ships `bun fmt` and
  `bun check` but not `bun lint`, which the repo's lint gate needs.
  Keeping these in step with the version pinned in `scripts/check-bun-version.ts`
  is **manual**: that script only enforces the local minimum and does not read
  workflow files.
- Actions: pinned major versions (`actions/checkout@v7`, ...). A new
  third-party action needs a pinned version and a note explaining why.
- shellcheck `0.11.0`, actionlint `1.7.12`, squawk `2.74.0`:
  `scripts/check-changed-static.ts` holds each version, release URL and
  SHA-256 for the Linux and macOS assets. Another platform reports that no
  build exists rather than downloading an unverified one.

## Local equivalents

The `checks` job is:

```bash
bun run format:check
bun run lint
bun run review:static -- --rules-only
bun run env:check
bun run env:scan
bun run knip
bun run typecheck:all
bun run review:changed
bun run dup:base
```

| CI job           | Local                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| `unit`           | `bun run test:unit`                                                                                  |
| `integration`    | `bun run test:integration` (local Supabase)                                                          |
| `stripe-sandbox` | `STRIPE_SANDBOX_SECRET_KEY=sk_test_... bun run test:stripe:sandbox` (local Supabase)                 |
| `e2e`            | `bun run test:e2e`                                                                                   |
| `qa-suite`       | `bun run test:qa`                                                                                    |
| `ai-suite`       | `bun run mock:llm`, then `bun run test:qa __tests__/qa/AI` (the `LLM_*` values in root `.env.local`) |
| `pr-triage`      | `bun run pr:size`                                                                                    |
| flake report     | `bun run flaky` (or `-- --runs 20` for the last CI runs)                                             |

`bun run pr:size` measures committed changes only (`git diff <base>...HEAD`), so
commit before checking — uncommitted work is invisible to it.

## Review labels

`pr-triage` labels every PR `size/*` from its budgeted line count. `size/XL`
always means over budget; the `XS`/`S`/`M` boundaries are absolute (10/50/200),
so `size/L` only appears when the limit is above 200.

A PR whose diff adds, changes or deletes a `supabase/migrations/*.sql` file also
gets `db:migration`, and loses it when no migration is left in the diff.
Migration SQL stays inside the reviewable-line budget: it is production SQL that
needs a careful read.

No push or label starts a review. Normal PRs use the repo-owned
`studiq-review` skill (`.agents/skills/studiq-review/SKILL.md`), which verifies
claims in the code, docs and running app. For an over-budget (`size/XL`) or
sensitive PR, request a manual CodeRabbit pass with `@coderabbitai review`;
`.coderabbit.yaml` keeps its path instructions and repo-specific rules, with
`auto_review.enabled: false` and no label trigger. Details:
[ADR-0012](decisions/0012-pr-size-budget.md).
