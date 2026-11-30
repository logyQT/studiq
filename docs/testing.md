# Testing

## Overview

The project uses two testing frameworks:

| Framework  | Purpose                    | Location                                    |
| ---------- | -------------------------- | ------------------------------------------- |
| Vitest     | Unit and integration tests | `__tests__/unit/`, `__tests__/integration/` |
| Playwright | End-to-end tests           | `__tests__/e2e/`                            |

## Unit Tests

Unit tests cover individual services, controllers, models, and guards. They mock the Supabase client to isolate business logic from the database.

**Location:** `__tests__/unit/`

```
__tests__/unit/
  controllers/        # Controller unit tests (auth, flashcards, quizzes, etc.)
  guards/             # Guard unit tests (auth.guard, role.guard)
  models/             # Model validation tests
  services/           # Service unit tests (mocked Supabase)
```

## Integration Tests

Integration tests hit a real local Supabase instance. They verify that API routes, controllers, services, and the database work together end-to-end.

Accounts, organizations, roles, the default group and memberships come from the shared
tenant seeder (`__tests__/helpers/tenant-seed.ts`, also used by `scripts/e2e-seed.ts`);
content is still created through the real API routes. There are no shared per-run accounts.

**Location:** `__tests__/integration/`

**Covered domains:**

- Authentication (register, login, logout)
- Subjects, questions, quizzes, quiz attempts
- Flashcards, decks, topics, practice
- Invitations, university members
- Statistics, health checks

## E2E Tests

Playwright tests run against the full application in a real browser.

**Location:** `__tests__/e2e/` — conventions are in
[`e2e-campaign.md`](plans/archive/e2e-campaign.md) (archived).

**One spec per case, one tenant per case.** Each test provisions its own organization and
accounts, so specs can run in any order at N workers. Cross-test interference is a tenant
leak, not a flake. The QA-case suite that implements this for the tester document lives in
`__tests__/qa/<AREA>/<ID>.spec.ts` (`bun run test:qa`, seeded by
`bun scripts/qa-tenant.ts`); how a case becomes a spec:
`.agents/skills/studiq-qa-case/SKILL.md`.

**Covered flows today:** login and registration, student flashcard practice, teacher question
management, quiz editor, invites. Case coverage: [`qa/coverage.md`](../qa/coverage.md) —
170 e2e · 10 API-level · 8 manual-owned (4 of them with a partial spec) of 188 cases; status in
`#926`.

**The suite tests this checkout's app, and the runner never starts it.** `APP_PORT` is leased
per checkout, so the base URL comes from `E2E_APP_URL`, then `APP_URL` (`env:run` exports it
to the command it starts; `env:ensure` exports it to the server it starts, not to your shell),
then the app `.dev/env.json` records. CI alone falls back to `http://localhost:3000`, where
its runner serves.

A local run needs this checkout's app already up: start it with
`bun run env:ensure --profile e2e`, which builds, serves and seeds this checkout's e2e
tenants. With the app down, the run refuses before the seed, names that command and starts
nothing. Outside CI, a run that resolves no URL stops with the same instruction, a local URL
that nothing answers on is a refusal, and a URL that answers on a port another checkout leases
stops the run and names that checkout (#1601). The manifest is a record, not a lease: it
proves a port only while its `app.serving` is true, its `app.pid` is alive and that process
works inside this checkout; otherwise the registry lease decides. `E2E_APP_URL` is the escape
hatch: it can name a preview deployment or a sibling checkout on purpose, but that app must
answer too, because Playwright starts no server.

## Running Tests

```bash
bun run test              # Run the full Vitest unit/integration suite
bun run test:unit         # Run unit tests only
bun run test:integration  # Run integration tests only
bun run test:watch        # Watch mode (re-runs on file changes)
bun run test:coverage     # Run with coverage report
```

Vitest sets `APP_ENV=test` and `PAYMENT_DRIVER=mock` in `vitest.config.ts`, so
unit and integration tests never need Stripe configuration. Those two values
are the only reason the mock driver may run in CI; production is the default
posture when `APP_ENV` is unset and rejects `PAYMENT_DRIVER=mock` outright.
E2E and QA set `APP_ENV=qa` + `PAYMENT_DRIVER=mock` in the workflow env files.

Integration tests read the stack from the environment
(`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`); `bun run env:run -- bun run test:integration` exports
them from this checkout's stack. `SUPABASE_DB_URL` is
optional and only `invite-accept.test.ts` reads it: the default-group half of
`#1067` has to raise inside the `accept_org_invitation()` transaction, which no
PostgREST call can do, so that one case arms a trigger over the direct
connection. It is skipped when the var is missing and refuses a non-local host.

## Stripe secrets in CI and forks

- Unit and integration tests need no Stripe secret **by default**:
  `vitest.config.ts` forces `APP_ENV=test` + `PAYMENT_DRIVER=mock`.
- Fork PRs receive no repository variables or secrets from GitHub and run the
  full gate with the mock driver. The dedicated sandbox job is gated on the
  `STRIPE_SANDBOX_ENABLED` repository variable, which a fork does not get, so a
  fork PR never starts it.
- The dedicated sandbox suite **is wired into CI**: the non-required
  `stripe-sandbox` job runs on the nightly schedule, a manual dispatch, a PR
  labelled `payments`, or a payment-surface diff. Setup, variables and the
  trigger: [CI → Stripe sandbox suite](ci.md#stripe-sandbox-suite).
- The dedicated suite accepts **only** a full `sk_test_...` secret key; a
  restricted `rk_test_...` key is refused, as are live and publishable keys. The
  older opt-in `bun run test:stripe` still accepts `rk_test_...` or `sk_test_...`
  (below).
- Never echo a key in a test, script or CI step; CI masking is not permission to
  print. Each developer uses their own Stripe sandbox. See `docs/deployment.md` →
  "Team access and secrets".
- CI workflow configuration and repository variables: [CI](ci.md).

## Stripe sandbox (opt-in)

Two suites touch a real test account. This section covers the older integration
file (`RUN_STRIPE_TESTS=1`, `rk_test_...` or `sk_test_...`); the dedicated #1636
suite is the CI-wired one and accepts only `sk_test_...` — see
[CI → Stripe sandbox suite](ci.md#stripe-sandbox-suite).

The real-Stripe integration suite needs the network, a **test-mode** secret and a
reachable local Supabase stack. It is skipped unless `RUN_STRIPE_TESTS=1`, and it
must **never** run on PRs from forks.

```bash
# One-off, after scripts/stripe-bootstrap.ts and with this checkout's DB up:
bun run test:stripe
```

Prerequisites (root `.env.local`; Vitest already forces the test posture, so the
sandbox suite needs no `APP_ENV`):

- `STRIPE_SECRET_KEY=rk_test_…` or `sk_test_…` (never a live key for this suite);
  its key needs Accounts (read), Products (read), Test Helpers (write), Payment
  Methods (write), Events (read), Billing Portal Configurations (read) on top of
  the runtime set.
- `STRIPE_PORTAL_CONFIGURATION_ID=bpc_…` and the catalog/prices created by
  `bun scripts/stripe-bootstrap.ts` (`STRIPE_PRODUCT_TAX_CODE` and
  `STRIPE_PRODUCT_TAX_CODE_CONFIRMED=1` are required for any bootstrap write run,
  test mode included; Managed Payments needs an eligible product tax code,
  confirmed in the Dashboard)
- `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` for a reachable local
  Supabase, plus the seeded `TEST_USERS` and at least two mapped student plans
- `RUN_STRIPE_TESTS=1` (the script sets it)

Run `bun run test:stripe` on its own, not as part of a full
`bun run test:integration` run: the lifecycle cases use the seeded student and
reset that user's billing rows.

What it covers:

- catalog/price/portal/checkout-session shape against the real sandbox;
- subscription lifecycle via **test clocks**: renewal → second `payments` row
  (replay stays idempotent), dunning with `4000 0000 0000 0341` → mirror
  `past_due` + unchanged plan, cancel-at-period-end → `deleted` → free plan,
  upgrade anchor reset, and downgrade applying at the period boundary.

Test-clock limits: at most **3 customers per clock** and **3 subscriptions per
customer**; advance at most two service periods at a time; clocks auto-delete
after 30 days. Each case creates one clock/customer/subscription and deletes the
clock again.

## Manual QA (agent-driven)

The manual test plan lives in [`qa/`](../qa/README.md) — 188 scenarios with
steps, expected results and prerequisite chains. Agents run them in a real
browser against the observability stack (Tempo + Loki + Prometheus) so failures
are reported with the underlying span/log evidence instead of a bare status code.

- Start here: [`qa/AGENT-PROMPT.md`](../qa/AGENT-PROMPT.md) (copy-paste prompt, one scenario per session).
- Corpus index: [`qa/index.md`](../qa/index.md); global rules and seed data: [`qa/context.md`](../qa/context.md).
- Debugging loop: [`docs/observability-debugging.md`](./observability-debugging.md).

## Test Configuration

- **Setup file:** `__tests__/setup.ts` — configures Supabase mock passthrough
- **Mocks/helpers:** `__tests__/helpers/supabase-mock.ts` — reusable Supabase mock utilities
- **Config:** `vitest.config.ts` — defines test environment, aliases, and sequential execution
