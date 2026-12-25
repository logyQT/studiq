# StudiQ Agent Guidelines

## Project Identity

- **Runtime**: Bun (package manager, script runner)
- **Framework**: Next.js 16 (App Router), TypeScript 7
- **Repo shape**: Bun-workspaces **monorepo** — there is **no root `src/`** (see [Repository Layout](#repository-layout))
- **Database**: Supabase (PostgreSQL 17) + Supabase Auth
- **Styling**: Tailwind CSS v4 + shadcn/ui (New York style)
- **i18n**: next-intl (`en`, `pl`), locale from `NEXT_LOCALE` cookie, defaults to `'pl'`
- **State/Data**: TanStack React Query v5
- **Forms**: React Hook Form + Zod v4
- **Testing**: Vitest (unit + integration) + Playwright (E2E)

---

## Repository Layout

```
studiq/
├── apps/
│   ├── web/                        # Main app, port 3000 — package `@studiq/web`
│   │   └── src/
│   │       ├── app/(backend)/api/v1/*/route.ts   # Thin API routes
│   │       ├── app/(frontend)/                   # UI pages (landing, /app, /edu, /manage, ...)
│   │       ├── components/ hooks/ lib/ i18n/ types/ styles/
│   │       └── proxy.ts                          # Next.js 16 proxy (session + route rules)
│   └── admin/                      # Internal admin panel, port 4000 — package `@studiq/admin` (no app-level auth; not deployed)
│       └── src/
│           ├── app/(backend)/api/v1/*            # Admin API routes (service role; no `withAuth`, not deployed)
│           ├── app/(frontend)/                   # Admin pages
│           ├── server/{controllers,models,services}   # Admin-only backend (imports via `@admin/*`)
│           └── lib/ i18n/
├── packages/
│   ├── server/    # `@studiq/server` — shared backend: controllers, models, services, guards, config, lib
│   ├── authz/     # `@studiq/authz` — RBAC primitives: AccountType, Permission, scopes, feature keys
│   ├── ui/        # `@studiq/ui` — shared shadcn/ui components
│   ├── palette/   # `@studiq/palette` — server/client brand palette generator and token maps
│   └── tsconfig/  # Shared tsconfig base (`base.json`)
├── __tests__/     # Root-level tests: unit/, integration/, e2e/, helpers/, mocks/, setup.ts
├── supabase/      # migrations/, seeds/, templates/, config.toml
├── rules/         # ast-grep tautology rules for `bun run review:static` (sgconfig.yml)
├── scripts/       # Dev workflow scripts (spin, pr, import + migration guards)
├── docs/          # Project documentation
├── PRODUCT.md     # Buyers, claim allowlist, landing brief — read before design work
└── DESIGN.md      # Visual system: palette, type, layout, motion, anti-patterns
```

- Main app code: `apps/web/src/…` — shared backend code: `packages/server/src/…`
- Review rules live in `rules/` (one YAML per shape), configured by `sgconfig.yml`, with `valid`/`invalid` samples in `__tests__/rules/`; `bun run review:static` runs both.
- Each workspace has its **own** `tsconfig.json` and `package.json` scripts; typecheck each workspace with its own script (see Commands).
- Cross-package imports always go through workspace names (`@studiq/server`, `@studiq/authz`, `@studiq/ui`, `@studiq/palette`) or the `@admin/*` alias — never deep relative paths.

---

## Branching Workflow

**`main` is the only long-lived branch.** No `dev`, no `staging`.

> **Agent rule: always work in a worktree.** Never make changes directly on `main`. Before doing any work, run `scripts/spin <branch-name>` to create an isolated worktree, then move your session into it. The only exception is read-only tasks (code review, exploration, grep) where no files are modified.

- **Feature branches**: `feat/<short-name>` off `main`. One feature per branch, multiple commits allowed.
- **PR to main**: Open a PR from `feat/<short-name>` → `main`. Merge via GitHub (squash or merge commit — your call per PR).
- **Delete after merge**: Always delete the feature branch after the PR is merged.
- **Naming**: `feat/`, `fix/`, `refactor/`, `docs/`, `test/` prefixes.
- **Keep PRs scoped**: Aim for PRs that are reviewable. If a feature is huge, break it into stacked PRs off the same branch. The target budget is **400 reviewable lines** — tests, Markdown docs, generated files, the lockfile and vendored skills are excluded (see `scripts/pr-triage.ts`). `bun run pr:size` reports it locally; `pr-triage.yml` labels every PR `size/*`, and adds `db:migration` when the diff touches a migration. Over-budget PRs need the `size:exception` label once `PR_SIZE_ENFORCE=true`.
- **Review**: when asked to review a PR, load `.agents/skills/studiq-review/SKILL.md`. It verifies the PR's claims in code, docs and the running app, and delegates the click-through to `.agents/skills/studiq-qa/SKILL.md`. Several PRs, or a request to coordinate reviewing, load `.agents/skills/studiq-orchestrator/SKILL.md` §3.0 instead: one reviewer per PR, each dispatching its own QA worker; never two PRs in one subagent; the coordinator does not review or fix. For a `size/XL` or sensitive PR, also request a manual CodeRabbit pass with `@coderabbitai review` (auto-review is off).

```
main ← feat/quiz-bank-ui (PR, merge, delete)
     ← fix/flashcard-count-badge (PR, merge, delete)
     ← refactor/import-paths (PR, merge, delete)
```

---

## Issue Ownership

**Assigned work belongs to whoever is assigned.** Before you touch an issue, look at it:

```bash
gh issue view <n> --json number,state,assignees
```

- **Any assignee other than your operator means stop.** Do not design it, code it, branch for it, or open a PR for it — even if it looks trivial, even if it is unblocked, even if you think you are helping. Say `skipped #<n>: owned by <login>` and move on.
- **Claim what you pick up.** The first time you start an issue, assign your operator _before_ the first commit:

  ```bash
  gh issue edit <n> --add-assignee <operator-login>
  ```

  The operator login is the human you work for — `QA_OPERATOR_GH` in automated crews, `logyQT` on this repo. It is **not** the bot/agent account that authors the PR.

- **Never unassign or reassign** someone else's issue. Only the operator can hand an issue over; if they do, reassign it first, then start.
- **Bots do not count as owners** (`dependabot`, `github-actions`). An issue assigned only to a bot is fair game.

This is enforced by the QA pipeline: `qa-fix.py` re-checks assignees at dispatch time and refuses foreign-owned issues, and holds a merge if ownership changes mid-flight. Crews that work outside the pipeline rely on this rule directly.

---

## Commands

`package.json` at the repo root is the **source of truth** — if anything below disagrees with it, trust `package.json`. Two rows are abbreviated: `format` and `format:check` prepend `bun scripts/check-bun-version.ts`, and `test:integration` and `test:e2e` run under `varlock run --inject vars --`.

| Command                            | What it does                                                                                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run env:ensure --profile web` | **The blessed path** — idempotent stack + build + serve (production); `--json` is the agent contract. Other profiles: `db`, `api`, `mail`, `full`, `qa`, `e2e`                                                 |
| `bun run env:serve`                | Serve an existing production build (refuses a stale/missing build)                                                                                                                                             |
| `bun run env:dev`                  | **Human-only** web HMR (`next dev`) through the tool. Agents never run this; they build + serve (`dev:web` is the raw shortcut)                                                                                |
| `bun run dev:web`                  | Raw `@studiq/web` dev server (no env handling); human-only, same server as `env:dev`                                                                                                                           |
| `bun run dev:admin`                | Raw `@studiq/admin` HMR on `127.0.0.1:4000` (varlock-injected); `env` has no admin equivalent                                                                                                                  |
| `bun run env:build`                | Explicit production build (memory-derived build slot + one build per worktree; ADR-0014). `--app admin` builds the panel, `--no-slot` claims no slot (CI/Playwright), `--no-lock` bypasses admission and warns |
| `bun run env:status`               | Web/Supabase health, PIDs, stack id/endpoints (`--json` = stable machine shape)                                                                                                                                |
| `bun run env:down`                 | Stop this checkout's web server; `env:down --all` also stops **this branch's** Supabase stack (data kept)                                                                                                      |
| `bun run env:reset-db`             | Destructive `supabase db reset` for **this branch's** stack (`--yes`)                                                                                                                                          |
| `bun run env:doctor`               | Explain missing / owned / colliding state (exit 1 on a real conflict)                                                                                                                                          |
| `bun run env:observability`        | `status`/`ensure` `[--force]`: validate or mint the Grafana MCP token (read-only by default)                                                                                                                   |
| `bun run env:ports`                | Print a free `APP_PORT` (`--json`); Supabase ports are assigned per stack                                                                                                                                      |
| `bun run env:logs`                 | Follow `.dev/web.log` + this stack's logs (`--no-follow` for the last 100)                                                                                                                                     |

| `bun run env:setup` | **Human-only**, idempotent scaffold of `.env.local` (mode 600); `--vault` scaffolds the optional primary-checkout ref file; never a value |
| `bun run env:verify` | Read-only, agent-safe schema/values check (key **names** only); `--full` adds vault refs + provider status |
| `bun run env:share` | `[--write] [--force] [--json]` — write the URL-only `qa/env.json` pointer other worktrees read (one app, many agents) |

| `bun run env:supa` | `bunx supabase …` with `APP_URL` exported (guarded passthrough; `SUPABASE_STACK` selects the guarded start/stop, exit 2 = usage, 6 = ownership) |
| `bun run env:run` | `bun run env:run -- <command> [args…]` — run one command with this checkout's app/stack contract exported (QA seeder/runner, integration tests) |
| `bun run build` / `bun run start` | Production build / start for web. **`build` now fails without a grant** — its `prebuild` hook is the ADR-0014 guard; use `bun run env:build` (`build:admin` is guarded the same way, `start:admin` is unchanged) |
| `bun run lint` | `bun scripts/check-bun-version.ts && bun lint --no-script apps/web/src packages __tests__ && bun scripts/check-import-paths.ts && bun scripts/check-migration-timestamps.ts && bun scripts/check-adr-numbering.ts && bun scripts/check-hardcoded-urls.ts && bun scripts/check-build-entrypoints.ts && bun scripts/check-suppressions-empty.ts && bun scripts/check-env-inventory.ts` — **whole-repo** Bun native linter (apps, packages, tests) + import-path guard + migration-timestamp guard + ADR-numbering guard (four-digit `NNNN-slug.md`, unique, gapless, title matches number, intra-directory links resolve) + hardcoded-local-URL guard + build-entrypoint guard (a workflow `run:` step or Playwright `webServer.command` may not call `next build` or a bare `bun run build`; ADR-0014 decision 6) + suppression-ledger guard + env-inventory guard (`.env.schema` vs `process.env.*`, no stray values files). **Contains no typecheck step.** Does not include `apps/admin/src` (use `lint:admin`). |
| `bun run lint:all` | `bun run typecheck:all && bun run lint` — all typechecks + lint in one command |
| `bun run review:static` | `bun scripts/review-static.ts` — the deterministic review gate: oxlint over app/package/test scopes plus the ast-grep tautology rules in `sgconfig.yml` and their `__tests__/rules/` tests. `-- --changed origin/main` scopes **oxlint** to the diff (what `studiq-review` runs); the ast-grep rules always scan the whole tree. A bare `--changed` is a usage error. |
| `bun run review:changed` | `bun scripts/check-changed-static.ts` — shellcheck (shell scripts), actionlint (workflow files, including a shellcheck of their `run:` blocks), squawk (migrations, rule set in `.squawk.toml`) and the actor-marker check for a new function in an exposed schema (`public`, `graphql_public`, or an unqualified name; ADR-0021) over the branch's own changed files. The comment line above a `create [or replace] function`, or the statement line, carries one of `-- public-rpc: actor=auth.uid()`, `target=<why the target is checked>` or `no-actor=<why no user is involved>`; put helpers in the non-exposed schema `private`, which already exists (`20261219220000_practice_read_scope_and_cards_page.sql`). Tools are pinned with their SHA-256 and installed on first use into `.dev/tools`. `-- --ref HEAD` checks uncommitted work; exit `0` clean, `1` findings, `2` could not run. |
| `bun run db:lint` | `bun scripts/db-lint.ts` — the Supabase database linter (vendored from `splinter`, pinned in `supabase/lint/splinter.sql`) over the migrated schema: RLS shape (`auth_rls_initplan`, `multiple_permissive_policies`), missing indexes, RLS, bucket listing and function findings. Zero tolerance: any finding exits `1`; there is no baseline file. Five rules are excluded (four statistic/environment rules plus the deliberate `SECURITY DEFINER` set, pinned by `__tests__/integration/db-lint-definer-set.test.ts`). A database without `public.profiles`, or with no applied migration, exits `2`. Runs in the `integration` job before the suites. Exit `0`/`1`/`2`; see [docs/ci.md](docs/ci.md#database-lint) |
| `bun run mutation:diff` | `bun scripts/mutate-diff.ts` — the mutation gate over a diff: `-- --base <ref> [--head HEAD] [--max 25] [--pr <n>] [--timeout 60] [--cap 720] [--json] [--summary <file>]` breaks each sampled added line under `packages/server/src/**` or `apps/web/src/lib/**` once, addresses that occurrence alone, runs every unit test that reaches the module in one invocation, and fails on `SURVIVED`, `ERROR` or a row the cap cut before it ran (`UNCOVERED` is reported, not a failure). Deterministic per-file sample: one mutant per changed file before any second, guard-shaped lines first, tie-break `sha256(pr|file|line)`. Exit `0`/`1`/`2`; the `mutation` CI job is the same command. Plan: `docs/plans/mutation-ci.md`. |
| `bun run mutate` | `bun scripts/mutate.ts` — the mutation gate: one exact edit to a tracked file, the one named test, revert (verified by exit code **and** diff), reported as `KILLED`/`SURVIVED`/`ERROR` (`--json` = NDJSON, `--spec` = a PR's table). Refuses a dirty tree, a test file, an untracked/ignored file, and a path outside the worktree. Method: `.agents/skills/mutation-gate/SKILL.md`. |
| `bun run knip` | `knip --treat-config-hints-as-errors --no-progress` — dead-code / unused-dependency gate (documented policy suppressions in `knip.ts`, each with a reason). Also runs in both lefthook hooks and the `checks` CI job. **Not** part of `bun run lint`. |
| `bun run check:lockfile-age` | `bun scripts/check-lockfile-age.ts` — fails a `bun.lock` diff that adds a package version published less than 7 days ago. Runs in the `checks` CI job on PRs, **before** `bun install`; deliberately not part of `lint` (it needs the network and the hooks must work offline). Backstops Dependabot's `cooldown`, which cannot see transitive resolutions. |
| `bun run knip:report` | `knip --reporter compact` — human-readable report (one line per file); `knip:files` / `knip:deps` / `knip:exports` filter to one issue group |
| `bun run dup` | `jscpd` over `apps/web/src`, `packages` and `scripts` using `.jscpd.json` (config lives at the repo root; its `path`/`ignore` resolve relative to it). Full-tree console report — the scanning command behind the other two. **Not** part of `bun run lint`. |
| `bun run dup:changed` | `jscpd --changed` — new clones in the working tree vs `HEAD` (baseline in Git-ignored `.tmp/jscpd-baseline.json`); the pre-commit hook. |
| `bun run dup:base` | `jscpd --baseline-from-ref origin/main` — new clones vs the base branch; the pre-push hook and the PR gate. Duplication config/policy: [docs/ci.md](docs/ci.md#duplication). |
| `bun run typecheck` | `bun check` for **`apps/web` only** (`typecheck:admin` → `apps/admin`, `typecheck:packages` → `packages/{server,authz,ui,palette}`) |
| `bun run typecheck:all` | `bun check` at the repo root (covers `scripts/`, which no workspace does) + `typecheck` + `typecheck:packages` — everything the hooks run. `apps/admin` is checked manually with `typecheck:admin`. |
| `bun run format` | `bun fmt .` (whole repo — writes formatting for JS/TS/JSON/CSS **and** Markdown/YAML/TOML/HTML) |
| `bun run format:check` | `bun fmt --check .` (whole repo, check only) |
| `bun run clean` | Remove `.next`, `coverage`, cache |
| `bun run test` | `vitest run __tests__/unit/ __tests__/integration` — all product tests (admin tests are separate; see `test:admin`) |
| `bun run test:unit` | `vitest run __tests__/unit/` |
| `bun run test:integration` | `vitest run __tests__/integration` (needs a local Supabase instance) |
| `bun run test:admin` | `vitest run __tests__/admin` — admin-only tests, never part of the product gate (integration needs Supabase) |
| `bun run test:watch` | `vitest` (watch mode) |
| `bun run test:coverage` | `vitest run --coverage` |
| `bun run test:e2e` | `playwright test` — runs `__tests__/e2e/` specs |
| `bun run pr:size` | `scripts/pr-triage.ts` — reviewable line count (committed changes only) vs `origin/main`, with tests, Markdown docs, generated files, the lockfile and vendored files excluded; `--json` for machines, `--limit` overrides the 400-line budget, `--enforce` exits 1 over it |
| `bun run merge:queue` | `scripts/merge-queue.sh` — serialized landing for a strict up-to-date base: `once` / `daemon` / `run <pr>` / `status` over `.dev/merge-queue.txt`. Merges when GitHub reports the PR `CLEAN` and `MERGEABLE`, updates a `BEHIND` branch, halts on conflict/draft/failed required check/timeout, never uses `--admin`. The native GitHub merge queue is unavailable on a user-owned repo — [docs/ci.md](docs/ci.md#merging) |
| `bun run stack:check` | `scripts/stack-check.sh` — pre-flight for an ordered PR stack, bottom PR first (`bun run stack:check -- 1400 1401`): each base is the previous head, that head is an ancestor of this head (fetched from `origin`), the bottom PR's checks are green at head, and no review requests changes or approves an older commit. Prints one line per PR, names the PR and the broken condition otherwise, never merges — [docs/ci.md](docs/ci.md#merging) |
| `bun run flaky` | `scripts/flaky-report.ts` — flaky-test ledger over Playwright JSON reports (see [docs/ci.md](docs/ci.md#flaky-tests)). Agent contract: exit `0` clean, `1` flaky/failing, `2` bad usage, `3` no report found; stdout is the JSON verdict. `-- --text` for a table, `-- --runs N` for the last N `verify` runs via `gh`, `-- --summary` for the GitHub step summary CI writes |
| `bun scripts/bench/cache-equality.ts` | ADR-0014 §5, re-runnable: cold vs seeded build equality (three production builds, ~90 s). Needs the stack up and `bun run env:down` first; `--json` for machines |

> **Footgun — bare `bun test` is NOT Vitest.** `bun test` starts **Bun's built-in test runner**, which scans the whole repo (including integration tests that need live Supabase) and reports differently. Always use `bun run test` / `bun run test:unit`. Bare `bun <script>` shorthand does work for other scripts (e.g. `bun test:unit`).

Git hooks (lefthook) enforce this on every commit/push: **pre-commit** runs a **format check** and a **lint check** on the staged files, then `bun run lint` + `bun run knip` + `bun run dup:changed` + `bun run typecheck:all`; **pre-push** runs the merge-conflict check, `format:check`, `lint`, `knip`, `dup:base`, `typecheck:all`, `test:unit`. The staged checks **do not rewrite or re-stage** files (#1505): a failure stops the commit and names the command that fixes it (`bun run format` for formatting, `bun run lint --fix` for lint), and the author stages the result — the index cannot change under a commit. The staged check covers the **same** scope as `bun run lint`, so a commit cannot pass the hook and fail the script (or vice versa). `knip` is a hard gate in both hooks (no advisory `|| true`): every suppression in `knip.ts` is policy with a reason, and `--treat-config-hints-as-errors` fails a stale entry — remove it in the same change that removes the finding it covers. `dup:changed` compares the working tree with `HEAD` and `dup:base` compares new clones with `origin/main`; both tolerate the ~6% duplication that already exists, so they never ask you to fix old code. Hooks are local feedback, not the gate: CI runs the same comparison, so a `--no-verify` push is still caught.

CI workflow configuration, repository variables and required checks: **[docs/ci.md](docs/ci.md)**.
Repository variables and secrets use the `<AREA>_<NAME>` shape (`PR_SIZE_LIMIT`,
`STRIPE_SANDBOX_ENABLED`). The `GITHUB_` prefix is reserved by GitHub — a secret
name must not start with it — so repo-owned knobs never use it.

### The build path (what a build prints, and how it fails)

Only `bun run env:build` (and `env:ensure`'s rebuild) reaches `next build` with
output worth reading. Everything reached through `bun run …` fails before
`next build` starts; a raw build bypasses it, and only works from `apps/web`
(see the local-dev note below).

- **What a build prints.** A start line before the spawn —
  `build: building apps/web (slot 1, after 0.0s)`, or `(no-slot)`/`(no-lock)` —
  then one of two finishes: `Build complete (apps/web, slot) in 12.4s` with up to
  10 warning lines above it, or the last 40 lines of the failed build on stderr
  followed by `env: build failed (exit 4); full log: .dev/env.log`. The `after`
  value is the wait for a build slot, and this start line is the observable copy
  of it. A clean build is three to five lines, not two; a build with warnings
  shows them.
- **Informational lines.** Besides the start and finish, a successful build may
  print `build: no cgroup limit; using host MemAvailable`, and — on a worktree
  with no cache — `build: seed skipped: …` and `build: snapshot skipped: …`,
  including on the `Build is already current.` short-circuit. The prebuild
  guard's `build: admitted apps/web (slot 1, launcher pid …, after N.Ns)` is not
  re-printed by a successful build and is not appended to `.dev/env.log`; it
  appears in a failed build's tail.
- **`.dev/env.log`** is this checkout's env/build log: the env command lines,
  every warning from a successful build, and the full output of a failed one.
  ANSI is stripped before anything is written or re-printed, so it reads with
  `cat`/`rg` (it is not part of `env:logs`, which follows the stack and
  `.dev/web.log`).
- **Exit codes on the build path**: `4` build failed — and `env:serve` refusing a
  non-current artifact also exits `4`, because "nothing servable" is a start
  failure, not a conflict; `5` timed out, `6` a **build-admission** refusal (no
  grant, a running web server, another checkout's stack) or a process group that
  the cleanup could not confirm ended (below), `7` waited out the slot
  budget, `8` the `supabase stack status` probe never answered (three attempts): the stack's state is **unknown**, not absent, so retry and do not restart or reseed it (`env:build`, `env:serve` and `env:run` say `could not read the Supabase stack status`, never `no running Supabase stack`); `2` is bad usage. A failed build's re-printed tail never contains Bun's
  `Exited with code N` lifecycle line: it says `code 0` next to a compiler error.
- **Exit `6` after a process group cleanup.** The system can still answer `EPERM`
  for a build's process group after `SIGKILL`, so a process can possibly still
  write to `.next`. This happens in the cleanup after the command's own build,
  which then keeps its build slot (if it claimed one), and in the reclaim of a
  stale slot, where the new build does not start. A later reclaim tries to stop
  the group only while its recorded identity still matches: if the group still
  answers `EPERM`, no new build starts; if the identity does not match, the
  reclaim takes the slot and does not signal the group. When the group can
  possibly write to this checkout's `.next`, `env:ensure` does not restore the
  previous build and starts no web server; it keeps the backup, and the message
  names it.
- **A queue is not a hang.** A build waiting for a slot prints
  `build: waiting for a slot (1 of 1 busy, 1 waiting), 0:42 elapsed, 29:18 left`
  every 30 s. The wait is capped at 30 minutes and then exits `7`.
- **`env:ensure` and `env:build` differ on a running server.** `env:ensure`
  rebuilds and restarts with the server up (it stops it, builds, starts the
  replacement, and rolls back on failure). `env:build` refuses with
  `the web server is running; run 'env:down' first` — but only when it would
  build: with a current artifact it prints `Build is already current.` and exits
  `0` without touching the server. Run `env:down` first, or use `env:ensure`.
- **`cold=true`** in `env:ensure`'s output means the Supabase stack was started
  from scratch on that run, so the first request pays the boot cost. It is a
  session fact: `env:status --json`'s `cold` reports what the last `ensure`
  recorded, never whether a stack is cold right now.
- **The admission warning's stack reserve.** Every running stack reserves memory
  in the admission test (one slot for a native stack, two for Docker), so the
  build cap shrinks as more worktrees bring their stacks up.
  `capacity 19.5 GB − (1 × 3.9 GB + reserve 15.6 GB) = 0.0 GB < MIN_FREE 4.5 GB`
  is that arithmetic, not a build failure.

### Local dev (one command)

```bash
bun install                                # once per worktree — scripts/spin does it; env:ensure never installs
bun run env:ensure --profile web           # this branch's stack + build + serve (idempotent)
bun run env:status --json                  # health/stack id/endpoints; stable agent contract
bun run env:down                           # stop this checkout's web; `--all` also stops the stack
```

`env:status --json` is the machine contract; the fields an agent reads (a served
run, trimmed):

```json
{
  "ready": true,
  "worktree": "/workspaces/feat-env-build-cache",
  "branch": "refs/heads/feat/env-build-cache",
  "commit": "93ab8a71",
  "web": { "url": "http://localhost:3007", "pid": 12345, "http": 200 },
  "cold": false,
  "build": {
    "present": true,
    "state": "current",
    "fingerprint": "53033aa53013…",
    "failed": [],
    "slots": { "busy": 0, "cap": 1, "stale": 0, "waiting": 0, "degraded": false, "detail": null }
  },
  "snapshot": {
    "id": "20261117T213849Z-39e24f82",
    "sizeBytes": 296738414,
    "fileCount": 39,
    "commit": "a86f133b08a7",
    "ageDays": 0.1,
    "behindCommits": 0,
    "turbopack": ["v16.4.5-4e5335a0"],
    "warnings": []
  },
  "warnings": []
}
```

`build.state` is `current`, `stale`, `unrecorded` or `missing` (`null` when the
fingerprint cannot be computed), `build.failed` lists `.next.failed-*`
leftovers, and `snapshot: null` means no snapshot has been published. `manifest`
reconciles `.dev/env.json` with that same probe: `present`, `schema`,
`writtenAt`, `agrees` (`null` when the file is absent or unreadable),
`differences` and `error`.

> **Read `.dev/env.json` first.** Every command that changes state (`ensure`,
> `build`, `serve`, `dev`, `down`) writes this file on every exit path — including
> a refusal or a failure — so an agent can learn this checkout's state without
> running anything: one small file, no subprocess, no `supabase` call. It holds
> the worktree/branch/commit (and whether this is the primary checkout), the app
> URL and **leased** port plus whether a server is serving it, the stack's
> id/name/runtime, `build.state` (the same four answers above), the build slots,
> `building` (pid/start/slot while a build holds this worktree's mutex, `null`
> otherwise — and always `null` for `--no-slot`/`--no-lock` builds, which hold no
> mutex) and the command for each intent under `next`. It is **derived**: never
> hand-maintain it, and it is **never authoritative** — `bun run env:status` is,
> and it reports the file as `stale` (with the differences) when the two disagree.
> It never contains a key, a token or a database URL. **If it is missing, no
> command has recorded state here yet: run `bun run env:ensure --profile web`.**
>
> `writtenAt` is the **last write, not the last change**: a refusal or a no-op
> still rewrites the document, so a later timestamp bounds freshness but does not
> prove anything changed. `env:status` reconciles the app port/url/pid, the stack
> id/runtime/running, `build.state`/fingerprint, `building`, and `checkout.branch`
> and `checkout.commit`. It deliberately does **not** reconcile the machine-wide
> `slots` (another worktree's build moves them), `stack.name` or `build.builtAt`
> (identity and age, not state). It also does not cover `.next.failed-*`
> leftovers: a failed build moves its artifact aside, and only `env:status`'s
> `build.failed` names them.

> **One values file: root `.env.local`.** It is the only hand-edited env file
> (Git-ignored; never commit it) and it is optional for a single checkout —
> everything falls back to derived defaults. [`.env.schema`](.env.schema) is the
> value-free inventory of every key; `varlock` reads it to validate/inject env
> for the `bun run …` scripts. The `env` tool resolves this checkout's contract
> (`APP_PORT`, `APP_URL`, stack endpoints/keys from `supabase stack status`) and
> **exports** the result to every Supabase/Next child process. No
> `apps/web/.env`, `apps/admin/.env` or `supabase/.env` is generated or read.

> **Supabase is per git worktree + branch.** Local mode uses the experimental
> `supabase stack` backend (`[experimental] stack = true`): the CLI assigns ports
> (20000-32767) and keeps a separate database per project root, branch and
> optional `SUPABASE_STACK` name. Only `APP_PORT` can collide between checkouts —
> set it in `.env.local` (`bun run env:ports` prints a free one). When the
> configured port is taken, **`env:ensure`** leases the next free one instead of
> failing (it leased 3006 while other checkouts held 3000–3005) and records it;
> `env:serve` then serves that leased port — with no lease it uses `APP_PORT` and
> refuses a port another server answers on (exit 6). `env:status` reports the
> leased port when `APP_PORT`/`APP_URL` are unset; `env:ports` prints the next
> candidate. A branch switch
> creates/resumes its own stack; moving/renaming the checkout creates a new one.
> `bun run env:down --all` stops the stack and keeps its data; add
> `--stack "$SUPABASE_STACK"` for a named stack. Deleting a stack is a manual
> operation (`bunx supabase stack destroy --stack <name>`, ownership checked
> first) — there is no v1 command for it.
>
> **A fresh stack reports config drift.** `env:doctor` prints
> `stack config drift: restart the stack to apply config.toml changes` on a stack
> `env:ensure` just created; it settles after the stack's first restart. It is not
> a conflict and never changes doctor's exit code.
>
> **A stack does not follow a merge, so `env` reconciles migrations (#1186).** The
> CLI applies migrations when it creates a database, never again: a stack started
> before a merge keeps the old schema and the symptom is a 500 in an unrelated
> feature. `env:ensure` probes the applied set, applies pending migrations on this
> checkout's own stack (`migration up --include-all`, so a version older than the
> newest applied one still applies), and records the proven set in
> `.dev/migrations.json`; a shared stack is reported, never mutated. `env:status`
> compares a clean record with the local files (no database connection) and prints
> `pending N`; a record that claims drift costs the next ensure a probe, so a
> `migration repair` is noticed. `env:doctor` probes this checkout's stack live. Local
> versions the database does not record are `pending`; versions the database
> records with no local file are `drift`. With nothing pending, a drift warns and
> `ensure` continues (exit 0); with pending versions too, `ensure` refuses before
> it applies anything and names the repair. `env:status --json` and
> `env:doctor --json` carry a `migrations` object (state, pending, remoteOnly,
> checkedAt, source), and `env:reset-db` rewrites the record.
>
> **One environment per checkout.** One stack and one web server: a second
> `ensure`/`serve` for a different stack or profile, or on the same app port, is
> refused (exit 6) with the remedy. Run a second environment in its own
> worktree, never in the same checkout.
> Never run `supabase stop --all` (it stops
> every stack on the machine), and never stop/reset a stack you did not start.
> Agents must use `bun run env:build` + `bun run env:serve` (or
> `bun run env:ensure --profile web`), not `next dev`; `env:dev` is human-only.
> A `bun run build` with no grant fails before `next build` starts: `env:build` in
> one of its three modes is the only thing that mints the single-use grant the
> `prebuild` guard consumes. The hook covers every `bun run` route; **a raw build
> (`cd apps/web && bunx next build`) never runs `prebuild` and bypasses
> admission entirely.** From the repo root it exits 1 and leaves a stray root
> `.next/`; only the `apps/web` form builds. The lint guard only stops
> _automation_ (workflows, Playwright) from drifting back to it; it cannot catch
> a person typing the command.
>
> **What the cutover deleted:** `scripts/dev` and the `dev:*` wrappers that called it (`dev:up`, `dev:serve`,
> `dev:status`, `dev:down`, `dev:reset-db`, `dev:build`, `dev:logs`, `dev:doctor`, `dev:ports`, `dev:prepull`).
> `dev:web` and `dev:admin` never called `scripts/dev`; they stay as human-only conveniences. Acceptance is
> the live surface, not this paragraph: the grep excludes Markdown, so it cannot match this line or the
> historical names above, and it must return nothing —
> `rg -n 'scripts/dev|dev:(up|serve|status|down|reset-db|build|logs|doctor|ports|prepull)' package.json scripts apps packages supabase .github -g '!*.md'`.
>
> **The Turbopack cache is seeded per worktree (ADR-0014).** `scripts/spin` copies
> the local snapshot into the new worktree's `.next/cache` after `bun install`
> (`--no-seed-cache` or `STUDIQ_CACHE_SEED=0` opts out), and `env build` seeds a
> worktree whose cache is missing. Snapshots live in
> `${STUDIQ_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/studiq}` and are published
> only by a clean primary checkout whose `HEAD` is `origin/main`; every other
> checkout seeds and builds cold. `STUDIQ_CACHE_MAX_MB` caps one snapshot (`0`
> disables the cap) and `STUDIQ_CACHE_RESERVE_MB` is the free space a copy must
> leave. `env status` and `env doctor` report the snapshot, its age and the
> recorded commit distance; a seed is always best-effort and never blocks a
> worktree. On a fresh worktree these three lines are the normal cold case, not
> a broken cache:
> `build: snapshot skipped: not the primary checkout`,
> `build: seed skipped: no published snapshot`,
> `snapshot    none (no published snapshot; every worktree builds cold)`.

- **`.env.schema` stays value-free.** It declares shapes, sensitivity and ownership only — never a
  real value, never a default that carries a secret. The vendored Varlock skill's schema checklist and
  validation loop are advisory: where it says to move values into the schema — or to validate with
  `varlock load --agent` — this repo's rule wins, and `@example` is only ever a placeholder. `bunx varlock printenv` is for non-sensitive keys; for a `@sensitive` key
  run `bun run env:check:quiet` (exit code only — `env:check` is only partially redacted: it prints the
  first two characters of every sensitive value, and a value shorter than three characters in full, so
  never paste its output) or ask the human to run `bunx varlock reveal`.

- **`scripts/env` is the implementation** (`cli.ts` + `commands/` + `lib/`); the `env:*` package scripts are thin wrappers. Local defaults: web `APP_PORT=3000`; Supabase ports are assigned by the CLI and discovered from `supabase stack status --output-format json` (no port math). `env:status --json` reports the stack's `projectId` as a display label (`stack-<id>`), never as stack identity.
- **Stack identity is the CLI's**: project root + current git branch + `SUPABASE_STACK` name (blank = the branch's default stack). `scratch`/test stacks can run side by side with `SUPABASE_STACK=test bun run env:ensure --profile api`.
- **`bun run env:status --json`** reports `stackId`, `branch`, endpoints and the app/web health. Bare `bunx supabase ...` targets the stack `SUPABASE_STACK` names, and the branch's **default** stack only when that variable is unset: the CLI reads its `--stack` default from `SUPABASE_STACK`. For a named stack, set `SUPABASE_STACK` (e.g. `export SUPABASE_STACK=test`); pass `--stack <name or id>` to target another stack for one command. A database command takes the same global `--stack` flag and targets that stack's local database by default. Commands that also take `--remote` accept an explicit target instead: a linked project ref or branch, or a database URL (a named local stack's, or a hosted project's). Read the URL first when you use that route: `DB_URL=$(bunx supabase status --stack "$SUPABASE_STACK" --output-format json | jq -r .env.DB_URL)`, then use `--remote="$DB_URL" --yes` (or use `bun run env:reset-db`, which does this).
- **Direct CLI commands** use the passthrough `bun run env:supa <args…>`: it exports `APP_URL` (so `supabase/config.toml`'s `env(APP_URL)` resolves), guards destructive/stop-capable subcommands, and runs `bunx supabase` from the repo root. It honours `SUPABASE_STACK` for its guarded start/stop (the CLI's `--stack` default) and runs the same ownership check on the argv value and the variable; `start` and `db start` are ownership-checked before anything spawns. A usage error exits 2, an ownership or lookup refusal exits 6. Values come from the process environment or root `.env.local`; the CLI reads no directory-level values file. A command that needs the **contract** rather than the CLI — the QA seeder, `bun run test:qa`, integration tests — goes through `bun run env:run -- <command> [args…]`, which exports the app/stack contract and `QA_APP_URL` to that one child, never starts or stops a stack, and refuses the Supabase CLI (exit 2) because `env:supa` owns those guards.
- **CI is stack mode**: `verify.yml` sets `SUPABASE_EXPERIMENTAL_STACK_ENABLED=1`, `SUPABASE_RUNTIME=native` and the CLI assigns ports per runner (no fixed `SUPABASE_*_PORT` contract). CI keeps calling `supabase stack` directly and does not depend on the `env` tool.
- **⚠️ TEMPORARY — auth e-mail template workaround (do not build on this)**: stack projects in CLI 3.x cannot serve `content_path` templates. `supabase/config.toml` therefore keeps `content_path = ""` (stack boots and uses Supabase defaults), and the CI QA job injects the branded files through `SUPABASE_AUTH_EMAIL_TEMPLATE_RECOVERY_CONTENT_PATH` / `...CONFIRMATION_CONTENT_PATH`. This keeps **one config gated by env**; it is a workaround, not a design. Remove it when stack can serve templates. If the stack backend is deprecated first, restore the literal `content_path` values and go back to manual local provisioning. `AUT-01/02/06/12` depend on the branded `/auth/callback?token_hash=…` links; locally run those against a non-stack/shared stack, not a stack-mode project.
- **Ownership/build slots**: the runtime registry outside the repo (`${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/studiq-dev-$(id -u)`, override `STUDIQ_DEV_REGISTRY`) holds the build slots and the per-worktree build mutex, the app-port lease and shared-mode ownership. The directory must be private and owned by you: the tool refuses a symlink or an existing directory it does not own, forces mode `700`, and ignores untrusted entries on read. `supabase stop --all`, `pkill` and unscoped `docker rm` are never used.
- **`SUPABASE_SHARED=1`** runs the app/tests against a stack another checkout owns (shared QA). `env:ensure` never starts/stops/destroys/reseeds, and `env:down --all` / `env:reset-db` / `--seed` are refused. `.env.local` (or the process environment) must provide `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`.
- **One app, N agents: the owner shares a pointer.** The checkout that runs `env:ensure --profile web` is the owner; every other worktree runs specs against it instead of starting its own stack. The owner runs `bun run env:share --write` (refuses in shared mode or on a non-answering env) which writes `qa/env.json` — **URLs only** (`appUrl`, `supabaseUrl`, `mailpitUrl`, plus the stack id, branch and commit), mode 600. A consumer copies that file into its own checkout, sets `SUPABASE_SHARED=1` in `.env.local`, and copies the anon + service-role keys from the owner (the pointer never carries a key). The QA specs, `db-admin`, `mailpit`, the seeder and the Playwright `baseURL` all read the pointer; `env:doctor` warns when it points at a different app than this checkout's contract or at a stack that is not in the registry. Replacing a pointer that names a different app needs `--force`.
- **Root `.env.local` is the only required hand-edited values file.** The value-consuming `env:*` commands run under `varlock run --inject vars --`, which resolves `APP_PORT`/`APP_URL` and the stack's URLs/keys from `.env.local`/the optional vault/`supabase stack status`, then exports them to the web/Supabase child processes; `status`/`ports`/`doctor`/`setup`/`verify`/`share` are unwrapped by design (`share` writes the URL-only QA pointer from the checked stack and never carries a key). A user-provided key is never overwritten, and no generated values file is written into the checkout. Schema: [`.env.schema`](.env.schema); validator/injector: `varlock` (`bun run env:check`, `bun run env:scan`); `env:verify` never prints a value (help is a CLI subcommand, not an `env:*` wrapper).
- **`.env.vault` is opt-in, not required.** A fresh checkout runs from `.env.local` alone. The vault is only for provider refs that cannot come from the local stack: **LLM inference** (`LLM_API_KEY`, optionally `LLM_BASE_URL`/`LLM_PROVIDER`) and **Stripe** (`STRIPE_SECRET_KEY`, plus `STRIPE_WEBHOOK_SECRET` only for webhook testing). Everything else stays in `.env.local` or is discovered from the stack. A human creates it with `bun run env:setup --vault` (comments/empty refs, mode 600) and fills the refs; refs are varlock resolver calls (`op(...)`, `bwp(...)`, `infisical(...)`). It lives in the **primary checkout**, Git-ignored, resolved through `STUDIQ_ENV_VAULT` (default `<primary>/.env.vault`), and is passed with `varlock run --path` **only when present**. Wording: `.env.local` is the only _values_ file; `.env.vault` is the optional _vault pointer_.
- **`env:ensure` is fast and idempotent**: no `bun install`, no unconditional `next build`, no `supabase db reset`, and no unconditional tenant seeds — the profile decides (`qa`/`e2e` seed by default, the rest do not; `--no-seed` opts out). Cold time is dominated by the first `supabase stack start` (artifact pull). Supabase starts **lean** with `supabase stack start --eager -x studio,realtime,functions,analytics,pooler` (capability names); a profile's table is the source of truth. Builds are admitted through the registry's memory-derived build slots, one per worktree (`DEV_BUILD_MEMORY_MB=4096` caps the build's heap; `STUDIQ_BUILD_MIN_FREE_MB` sets the memory floor).
- **Destructive/explicit steps are separate**: `bun run env:reset-db --yes` (drops and re-seeds **this branch's** DB) and `bun run env:build` (production build; stop the web server first). Tenant seeding is `env:ensure --profile qa|e2e` (profile default) or an explicit `--seed`; there are no seed markers or run ids in v1.
- **A build record is a claim about an artifact, not a fingerprint.** Every wrapper build (`env build` with a slot, `--no-slot` and `--no-lock`, and `env ensure`'s rebuild) deletes `.dev/build.json` immediately before it spawns — after admission, so a queue timeout keeps the previous artifact's true claim — and only a successful slot/`--no-slot` build whose **tree did not move while it ran** writes it back; `--no-lock` never does, and an `apps/admin` build neither reads nor writes it. A moved fingerprint is a recording problem, never a build failure (#1365): `env:ensure` still exits 0 and serves that build, nothing records it, and `env status` reports `unrecorded` — a later `env:serve` **refuses** it (`unrecorded (no build record covers it: …)`), and `bun run env:build` records it, after which `serve` starts it. On a nonzero or timed-out exit the wrapper moves `apps/web/.next` aside to `apps/web/.next.failed-<timestamp>` and removes the record **before releasing its slot**; the reclaim path does the same for this checkout when the launcher died and leaves a foreign worktree to its own next build. A successful build deletes that leftover (one is kept only until the tree builds again) and `env status` lists it under `build.failed` meanwhile. `env status` and `env serve` accept an artifact as `current` only when the fingerprint matches, the record exists, and `.next/BUILD_ID` is not newer than the record's `builtAt`; the other answers are reported distinctly, in text and in `--json` (`build.state`): `stale` (the tree or the inlined env moved), `unrecorded` (no record describes this artifact — a raw `next build` moves `.next/BUILD_ID` past the record's `builtAt` and the mtime rule catches it, a `--no-lock` build writes none, and a build whose tree moved while it ran is deliberately not recorded even though it is served) and `missing`. `env serve` refuses all four non-current answers — including `null`/`unknown`, when the fingerprint cannot be computed — and names `env:build`; `env build` rebuilds them. `env status` never reads the stack's keys, so it judges the **tree** against the record's own `envHash`: it can say `current` while `serve` refuses `stale` because only the inlined environment moved.
- **The shared QA stack is protected**: the tool never leases or suggests the shared QA app port (`:3010`, excluded from the app-port candidates), and shared mode is opt-in via `SUPABASE_SHARED=1` (see above), where it never mutates the shared stack.
- **`apps/admin` has no lifecycle command of its own, but it is not outside the build guard.** Use the standalone `bun run dev:admin` shortcut (or the workspace's own `bun run --filter @studiq/admin dev`) plus `env:build --app admin`/`start:admin`. Admin's build takes the same slot and the same `prebuild` guard as web; it has no fingerprint and no build record of its own (ADR-0014, decision 6). Admin binds loopback only and has no app-specific env file.

| Variable                        | Source                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `APP_PORT`                      | root `.env.local` (default `3000`)                                                                                        |
| `APP_URL`                       | root `.env.local` (defaults to `http://localhost:$APP_PORT`)                                                              |
| `APP_ENV`                       | root `.env.local` (default `development` in the `env` tool; the app defaults to `production`)                             |
| `NEXT_PUBLIC_SITE_URL`          | root `.env.local` (defaults to `APP_URL`)                                                                                 |
| `SUPABASE_STACK`                | root `.env.local`; named stack in this checkout (blank = branch default)                                                  |
| `NEXT_PUBLIC_SUPABASE_URL`      | discovered from `supabase status` (explicit only for shared/remote)                                                       |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | root `.env.local` (shared mode) or `supabase status` (local stack)                                                        |
| `SUPABASE_SERVICE_ROLE_KEY`     | root `.env.local` (shared mode) or `supabase status` (local stack)                                                        |
| `SUPABASE_SHARED`               | root `.env.local` (`0`/`1`; shared mode refuses destructive commands)                                                     |
| `STUDIQ_DEV_REGISTRY`           | root `.env.local`; blank = `${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/studiq-dev-$(id -u)`                                      |
| `STUDIQ_STACK_MODE`             | exported `1` by the `env` tool in stack mode (never in shared mode); marks this checkout's own stack for one-shot scripts |
| `DEV_BUILD_MEMORY_MB`           | root `.env.local` (default `4096`) — `env:build` heap cap                                                                 |
| `OTEL_*`                        | root `.env.local` (injected / exported by `varlock` and the `env` tool)                                                   |

### Formatting scope & blame

`bun fmt` covers JS/TS/JSON/CSS **and** Markdown, YAML, TOML and HTML. Three patterns stay out of scope via `[fmt] ignorePatterns` in `bunfig.toml`: `**/*.jsonc` (bun fmt adds trailing commas, which some JSONC readers reject), `.agents/skills/**` (skill content; third-party skills are checksummed in `skills-lock.json`, repo-owned `studiq-*` skills are not) and `eslint-suppressions.json` (the ledger `bun lint` generates).

**Skills:** repo-owned skills (`.agents/skills/studiq-*`) are edited like normal repo files and are **not** listed in `skills-lock.json`. Third-party vendored skills are checksummed there; do not hand-edit them — update them through their installer.

Repo-wide formatting passes are listed in **`.git-blame-ignore-revs`** so `git blame` blames the last real change instead of the reformat. Enable it once per clone (git does not read the file automatically — GitHub does):

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

Add the commit hash to that file in the same PR when you land a formatting-only change, and land it with a merge commit (squash/rebase rewrites the hash).

### Custom agent commands

| If you say       | What I do                                                 |
| ---------------- | --------------------------------------------------------- |
| `commit propose` | `git diff --staged` → propose conventional commit message |

### Developer workflow scripts

These scripts help devs (and agents) work with feature branches and isolated worktrees:

| Script                                  | What it does                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `scripts/switch-branch [branch]`        | Stash WIP → switch branch → pull → pop stash. Only stashes if dirty                                |
| `scripts/switch-branch -c <name>`       | Create a new branch from main, then switch to it                                                   |
| `scripts/spin <branch>`                 | Create `../<branch>` (slashes flattened) + branch off fetched `origin/main`, stamping `.spin-base` |
| `scripts/spin --list`                   | List all active worktrees and the base each one was cut from                                       |
| `scripts/spin <branch> --clean`         | Remove worktree and delete branch; refuses when it has uncommitted changes                         |
| `scripts/spin <branch> --clean --force` | Remove it even with uncommitted changes (git-ignored files are removed either way)                 |
| `scripts/pr [title]`                    | Push the current branch and open its PR. If the branch has an open PR, print its URL               |
| `scripts/pr --base <branch>`            | Create the PR against a base other than `main`; the base must exist on `origin`                    |
| `scripts/pr --draft`                    | Create a draft PR                                                                                  |
| `scripts/pr --body-file <file>`         | Read the PR body from a file (`-` reads stdin)                                                     |

`scripts/pr` runs `git push -u` each time. When there are new commits, the
pre-push hooks check them. If the push fails, it creates no PR. Without a title or `--body-file`,
`gh pr create --fill` takes the missing text from the commits. The script does
not run on `main`, and it rejects an option that it does not know.

`scripts/spin` records the full base SHA in `<worktree>/.spin-base` (git-ignored).
It is the branch's intended fork point even after `origin/main` moves; read it
when comparing the branch with its base, and `scripts/spin --list` prints the
short SHA for every worktree that has one.

#### Multi-worktree workflow

Use worktrees to run parallel tasks (e.g. multiple agents, or an app server + tests) without conflicts:

```bash
# Spin up an isolated workspace
scripts/spin feat/quiz-ui

# Move your session into it
cd ../feat-quiz-ui

# Do work, commit, push
git add -A && git commit -m "feat: add quiz UI"
git push -u origin feat/quiz-ui

# Create PR from inside the worktree
scripts/pr

# Clean up when merged
scripts/spin feat/quiz-ui --clean
```

**Stop a worktree's environment before removing the worktree.** A running web server outlives the directory and keeps its port. `scripts/spin <branch> --clean` does this itself; before `git worktree remove` or any other removal, run `bun run env:down --all --yes` inside the worktree (plain `bun run env:down` when it uses a shared stack). A named stack needs its own `--stack <name>` run.

Each worktree gets its own branch and working directory. Agents must not run `next dev` (`env:dev` is human-only and OOMs under agents); to check the app in a browser, use `bun run env:build` + `bun run env:serve` (or `bun run env:ensure --profile web`) — builds are cheap and cached. The main checkout stays untouched. Worktrees are created directly in the repo's parent directory, one per branch with `/` flattened to `-`: `feat/quiz-ui` → `../feat-quiz-ui`. `SPIN_WORKTREE_ROOT=<absolute dir>` relocates that root (e.g. `/tmp/builds/feat-quiz-ui`), for a harness or operator that keeps checkouts elsewhere.

### Running a single test

```bash
bunx vitest run __tests__/unit/services/question.service.test.ts
bunx vitest run -t "test name pattern"
```

### Import aliases

```ts
import { flashcardController } from '@studiq/server/controllers/flashcard.controller'; // app code → packages/server
import { before } from '#test/helpers/test-user'; // __tests__/helpers/test-user (test-internal imports)
```

- `@/` → `src/` **of the app the file lives in**: `apps/web/src`, `apps/admin/src`. In root-level files (`scripts/`, root configs) and in Vitest, `@/` resolves to `apps/web/src`. It is **not** mapped inside `packages/*` — a package-local `@/` would resolve to the _consuming app's_ `src/` (wrong module, sometimes silently), so package code never uses `@/` (see Import Paths below).
- `@studiq/server/*`, `@studiq/authz`, `@studiq/ui`, `@studiq/palette` → `packages/*/src/*` — wired in every app `tsconfig.json` and `vitest.config.ts`.
- `@admin/*` → `apps/admin/src/*` (admin app code; also usable from root-level tests).
- `#test` → `__tests__/` — works in both Vitest **and** Playwright (declared in vite config + tsconfig `paths`). Use it for imports _between_ test files.

---

## Architecture: Route → Controller → Model → Service

All main-app backend logic follows this strict 4-layer flow:

```
apps/web/src/app/(backend)/api/v1/*/route.ts
  → packages/server/src/controllers/*.controller.ts  (validate input, call service)
    → packages/server/src/models/*.model.ts          (Zod schemas + inferred types)
      → packages/server/src/services/*.service.ts    (business logic + DB queries)
```

The admin app mirrors the same pattern inside its own workspace: `apps/admin/src/app/(backend)/api/v1/*/route.ts` → `apps/admin/src/server/{controllers,models,services}` (imported as `@admin/server/...`, see [Admin app notes](#admin-app-notes)).

### Route layer

- Named exports: `GET`, `POST`, `PUT`, `DELETE`, `PATCH`
- `withAuth(req, handler, { allowedAccountTypes? })` from `@studiq/server/lib/with-auth` builds the `RequestContext` (`traceId`, `userId`, `accountType`, `orgRoleId`, `activeOrgId`, `groupIds`, `permissionScopes`) and wraps the handler
- Handler receives **only `ctx`** — access `req` via closure
- Return `toNextResponse(await controller.method(data, ctx))` (`toNextResponse` from `@studiq/server/lib/http-utils`)

```typescript
// apps/web/src/app/(backend)/api/v1/flashcards/route.ts
import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';

export async function GET(req: NextRequest) {
  return withAuth(req, async (ctx) => toNextResponse(await flashcardController.list(ctx)));
}
```

> **API routes are only protected by `withAuth()` in the route file** — the proxy skips `/api/*` (see Route Protection). A new API route that doesn't call `withAuth` is public.

### Controller layer

- Singleton: `export const flashcardController = wrapService(new FlashcardController(flashcardService), 'flashcard.controller')` (`wrapService` from `@studiq/server/lib/observability`)
- Import directly: `import { flashcardController } from '@studiq/server/controllers/flashcard.controller'`
- Auth check: `if (!(await can(ctx, Permission.FLASHCARD_CREATE))) return controllerResponse.error('FORBIDDEN')` — `can`/`Permission` from `@studiq/server/lib/authz`
- Validate with Zod: `CreateFooSchema.safeParse(body)` → `controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues)`
- Services return a `ServiceResult`; map it with `isFailure(result)` → `controllerResponse.error(result.error)`, else `controllerResponse.success(result.data)` / `.created(...)`
- Never throw — always return a `ControllerResponse` object literal (`controllerResponse` helpers live in `@studiq/server/lib/controller-response`)
- Response shape:

```typescript
type ControllerResponse<T = unknown> =
  | { success: true; statusCode: number; data?: T }
  | {
      success: false;
      statusCode: number;
      error: AppErrorCode;
      details?: ZodIssue[];
      errorId?: string;
    };
```

### Model layer

```typescript
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { registry, z } from '@studiq/server/lib/zod';

export const CreateFooSchema = registry.register(
  'CreateFooRequest',
  z.object({
    name: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }),
  }),
);
export type CreateFooInput = z.infer<typeof CreateFooSchema>;
```

- Zod v4 API: `{ error: ValidationErrorCode.XXX }` instead of string messages
- Always import `{ z, registry }` from `@studiq/server/lib/zod` (never from `'zod'` directly) so schemas share one Zod instance
- Register every request schema with `registry.register()` — it keeps a central catalog of all request schemas (`registry.definitions`)

### Service layer

- Class + singleton re-exported at the bottom of each file:
  `export const flashcardService = wrapService(new FlashcardService(createClient), 'flashcard.service')`
- Create the Supabase client inside each method: `const supabase = await createClient()` from `@studiq/server/lib/supabase/server`
- Return a `ServiceResult` — `success(data)` / `failure(code)` from `@studiq/server/lib/service-result` — or `throw new AppError(code)` for hard failures (code only, no message)
- Map DB errors: `toDbFailure(error)` (→ `ServiceResult`) or `mapSupabaseError(error)` (→ throws `AppError`) from `@studiq/server/lib/supabase-errors`
- Read PostgREST results through `@studiq/server/lib/supabase/rows`: `dbRows(data)` for a list or embed, `dbCount(row.child)` for a `select('child(count)')` aggregate, `dbNested(value)` for a single-object embed. A raw `data ?? []` is exactly what `typescript/no-unnecessary-condition` reports as dead, so the fallback lives in the helper and not at the call site. Use `.maybeSingle()` whenever "no row" is a domain answer; `.single()` stays for insert/update `.select().single()`, where zero rows is a server fault. Third-party result objects follow the same rule through `@studiq/server/lib/partial-result`
- Permission checks (all from `@studiq/server/lib/authz`):
  - `await check(ctx, Permission.XXX, resource)` — throws `AppError('FORBIDDEN')` on mismatch
  - `await accessibleFilter(ctx, Permission.XXX, resourceType)` / `buildQueryFilter(ctx, Permission.XXX)` — RLS-safe filters for list queries
  - `hasPermission(ctx, Permission.XXX)` — synchronous ctx-only variant (a content write cannot hold `group`: sharing grants read, #961)

### Admin app notes

- `apps/admin` is an **internal tool, not a product surface**, and has **no app-level auth**. It is **not deployed** (repo-only/local-only): admin API routes skip `withAuth` and use the service-role client. Do not deploy it until the ordered blockers in `docs/decisions/0009-admin-is-internal-not-deployed.md` clear; if it is ever deployed, the edge gate is mandatory. See that ADR.
- Admin controllers/services live in `apps/admin/src/server/*`, imported as `@admin/server/controllers/*.controller`
- Admin services use the service-role client: `@admin/lib/supabase/admin-client` (no user JWT, no RLS context)

---

## Error Handling

- `AppError(code: AppErrorCode)` — thrown by services (e.g. `check()` on a permission mismatch). `withAuth`'s catch block maps it to its HTTP status (`SyntaxError` → 400, `AppError` → its status, anything else → 500) and records the exception on the root span; **every 4xx/5xx response is logged** (WARN/ERROR) via `@studiq/server/lib/log` (which falls back to `console` when the OTel pipeline is off). Routes can also catch explicitly with `handleApiError(error, fallback, ctx)` from `@studiq/server/lib/http-utils`. `withSupervision`/`wrapService` record failures as OTEL span errors
- Error codes → HTTP status via `APP_ERRORS` in `@studiq/server/lib/errors`:
  `BAD_REQUEST` (400), `UNAUTHORIZED` (401), `FEATURE_REQUIRES_UPGRADE` (402), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `GONE` (410), `UNPROCESSABLE_ENTITY` (422), `RATE_LIMITED` (429), `USAGE_LIMIT_EXCEEDED` (429), `INTERNAL_SERVER` (500), `SERVICE_UNAVAILABLE` (503)
- `mapSupabaseError` / `toDbFailure` map PG codes via `PG_ERROR_MAP`: PGRST116→NOT_FOUND, 23505→CONFLICT, 23503/23502/23514→BAD_REQUEST; anything else becomes a `DatabaseError` / `INTERNAL_SERVER`
- Business failures travel as `ServiceResult` (`success`/`failure`), not exceptions — see the Service layer

---

## Observability (OTel traces + metrics + logs)

Telemetry is OpenTelemetry-only. Traces/metrics/logs all ship via OTLP to the
OTel Collector (`docker compose up`), which fans out to Tempo (traces),
Prometheus (metrics) and Loki (logs); Grafana runs at `:7001`.

> **One observability stack per machine, owned by the primary checkout.** It is
> not per checkout or worktree. Never start `docker compose` from a worktree:
> the fixed Compose project (`studiq-observability`) and fixed host ports mean a
> second start conflicts or mutates the same stack. If Grafana/Tempo/Loki are
> down, start it once from the primary checkout (`git worktree list` first entry;
> `/workspaces/studiq` on this VM): `cd <primary> && docker compose up -d`.
> `bun run env:doctor` prints the health and the exact start command.
> `env:ensure` exports `OTEL_SERVICE_NAME=studiq-<branch>` and
> `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:7318`, so one collector can tell
> worktrees apart; an explicit value in `.env.local` still wins.
> The agent MCP token is provisioned, not pasted: `bun run env:observability ensure`
> mints a Viewer service-account token into
> `~/.config/studiq/observability/grafana-mcp-token` (0600) and revokes the
> credential it supersedes; `env:ensure` does it best-effort, and
> `opencode.jsonc` reads it with `{file:...}`. `env:doctor` reports
> `observability.auth`; after a re-mint, run `opencode service restart`
> (a config reload does not respawn an already-running MCP server).
> The Grafana admin password is a local-only `admin` default: override it in the
> `docker compose` process environment or with `--env-file .env.local`, never a
> root `.env` (`.env.local` is the only values file and `bun run lint` rejects
> the former).
> If the stack or MCP is down, agents must not substitute a local correlation id
> for a trace id or file a server-side root cause without the span/log. Run
> `bun run env:doctor` and `bun run env:observability ensure`; if you do not own
> the primary checkout, stop and report `BLOCKED/env` for the coordinator to start it.

- Telemetry is registered in `apps/web/src/lib/telemetry.ts`;
  `apps/web/src/instrumentation.ts` calls `registerTelemetry()` after the mail
  and payment boot checks. Everything is disabled when `OTEL_SDK_DISABLED=true`
  (unit tests set this)
- Traces use `@vercel/otel` (`registerOTel`): it reads the OTLP environment
  variables, exports OTLP/HTTP, and flushes the root span through `waitUntil` on
  Vercel. A long-lived server keeps the batch timer
- Logs keep the app's own `LoggerProvider` with a `BatchLogRecordProcessor`,
  wrapped by `FlushWithinInvocationLogProcessor`. The wrapper chains `forceFlush`
  calls and passes each chained flush to `waitUntil` when a Vercel request
  context exists, so a record emitted during an in-flight flush still leaves the
  batch before the instance freezes. Outside Vercel the batch timer exports on
  its own schedule
- App metrics register only on a long-lived server. When `VERCEL_ENV` is set, no
  meter provider is registered, because a per-instance counter resets on every
  cold start. Locally the periodic reader exports every 15 s. Platform metrics
  and synthetic checks are a later slice
- `withAuth` starts a span per API request, sets `ctx.traceId` to the real span
  trace id, and returns it in the **`x-trace-id`** response header (success and
  error paths); the app error code is echoed as `x-error-code`. The root
  `METHOD /api/**` span is marked `ERROR` for any `http.status_code >= 400`, and
  **every 4xx/5xx response is logged** (WARN for 4xx, ERROR for 5xx) with
  `http.method`, `http.url`, `http.status_code` and `error.code`, so failures are
  searchable in Loki and correlated to Tempo by `trace_id`. `withSupervision` /
  `wrapService` (`@studiq/server/lib/observability`) wrap every controller/service
  method — span name `service.method`, attributes include `duration.ms` and `error.code`
- Metrics live in `@studiq/server/lib/observability.ts` (`metrics.getMeter('studiq')`):
  `http.server.duration`, `http.server.request.total`, `http.server.active_requests`
  (recorded in `withAuth`) and `controller.method.duration` (recorded in
  `withSupervision`). The Collector adds the `studiq` namespace. **Bounded labels
  only** (`http.method`, `http.status_code`, `service.name`, `code.function`,
  `account_type`) — never `user_id`/`trace_id`
- `supabase-errors.ts` annotates the active span with `db.error.code/_message/_details/_hint`
  before collapsing a Postgres error into a generic `AppErrorCode`, so failures
  aren't bare `BAD_REQUEST`
- **`packages/server/src/lib/log.ts` is the one deliberate logger module**
  (`log()` / `warn()` / `error()` over `logs.getLogger('studiq')`). It exists so
  records carry the active `trace_id` for Loki ↔ Tempo correlation, and **falls
  back to `console` whenever the logs pipeline is inactive** (`OTEL_SDK_DISABLED=true`
  or before `instrumentation.ts` registers the provider) so errors are never lost.
  `logs` and `SeverityNumber` come from `@opentelemetry/api`, the registry
  `telemetry.ts` registers; `@opentelemetry/api-logs` is a separate legacy
  registry whose records never reach the exporter (#1110).
  Do not invent `@/lib/logger` or add a second logging abstraction
- Agent step/tool traces are persisted via `enqueueTrace` (`@studiq/server/lib/trace-queue`) → `agent-trace.service`
- Config: `otel-collector-config.yml`, `tempo.yml`, `loki-config.yml`,
  `prometheus.yml`, `grafana/`. Debugging loop: `docs/observability-debugging.md`

---

## Supabase Clients

Use the right client for the context — there is **no browser-side Supabase client**; the frontend talks to the REST API via `apps/web/src/lib/api.ts`:

| File                                                                                  | When                                 | How                                                                  |
| ------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------- |
| `packages/server/src/lib/supabase/server.ts` (`@studiq/server/lib/supabase/server`)   | Server: API routes, services         | `createServerClient` with cookie handling                            |
| `packages/server/src/lib/supabase/service.ts` (`@studiq/server/lib/supabase/service`) | Service role (migrations, admin ops) | Service role key, `autoRefreshToken: false`, `persistSession: false` |
| `packages/server/src/lib/supabase/session.ts` (`@studiq/server/lib/supabase/session`) | Web proxy session refresh            | `updateSession(request)`                                             |
| `apps/admin/src/lib/supabase/{service,admin-client}.ts` (`@admin/lib/supabase/...`)   | Admin app                            | Service-role client (no user JWT)                                    |

---

## Route Protection (proxy)

Next.js 16 uses `proxy.ts` — **do NOT rename it to `middleware.ts`**:

- `apps/web/src/proxy.ts` — main app: for non-API paths it reads the session, then applies `routeRules`. A document load, a server action and a token at or near expiry take the authoritative `updateSession` refresh (`supabase.auth.getUser()`, one Supabase round trip); an RSC or prefetch request is decided from the session cookie alone (`decideSession`), so a navigation does not pay that round trip (#1890). Every `/api/*` request returns early — before the session read and before any rule is evaluated — so `withAuth()` in the route file is the authoritative (and only) API authentication gate.
- `apps/admin` has **no `proxy.ts`** and no app-level auth, and it is **not deployed**. Its API routes are not `withAuth`-protected. Do not expose it; deployment is blocked until the ADR-0009 blockers clear. See `docs/decisions/0009-admin-is-internal-not-deployed.md`.

Rules live in `packages/server/src/config/routes.config.ts` (`routeRules`) — evaluated in order, for UI paths only: the proxy returns for `/api/*` before `routeRules` is consulted, so an API rule could never run and none is declared.

1. If the user is logged in and `redirectIfAuthenticated` matches → redirect to the neutral `/dashboard` landing (never an area: which area is home is the active org's permissions, which the proxy cannot read); an untyped session goes to `/setup`, the one gated product route it may reach
2. If `requireAuth` + no session → redirect to `/login?next=…`
3. If the session has no account type and the rule does not opt in with `allowUntyped` → redirect to `/setup` (ADR-0016 §4.2: untyped is a first-class gated state, and the predicate is per rule, never a catch-all — a path with no rule passes as a public page, which is how `/join` forwards its token)
4. If `allowedAccountTypes` + account type mismatch → redirect to `/dashboard` (no UI route rule declares a persona; `/setup` is auth-only with `allowUntyped`)

API auth is per handler. `withAuth()` (a claim-bearing caller) or `withSession()` (a proven user with no claim, ADR-0016 §4.2) in the route file is the only gate — the proxy skips `/api/*`; the handlers that are deliberately open are declared in `PUBLIC_API` in the same `routes.config.ts`, and `__tests__/unit/proxy/api-auth-inventory.test.ts` fails on an undeclared open handler, on a declaration that no longer matches a route, or on a route rule that claims an API path. `subscription-plans` is the public pricing catalogue (`listPublic`/`getByKey`, no session). `stripe/webhook` is public because Stripe cannot send a session (signature-verified under the `stripe` driver); the mock driver still authenticates the caller itself (`withAuth`) and must keep doing so. A new route outside the declared set is public unless it calls `withAuth()` or `withSession()`.

UI dashboards: `/manage`, `/edu`, `/app` are **auth-only** — a link is navigation, the API is the boundary (ADR-0015 §7.1). `apps/web/src/lib/dashboard-home.ts#resolveDashboardArea(permissions)` is the one place that picks the area (any `org.*` → `/manage`; else `group.manage`/`group.invite`/`group.member.manage` → `/edu`; else `/app`), called from the client-side landing (`/dashboard`), the org switch, the user menu, the account panel, entity-not-found and `stripe-checkout-redirect`'s billing link; `/setup` and `billing/success` return to the landing instead of naming an area. Login/register redirect logged-in users to `/dashboard`. The system admin panel is the **separate `apps/admin` app** (port 4000), not a route in `apps/web`.

---

## RBAC

**Account types** (`AccountType` enum in `@studiq/authz` — `packages/authz/src/types.ts`):
`STUDENT | EDUCATOR | MANAGER`

- `RequestContext.accountType` carries the caller's type (from `app_metadata.account_type` in the JWT)
- **Permissions**: `Permission` map + `PermissionScope` (`own | group | organization | any`) in `@studiq/authz` (`packages/authz/src/lib/permissions.ts`)
- Scopes are resolved per request by `withAuth` from `org_role_permissions` for the active org (`active_org_id` cookie); students/educators default to `own` for CRUD actions outside an org role
- Server helpers (`@studiq/server/lib/authz`):
  - `can(ctx, permission, resource?)` / `check(ctx, permission, resource)` — async resource-aware checks (`check` throws `FORBIDDEN`) — **this is what controllers and services use**
  - `accessibleFilter(ctx, permission, resourceType)` / `buildQueryFilter(ctx, permission)` — RLS-safe query filters
  - `hasPermission(ctx, permission)` — synchronous ctx-only variant (a content write cannot hold `group`: sharing grants read, #961)
- Frontend: **`usePermission()` (`apps/web/src/hooks/use-permission.ts`) is the single source of truth for permission gating** — it returns a checker for one permission (`permission('deck.update', { createdBy })`) backed by `/api/v1/me/permissions`. Entitlements: `useEntitlement()` (`apps/web/src/hooks/use-entitlement.ts`) backed by `/api/v1/me/entitlements` (`entitlement('ai.chat')`). Both endpoints echo the `orgId` they resolved for, and both query keys are partitioned by it — `['permissions', orgId]` / `['entitlements', orgId]`, with `'personal'` when there is no active org — so an org switch cannot serve the previous org's answer. Drop both (plus `['me','plan']`, `['ai']` and `['question-reports']`) through `invalidateAuthority()` (`apps/web/src/lib/query-cache.ts`) on an org switch, a role save/delete, a seat change and a checkout.

---

## i18n

- `next-intl` with `getRequestConfig` pulling locale from the `NEXT_LOCALE` cookie (defaults `'pl'`) — config in `apps/web/src/i18n/request.ts` and `apps/admin/src/i18n/request.ts`
- To verify both locales there is no header switcher: `LanguageSwitcher` renders in the footer (`apps/web/src/components/layout/Footer.tsx`), and the cookie can be set directly — `NEXT_LOCALE=pl` or `NEXT_LOCALE=en`.
- Messages in `apps/web/src/i18n/messages/{locale}.json` (admin: `apps/admin/src/i18n/messages/{locale}.json`) — nested per component/page
- ICU message format for plurals
- Server error codes are returned as `APP_ERRORS` codes (e.g. `ERROR_FORBIDDEN`); message files carry `ERROR_*` keys for most of them
- `Common` namespace auto-merged into all other namespaces (`mergeCommon` in `request.ts`)

---

## Frontend Conventions

### Data fetching

- `useApiQuery<T>({ queryKey, url, enabled?, staleTime?, gcTime? })` — wraps `useQuery`, default `staleTime: Infinity`, `gcTime: 30 min` (`apps/web/src/hooks/use-api.ts`)
- `useApiMutation<TData, TVars>({ mutationFn, invalidateKeys?, optimisticUpdate?, onMutate?, onError?, onSettled? })` — wraps `useMutation`, auto-invalidates keys on success and supports optimistic snapshots
- `apiGet`, `apiPost`, `apiPut`, `apiDelete`, `apiUploadFile` — raw fetch wrappers in `apps/web/src/lib/api.ts`
- Query keys in `apps/web/src/lib/query-keys.ts` — hierarchical `as const` assertions

### Disabled versus hidden controls

A control that is disabled because an action is **not yet** possible stays visible and disabled, with a tooltip that states the reason and when it becomes possible. Hide a control only when the action will **never** be possible for that caller (a permission they lack, a state that cannot change). A disabled button does not fire pointer events, so keep the control focusable (an `aria-disabled` button that ignores clicks) or wrap it in a focusable element inside `TooltipTrigger asChild`, and use the `Tooltip` from `@studiq/ui`.

---

## Naming Conventions

| Type           | Pattern           | Example                                                |
| -------------- | ----------------- | ------------------------------------------------------ |
| Services       | `*.service.ts`    | `question.service.ts`                                  |
| Controllers    | `*.controller.ts` | `question.controller.ts`                               |
| Models         | `*.model.ts`      | `question.model.ts`                                    |
| Routes         | `route.ts`        | `apps/web/src/app/(backend)/api/v1/questions/route.ts` |
| Tests          | `*.test.ts`       | `question.service.test.ts`                             |
| Frontend hooks | `use-*.ts`        | `use-api.ts`                                           |

---

## Testing

| Type        | Framework  | Location                 | Notes                                    |
| ----------- | ---------- | ------------------------ | ---------------------------------------- |
| Unit        | Vitest     | `__tests__/unit/`        | Mocked Supabase via `__tests__/setup.ts` |
| Integration | Vitest     | `__tests__/integration/` | Real local Supabase instance             |
| E2E         | Playwright | `__tests__/e2e/`         | Chromium, Firefox, WebKit                |

- **Mock**: `vi.mock('@studiq/server/lib/supabase/server')` is registered in `__tests__/setup.ts` — unit tests override via the `mockSupabaseClient()` helper
- **Mock helper**: `__tests__/helpers/supabase-mock.ts`
- **Playwright wait budgets** come from `playwright/base.ts` (`defineSuiteConfig`), merged into both the e2e and QA runners: 4 s per action and per `expect`, 6 s per navigation (a document load through the proxy's session refresh plus the dashboard redirect, measured at p99 2.2 s under load; CI's 4-vCPU runner exceeded 3 s). The per-test `timeout` (Playwright's 30 s in e2e, 90 s in QA) is a whole-flow budget, not a wait budget — a step that genuinely needs longer (a 5 s autosave debounce, a poll across several API round trips) overrides that single call with `{ timeout: … }` and a comment.
- **Flakes are recorded, not discovered by memory**: every Playwright step writes a JSON report and uploads it whether the leg was green or red, and `bun run flaky` ranks what wobbled across runs ([docs/ci.md](docs/ci.md#flaky-tests)). Ask it before "hunting for flaky tests" by reading logs.
- Tests run sequentially within files (`sequence.concurrent: false`); file-level parallelism is on (`fileParallelism: true`)
- Coverage targets `packages/server/src/**/*.ts` (excludes `routes.config.ts`)
- **A test must be able to fail before it counts.** When you add or strengthen a test, prove it: apply the change it claims to catch and watch it go red. `bun run mutate -- --file <source> --find "<exact line>" --replace "<broken line>" --test <test file> --name "<exact title>"` does one mutation, runs that one test, reverts, and reports `KILLED` / `SURVIVED` / `ERROR` (`--spec` for a PR's table, `--json` for NDJSON). A test you cannot make fail is not yet a test — it is a claim. `SURVIVED` on a fix means the fix is unproven; a `-t` filter that matches nothing is `ERROR`, never a survivor. Method, recipes and the authoring/review/pruning intents: `.agents/skills/mutation-gate/SKILL.md`
- **Load testing**: `scripts/load-test/` — `seed.ts` provisions accounts via the Supabase Admin API; `bots.ts` drives concurrent role-based journeys (`--shards` spreads them over CPU cores). See `scripts/load-test/README.md`
- **QA cases**: `__tests__/qa/<AREA>/<ID>.spec.ts` (one spec per case ID) with a tenant profile in `__tests__/qa/profiles/<ID>.json`; `bun run test:qa`, seeded by `bun scripts/qa-tenant.ts`. Adding, mutating or pruning one: `.agents/skills/studiq-qa-case/SKILL.md`

---

## Import Paths

**Rule:** Never use relative import paths (`./...`, `../...`, `../../...`). **Always use full aliases:**

| Where                                                          | Alias                                                     | Example                                                                                     |
| -------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| App code (web)                                                 | `@/` → `apps/web/src/`                                    | `import { cn } from '@/lib/utils'`                                                          |
| App code (admin)                                               | `@/` / `@admin/` → `apps/admin/src/`                      | `import { featureFlagController } from '@admin/server/controllers/feature-flag.controller'` |
| Shared backend                                                 | `@studiq/server/*` → `packages/server/src/*`              | `import { withAuth } from '@studiq/server/lib/with-auth'`                                   |
| Inside a package (`packages/*`)                                | relative (`./`, `../`) — **within the same package only** | `import { PermissionScope } from './permissions'`                                           |
| Test-internal (files importing other files under `__tests__/`) | `#test/` → `__tests__/`                                   | `import { before } from '#test/helpers/test-user'`                                          |
| Root config from a unit test (relative imports are banned)     | `#root/` → repo root                                      | `import config from '#root/playwright.config'`                                              |

- Mixed test files (importing both app + test code): `@/` (or `@studiq/*`) for app modules, `#test/` for test modules — never `./` or `../`.
- Applies to static imports, side-effect imports (`import './x'`), dynamic imports (`import('./x')`) and `require()`.
- Enforced by two guards, both wired into `bun run lint`:
  - **Bun lint** `no-restricted-imports` (patterns `./**`, `../**`) — enabled for `apps/web/src`, `apps/admin/src` and `__tests__`; **disabled for `packages/**`** (a package must use relative imports internally — see the table above).
  - **`bun scripts/check-import-paths.ts`** — bans _all_ relative imports in `apps/web/src`, `apps/admin/src` and `__tests__`, and bans _cross-package_ relative imports in `packages/*` (intra-package relatives are allowed).
- `bun run lint` runs `bun lint` over the same scopes, so packages and tests are linted by the same command the hooks run.
- **`bun run lint` is expected to be green on `main`** — treat any failure as a real regression, not known debt.
- Asset imports (`.css`, `.svg`, images) follow the same rule: `@/app/globals.css` etc.

---

## Key Gotchas

- **CodeRabbit is manual only** — `.coderabbit.yaml` keeps `auto_review.enabled: false` and no label trigger, so nothing reviews a PR automatically. Request a pass with `@coderabbitai review` for a `size/XL` or sensitive PR; normal PRs use `.agents/skills/studiq-review/SKILL.md`.
- **Fresh worktree = `bun install` first** — dependencies are per checkout, not shared. Without them, `bun run lint` reports missing-module noise and `typecheck:all` fails with `Cannot find type definition file for 'bun'`. `scripts/spin` runs `bun install --frozen-lockfile` for you (`--no-install` opts out); a manual `git worktree add` still needs the command.
- **Bare `bun test` ≠ Vitest** — it starts Bun's built-in test runner. Use `bun run test` / `bun run test:unit` (`vitest run __tests__/unit/`).
- **`next start` keep-alive**: `apps/web`'s `start` script passes `--keepAliveTimeout 55000` (and every runner that calls `next start` directly must too). Node's 5 s default closes an idle keep-alive socket while Playwright's `APIRequestContext` — a raw `http.Agent({ keepAlive: true })` with no `ECONNRESET` retry — is still pooling it, so the next `page.request.*` after a UI phase dies with `read ECONNRESET`. Keep the value below Node's 60 s `headersTimeout`; Next exposes no flag to raise that one.
- **`lint` has no typecheck step** — run `bun run lint:all` (or `bun run typecheck`) when you need a typecheck.
- **`proxy.ts`**: Next.js 16 uses `proxy.ts` (not `middleware.ts`) — `apps/web/src/proxy.ts` (route rules). `apps/admin` has no proxy and no app-level auth, and it is not deployed; if it is ever deployed, protect it at the edge. Do not rename.
- **`@studiq/server/lib/zod`**: Always import `{ z, registry }` from here, not from `'zod'` — shares one Zod instance and the schema registry
- **No backward compatibility layers**: Pre-market app. Delete old code paths and deprecated keys cleanly, never keep them "just in case"
- **Avatar routes**: `/api/v1/avatar/user/[seed]` and `/api/v1/avatar/org/[seed]` are public (DiceBear). `@dicebear/core` is server-only.
- **New API endpoints**: wrap every handler in `withAuth()` (or `withSession()` for the session-only surfaces of ADR-0016 §4.2) — the proxy skips `/api/*`, so a route with neither gate is public. A deliberately public route must be declared in `PUBLIC_API` (`packages/server/src/config/routes.config.ts`); `__tests__/unit/proxy/api-auth-inventory.test.ts` fails otherwise.
- **New UI routes**: add a `RouteRule` to `packages/server/src/config/routes.config.ts` if the route needs auth, account-type restrictions, or a logged-in redirect.
- **New DB tables**: add a migration in `supabase/migrations/` (unique timestamp prefix — `bun run lint` enforces it)
- **Payment posture uses `APP_ENV`, never `NODE_ENV`** — production is the default; `PAYMENT_DRIVER=mock` is a boot error there (no override), production rejects test keys and needs an `https://` non-localhost site URL. Dev/test/QA must set `APP_ENV` explicitly. See `packages/server/src/lib/app-env.ts` and `docs/deployment.md`.
- **Supabase `eq(col, null)` is not `IS NULL`** — `.eq('organization_id', ctx.activeOrgId)` with `activeOrgId === null` serialises to `organization_id=eq.null`, which Postgres rejects on a `uuid` column (`22P02`, surfacing as a 500 — #148). For NOT NULL org columns guard first (`if (!ctx.activeOrgId) return failure('FORBIDDEN')`); for nullable-org personal content apply the org filter only when set (`if (ctx.activeOrgId) query = query.eq(...)`), matching `accessibleFilter`'s `own` scope.
- **No barrel files**: Every import uses direct file paths (e.g. `@studiq/server/services/flashcard.service` not `@studiq/server/services`). Bun lint's `oxc/no-barrel-file` rule enforces this. Sole exception: a package entrypoint (`packages/<name>/src/index.ts`) must re-export its public surface — `oxc/no-barrel-file` is disabled for those two files.
- **Root `tsconfig.json`** excludes `apps/admin` (it has its own config and `typecheck:admin` script) — a hand-run root `bun check` must stay at zero errors; use the per-workspace scripts for app code.

---

## Writing Style

Write all prose, comments, and replies in ASD-STE100 Simplified Technical English: use active voice, simple present tense, one word per meaning, and short literal sentences with no metaphors or filler.

This rule applies to issues, PR bodies, review comments, commit bodies, docs, and agent replies. UI strings follow the i18n rules and the product voice.

Never publish an absolute location on this machine (`/workspaces/…`, `/home/…`, `/Users/…`, `/tmp/…`, `~/…`, a `file://` URL) or a `localhost`/`127.0.0.1`/`0.0.0.0` claim outside code: the reader has no such checkout, so cite a commit SHA, a CI run URL or an uploaded attachment instead — `scripts/pr` and the `pr-text` workflow check the title and body, and `bun scripts/check-public-text.ts --file <body>` checks a review or a comment before you post it. A repo-relative name such as `.dev/env.json` is not a location on a machine; to quote an absolute path on purpose, put `<!-- allow-local-paths: <reason> -->` above the line, outside a fenced block.

---

## Tautology Is Harmful

A tautology is anything that restates something already true instead of adding information: a comment that repeats the code, a label that repeats the value, a test that asserts itself, a component that re-wraps a component. **If deleting it loses no information, delete it.** Tautologies are not neutral filler — they inflate diffs, rot into lies, and bury the real signal in review.

- **Comments explain _why_, never _what_.** `// increment counter` above `counter++`, `// fetch the user` above `getUser()`, `// return result` above `return result` — noise. The same goes for diff narration: `// removed the old path`, `// was handled upstream`, `// now uses X` describe a commit, not the code, and go stale the moment someone reads the file without the diff in front of them. Git history is the changelog; the file should read as if it had always been this way. A comment earns its place only by recording a constraint, workaround or trade-off a reader cannot infer from the code.
- **Tests assert behaviour, not themselves.** `expect(1).toBe(1)`, `expect(v).toBe(v)`, a test whose only assertion is that a mock was called, a test whose only content is its name — none of these can fail for the reason they claim to guard. A test must pin an outcome the _production_ code could plausibly break: an observable result, an error code, a persisted row, a rendered state. Ask "what real change would turn this red?" — if the answer is "nothing", delete it. `bun run mutate` answers it mechanically: apply a plausible regression to the production line, run the one named test, revert (`.agents/skills/mutation-gate/SKILL.md`). A purity check is legitimate, but bind the first result (`const first = f(x); expect(f(x)).toBe(first)`), do not compare two identical calls.
- **Labels and UI copy carry meaning or they go.** A field label identical to its placeholder, a "Status: Active" badge beside text that already says Active, a "Saved" toast on a save with no failure mode, a heading restated in the paragraph under it — redundant chrome, not clarity. Label only when it distinguishes (unit, scope, consequence), and let each fact appear once.
- **Components compose, they do not re-name.** A wrapper that only forwards props, a `<Card>` that renders another `<Card>`, a "Layout" that adds one matching `<div>`, an "EmptyState" that is just its own title — each adds an indirection layer, a file, an import and a future migration for zero behaviour. Introduce a component when it owns behaviour, layout or accessibility semantics reused in more than one place; otherwise inline it.

Enforced where it is decidable, not by reviewer memory:

- `bun run review:static` — oxlint (`no-self-compare`, `vitest/expect-expect`) plus the ast-grep rules in `sgconfig.yml` (self-asserting `expect`, label == placeholder, comment narrates a diff with `//` or a single-line `/* */`). Runs in `verify.yml`; `studiq-review` runs it with `-- --changed origin/main` and cites the rule id.
- `bun run lint` — the rest of the shape-level redundancies (`no-dupe-else-if`, `no-unnecessary-boolean-literal-compare`, `jsx-a11y/no-redundant-roles`).
- Still human/agent judgement: comments that restate code in different words, redundant labels that differ by a word, single-use wrapper components. Two existing gates cover the mechanical part: `bun run knip` finds unused components, and jscpd (`.jscpd.json`, `docs/ci.md → Duplication`) fails a PR that adds a copy-pasted block. The rest is a review finding, not a style nit.
