# Stripe inventory runbook

How StudiQ inventory reaches Stripe, and what to do each time it changes.
Staging is the rehearsal; production follows the same order with live mode.

## 1. The layers and their owners

| Layer                                                    | Owner                         | Holds                                                                              |
| -------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------- |
| `subscription_plans`, `plan_entitlements`, `plan_limits` | migrations                    | the matrix plans: what can be sold, its price, scope, sales channel and visibility |
| Stripe catalogue Products and monthly Prices             | `scripts/stripe-bootstrap.ts` | the provider catalogue                                                             |
| `stripe_prices`                                          | `scripts/stripe-bootstrap.ts` | the price id the app reads at checkout                                             |
| `org_seat_pools` + `billing_subscriptions.quantity`      | seat flow + webhook           | how many licences an organization owns and pays for                                |

The database catalogue is the source of truth. Stripe is a projection of it.

The bootstrap is the only writer of the **catalogue** Prices and of
`stripe_prices`. Checkout and seat-quantity changes also create and archive
one-time **delta** Prices under the plan's Product, so a Product can carry
archived sibling Prices. Do not hand-edit the catalogue objects.

Contract plans (B3) are the exception to migration ownership: they are created
at runtime through the admin panel and are not in the migration matrix.

## 2. “Stripe as code” already exists

`scripts/stripe-bootstrap.ts` plus
`packages/server/src/lib/payment/stripe-bootstrap*.ts` is the reconciler. It is
idempotent, reads the catalogue, and writes the provider catalogue and the
`stripe_prices` mirror. It is the Stripe-as-code layer; a Terraform provider or
dashboard edits would duplicate it and add state to protect.

What one run does:

- selects every **active** plan with `price_monthly > 0` (any scope, visibility
  or billing mode; free plans are skipped);
- **aborts the whole run, writing nothing**, on a non-PLN currency, a
  non-integer or negative amount, or an amount below 200 minor units; it does
  not skip an invalid plan;
- finds or creates one Product per plan, keyed by
  `metadata.studiq_plan_key`, and puts the Managed Payments tax code on the
  **Product**;
- finds or creates one monthly Price per plan with lookup key
  `studiq_<plan>_monthly`, PLN, tax-inclusive;
- when the amount differs, creates a **new** Price and transfers the lookup key
  to it (the old Price remains for existing subscribers);
- upserts `stripe_prices` on `(plan_key, billing_cycle, livemode)`;
- deactivates mappings for plans that are no longer active or paid;
- finds, refreshes or creates the Billing Portal configuration; it rewrites
  `default_return_url` from the site URL on every run, and prints its `bpc_` id.

It does **not** create the webhook endpoint. That is one manual object per
environment, and its `whsec_` belongs in that environment's secret store.

Current staging inventory (2026-12-04): 11 plans, 9 with a Price —
`plus`, `pro`, `max`, `team`, `hub`, `campus`, `ai_lite`, `ai_pro`, `ai_max`.
`free` and `launch` are zero-price. The three `ai_*` licences are
`scope = 'personal'` and sold on the `seat_pool` channel.

## 3. Change flows

### A. Add a plan or tier

1. **Migration** (`supabase/migrations/`): insert the plan row, its
   `plan_entitlements` and `plan_limits`, and the sort order.
   - Individual plan: `scope = 'personal'`, `sales_channels = {individual}`.
   - Organization plan: `scope = 'organization'`,
     `sales_channels = {individual}`.
   - Seat licence: `scope = 'personal'`,
     `sales_channels = {seat_pool}`, every entitlement `seatEligible`.
   - **A new entitlement key needs more than a plan row**: add it to
     `ENTITLEMENTS`, add the `entitlement_catalog` row, add an **enabled**
     `entitlement_flags` row (a missing row fails closed), add the
     `plan_entitlements` rows, then rebuild/restart — the TS constant is baked
     into the build ([extendability.md](extendability.md)).
   - **Update the tests that pin the public plan set and seat-tier counts.**
     A new public plan changes `__tests__/integration/plan-catalog.test.ts`
     (the matrix and the replay price), and a new `seat_pool` plan changes the
     `/manage/seats` counts in `__tests__/qa/MGR/MGR-SEAT-02.spec.ts` and
     `MGR-SEAT-03.spec.ts` (and their comments). QA shards run on migration-only
     PRs, so a missed count blocks the merge.
2. **Apply the migration.** Staging: the Supabase GitHub integration applies it
   when `main` merges. Production: its own migration path
   (`supabase db push --remote --yes` or the production migration job).
3. **Preview the provider catalogue.** `--check` needs **no Stripe key and makes
   no Stripe call**, but it reads the **target database**: set
   `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` and run it in that
   environment, not against a local stack. Before writing, confirm the migration
   inserted the plan row, its `plan_entitlements` and its `plan_limits`;
   `--check` sees the plan but not whether the entitlement/limit rows are
   complete.
4. **Write the provider catalogue.** Both test and live runs require
   `STRIPE_PRODUCT_TAX_CODE` (for example `txcd_10103001`) and
   `STRIPE_PRODUCT_TAX_CODE_CONFIRMED=1`; the code must be labelled
   “Eligible for Managed Payments” in the Dashboard.

   Staging (test key, `APP_ENV=staging`, staging site URL):

   ```bash
   APP_ENV=staging NEXT_PUBLIC_SITE_URL=https://studiq-staging.vercel.app \
   STRIPE_PRODUCT_TAX_CODE=txcd_10103001 STRIPE_PRODUCT_TAX_CODE_CONFIRMED=1 \
   bun scripts/stripe-bootstrap.ts
   ```

   The write run also uses the target `NEXT_PUBLIC_SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY` from that environment.

   Production (live restricted key, `APP_ENV=production`, `https://`
   non-localhost site URL): the same command with `--live`, in the production
   secret environment only. Never on a developer machine.
   `--check --live` is refused, and a test key with `APP_ENV` unset is refused
   because unset means production.

5. **Create or verify the webhook endpoint, then set the preflight inputs.**
   Staging already has a test-mode endpoint; verify its URL and event set and do
   not create a second one. Set the endpoint's API version to
   `STRIPE_API_VERSION` (`packages/server/src/lib/payment/stripe-client.ts`).
   The write run prints `STRIPE_PORTAL_CONFIGURATION_ID`; put it in the
   environment together with `STRIPE_WEBHOOK_SECRET` (the endpoint's signing
   secret from the Dashboard, not from the bootstrap) and
   `NEXT_PUBLIC_SITE_URL` (or `APP_URL`). Set `PAYMENT_DRIVER=stripe` in the same
   environment; with `mock`, `stripe:preflight` refuses unless `--allow-mock` is
   passed. The hosted Checkout return URL comes from the deployment's site URL,
   not the bootstrap, so confirm that value. Then run `bun run stripe:preflight`; it compares the catalogue
   with `stripe_prices`, checks the portal configuration, and refuses test rows
   under a live key. The script prints a line beginning `Add to .env`; store that
   value in the root `.env.local` or the environment's secret store, never a root
   `.env` file.
6. **Verify**: one `stripe_prices` row (mode, amount, active), the Dashboard
   Product and Price, and a staging checkout with `4242 4242 4242 4242`.
7. **Enable checkout.** If checkout is already live, set
   `CHECKOUT_KILL_SWITCH=1` for the window. It stops **new checkout sessions
   only** — webhooks, the portal, change and cancel keep working — and it is read
   per request, so restart/redeploy to apply it. Remove it after step 5 passes.

Order matters: **migration → bootstrap → preflight → checkout**. The app can
deploy before the sync; checkout fails closed until the mapping exists.

### B. Change the price of an existing plan

1. Migration updates `price_monthly` (the catalog is migration-owned).
2. Bootstrap rotates the Price, transfers the lookup key and updates
   `stripe_prices`.
3. Preflight catches a catalog/price mismatch.
4. **Existing subscriptions keep the Price they bought.** The bootstrap does not
   update subscriptions. They move only through the customer `change-plan` flow
   or a deliberate operator script. A quantity increase on the same subscription
   also keeps the old unit Price; a tier move away and back re-prices at the
   current mapping. Decide the grandfathering policy before the change.
5. Rehearse a new checkout and a `change-plan` preview in staging.

### C. Change entitlements or limits only

Migration only. No Stripe call, no bootstrap, no preflight. Do not change a price
in the same change unless you also run the bootstrap.

### D. Add licences (seats) to an organization

“More seats” is a **quantity** change, not a catalogue change.

- A manager raises the quantity on `/manage/seats`. An increase normally opens
  hosted Checkout for the prorated delta; the completion path (webhook or return
  reconcile) sets the provider quantity and the fenced `org_seat_pools.total`
  with `proration_behavior: 'none'`.
- If the customer credit balance fully covers the delta, the provider applies the
  quantity immediately with `proration_behavior: 'always_invoice'` and **no**
  hosted Checkout opens.
- A reduction is scheduled for the period end; `total` keeps the higher count
  until the provider reports it.
- Adding a **new seat tier** is flow A with a `seat_pool` licence plan.
- Direct writes to `org_seat_pools` are refused while the Stripe driver is
  active (`addPool` answers `SERVICE_UNAVAILABLE`). There is no free grant path
  through the app in Stripe mode; a comp is a separate, explicit decision.
- After a price change, an increase on an existing pool keeps its old unit
  Price; a new pool or a tier move uses the new Price.

### E. Deactivate or retire a plan

1. Migration sets `is_active = false`.
2. Bootstrap skips it and marks its `stripe_prices` rows inactive.
3. Preflight; new checkout refuses it.

**Warning: retire a plan only when no active subscriber uses it**, or keep
`is_active` true until the last one leaves. The webhook resolver refuses an
inactive plan for every event except `customer.subscription.deleted`: an
`invoice.paid` for a retired plan returns before the payment row is written, and
`customer.subscription.updated` (cancel-at-period-end, status) is ignored. The
customer keeps being billed, but the history and updates are lost.

Do not delete Products or Prices that active subscribers still reference; archive
them in Stripe.

### F. Contract and unlisted plans

An unlisted contract plan uses `visibility = 'unlisted'` and
`billing_mode = 'invoice' | 'none'`. It is created at runtime through the admin
panel, not in the migration matrix, and assigned with `assign_plan_to_org`; there
is no public checkout. A contract that includes seats also needs a bespoke
**personal**, **unlisted**, `seat_pool` licence plan
([extendability.md](extendability.md#seats-in-a-contract-plan)).

Caveat: the bootstrap selects any active plan with `price_monthly > 0`,
regardless of `billing_mode` or `visibility`. Keep invoice/none plans at zero so
they do not get an unused Stripe Price.

## 4. Can it be automated?

Yes, and the pieces are idempotent. The missing part is orchestration, not code.

- **Catalogue**: automatic on `main` in staging (Supabase GitHub integration).
  Production keeps its own migration step.
- **Stripe sync**: safe to run on every deploy. With no change, every Price is
  reused and no catalogue object is created; delta Prices are a checkout-time
  concern, not this run.
  - Staging can run it in a workflow after the migration job with a test key and
    the staging service key in a GitHub `staging` environment.
  - Production should stay an **approval-gated** job with the live key in a
    protected `production` environment, or a documented operator step. Never put
    the live key in ordinary CI or on a developer machine.
- **Do not** make the app create catalogue Prices lazily at checkout. Checkout
  reads `stripe_prices` and fails closed; the sync is a deploy prerequisite.

The one object that is not declarative yet is the webhook endpoint. Create or
verify it per environment in the Dashboard or with
`POST /v1/webhook_endpoints`; staging already has one, so do not create a second.
Set its API version to `STRIPE_API_VERSION`, then store the `whsec_` in that
environment's secret store.

## 5. Verification and failure modes

Before enabling:

- `bun scripts/stripe-bootstrap.ts --check` (target DB, no Stripe key) lists the
  planned catalogue and no unintended plan.
- The write run printed a `bpc_` id, and the environment has the Stripe key,
  webhook secret, portal id and site URL.
- `bun run stripe:preflight` exits 0.
- One staging checkout with `4242 4242 4242 4242` succeeds.
- One `change-plan` preview and one seat-quantity preview answer without error.

Symptoms and action:

| Symptom                                                                 | Meaning                                                                                                                   | Action                                                       |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `billing.price_mismatch` with `reason: 'missing'` or a different amount | no active `stripe_prices` row, or the catalogue amount differs                                                            | run the bootstrap, then preflight                            |
| `billing.price_unmapped`                                                | webhook-only: an inbound Stripe Price is not mapped, the plan is inactive, or the code is recovering from a rotated Price | inspect `reason`/`fallback`; do not bootstrap a retired plan |
| checkout `SERVICE_UNAVAILABLE`                                          | kill switch, Managed Payments, or missing mapping                                                                         | inspect the `billing.*` reason                               |
| `billing.webhook_signature_invalid`                                     | wrong `whsec_` for this endpoint                                                                                          | copy the endpoint secret again                               |
| `billing.webhook_livemode_mismatch`                                     | test event on the live endpoint (or reverse)                                                                              | pair the key and endpoint by mode                            |

## 6. Rollback and grandfathering

- Stripe Prices are immutable. To go back to a previous amount, **revert
  `price_monthly` in a migration**, then run the bootstrap: it creates a
  Price at the restored amount and transfers the lookup key. Do not hand-create a
  Price; the bootstrap compares the Price that holds the lookup key with the
  catalogue amount, so a hand-made one is orphaned and another is created.
- Existing subscriptions keep their current Price either way.
- Do not delete a Product or Price with active subscribers. Archive it. Archiving
  the Product of a still-selected plan makes the next bootstrap create a second
  Product for that plan key.
- If the catalogue and the provider disagree, checkout stays closed until the
  bootstrap and preflight pass. Keeping `CHECKOUT_KILL_SWITCH=1` during the
  window is safer than a stream of 503s.
- Database migrations are forward-only; restore from a backup only if a schema
  change must be undone.

### Never retire a plan with active subscribers

`is_active = false` is not a soft hide for the billing path. The webhook resolver
refuses the plan for every event except `customer.subscription.deleted`, so
renewals stop writing `payments` and subscription updates are ignored. Keep the
plan active until its last subscriber has moved or cancelled.

## 7. Per-change checklist

- [ ] The plan row, entitlements, limits, scope, channel and visibility are in a
      migration (or, for a contract plan, created at runtime and assigned).
- [ ] A new entitlement key has `ENTITLEMENTS`, `entitlement_catalog`, an
      enabled `entitlement_flags` row, `plan_entitlements`, and a rebuild.
- [ ] The migration is applied (staging automatically; production through its
      path).
- [ ] `--check` ran against the target DB and lists the intended plans only.
- [ ] The write run used `STRIPE_PRODUCT_TAX_CODE` and
      `STRIPE_PRODUCT_TAX_CODE_CONFIRMED=1`, and printed the `bpc_` id.
- [ ] The environment has the Stripe key, `STRIPE_WEBHOOK_SECRET`,
      `STRIPE_PORTAL_CONFIGURATION_ID` and the site URL.
- [ ] The webhook endpoint exists for this environment and mode.
- [ ] `stripe_prices` has the expected active rows for this mode.
- [ ] `stripe:preflight` exits 0.
- [ ] A staging checkout (and a change/seat preview) succeeded.
- [ ] Checkout was disabled during the window, and re-enabled after the checks.

## 8. Known gaps

- The webhook endpoint is manual per environment (Dashboard or API).
- The bootstrap selects every active paid plan, including unlisted/invoice
  plans; keep those at zero price.
- Retiring a plan with active subscribers drops their invoice history and
  updates (see §3E and §6).
- `invoice.paid` can hit a snapshot race with
  `customer.subscription.created` and lose the payment-history row; see #1729.
  It does not affect inventory or entitlements.
