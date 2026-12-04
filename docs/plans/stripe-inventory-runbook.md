# Stripe inventory runbook

How StudiQ inventory reaches Stripe, and what to do each time it changes.
Staging is the rehearsal; production follows the same order with live mode.

## 1. The layers and their owners

| Layer                                                    | Owner                         | Holds                                                            |
| -------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------- |
| `subscription_plans`, `plan_entitlements`, `plan_limits` | migrations                    | what can be sold, its price, scope, sales channel and visibility |
| Stripe Products and Prices                               | `scripts/stripe-bootstrap.ts` | the provider catalog                                             |
| `stripe_prices`                                          | `scripts/stripe-bootstrap.ts` | the price id the app reads at checkout                           |
| `org_seat_pools` + `billing_subscriptions.quantity`      | seat flow + webhook           | how many licences an organization owns and pays for              |

The database catalogue is the source of truth. Stripe is a projection of it.
**Do not hand-edit Products, Prices or `stripe_prices`.** The bootstrap is the
only writer.

## 2. “Stripe as code” already exists

`scripts/stripe-bootstrap.ts` plus
`packages/server/src/lib/payment/stripe-bootstrap*.ts` is the reconciler. It is
idempotent, reads the catalogue, and writes the provider catalog and the
`stripe_prices` mirror. It is the Stripe-as-code layer; a Terraform provider or
dashboard edits would duplicate it and add state to protect.

What one run does:

- selects every **active** plan with `price_monthly > 0` (any scope, visibility
  or billing mode; free plans are skipped);
- finds or creates one Product per plan, keyed by
  `metadata.studiq_plan_key`;
- finds or creates one monthly Price per plan with lookup key
  `studiq_<plan>_monthly`, PLN, tax-inclusive, with the Managed Payments tax
  code;
- when the amount differs, creates a **new** Price and transfers the lookup key
  to it (the old Price remains for existing subscribers);
- upserts `stripe_prices` on `(plan_key, billing_cycle, livemode)`;
- deactivates mappings for plans that are no longer active or paid;
- finds or creates the Billing Portal configuration and prints its `bpc_` id.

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
   - A new entitlement key is code plus migration; a plan row alone is not
     enough ([extendability.md](extendability.md)).
2. **Apply the migration.** Staging: the Supabase GitHub integration applies it
   when `main` merges. Production: its own migration path
   (`supabase db push --remote --yes` or the production migration job).
3. **Preview the provider catalog** (no Stripe key, no network):
   `--check`.
4. **Write the provider catalog.**
   - Staging (test key, `APP_ENV=staging`, staging site URL):
     `bun scripts/stripe-bootstrap.ts`.
   - Production (live restricted key, `APP_ENV=production`,
     `https://` site URL): `bun scripts/stripe-bootstrap.ts --live`, in the
     production secret environment only. Never on a developer machine.
5. **Preflight**: `bun run stripe:preflight`. It compares the catalogue with
   `stripe_prices`, checks the portal configuration, and refuses test rows under
   a live key.
6. **Verify**: one `stripe_prices` row (mode, amount, active), the Dashboard
   Product and Price, and a staging checkout with `4242 4242 4242 4242`.
7. **Enable checkout.** If checkout is already live, set
   `CHECKOUT_KILL_SWITCH=1` for the window and remove it after step 5 passes.

Order matters: **migration → bootstrap → preflight → checkout**. The app can
deploy before the sync; checkout fails closed until the mapping exists.

### B. Change the price of an existing plan

1. Migration updates `price_monthly` (the catalog is migration-owned).
2. Bootstrap rotates the Price, transfers the lookup key and updates
   `stripe_prices`.
3. Preflight catches a catalog/price mismatch.
4. **Existing subscriptions keep the Price they bought.** The bootstrap does not
   migrate them. They move only through the customer `change-plan` flow or a
   deliberate operator script. Decide the grandfathering policy before the
   change.
5. Rehearse a new checkout and a `change-plan` preview in staging.

### C. Change entitlements or limits only

Migration only. No Stripe call, no bootstrap, no preflight. Do not change a price
in the same change unless you also run the bootstrap.

### D. Add licences (seats) to an organization

“More seats” is a **quantity** change, not a catalogue change.

- A manager raises the quantity on `/manage/seats`. The app opens hosted
  Checkout for the prorated delta; the completion path (webhook or return
  reconcile) sets the provider quantity and the fenced `org_seat_pools.total`.
- An increase charges the difference; a reduction is scheduled for the period
  end, and `total` keeps the higher count until the provider reports it.
- Adding a **new seat tier** is flow A with a `seat_pool` licence plan.
- Direct writes to `org_seat_pools` are refused while the Stripe driver is
  active (`addPool` answers `SERVICE_UNAVAILABLE`). There is no free grant path
  through the app in Stripe mode; a comp is a separate, explicit decision.

### E. Deactivate or retire a plan

1. Migration sets `is_active = false`.
2. Bootstrap skips it and marks its `stripe_prices` rows inactive.
3. Preflight; new checkout refuses it. Existing subscriptions continue until
   they cancel or change.
4. Do not delete Products or Prices that active subscribers still reference;
   archive them in Stripe.

### F. Contract and unlisted plans

An unlisted contract plan uses `visibility = 'unlisted'` and
`billing_mode = 'invoice' | 'none'`. Assign it with `assign_plan_to_org`; there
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
  reused and no object is created.
  - Staging can run it in a workflow after the migration job with a test key and
    the staging service key in a GitHub `staging` environment.
  - Production should stay an **approval-gated** job with the live key in a
    protected `production` environment, or a documented operator step. Never put
    the live key in ordinary CI or on a developer machine.
- **Do not** make the app create Prices lazily at checkout. Checkout reads
  `stripe_prices` and fails closed; the sync is a deploy prerequisite.

The one object that is not declarative yet is the webhook endpoint. Create it per
environment in the Dashboard or with `POST /v1/webhook_endpoints`, then store the
`whsec_` in that environment's secret store.

## 5. Verification and failure modes

Before enabling:

- `bun scripts/stripe-bootstrap.ts --check` shows the planned catalog.
- `bun run stripe:preflight` must exit 0.
- One staging checkout with `4242 4242 4242 4242` succeeds.
- One `change-plan` preview and one seat-quantity preview answer without error.

Symptoms and action:

| Symptom                             | Meaning                                           | Action                            |
| ----------------------------------- | ------------------------------------------------- | --------------------------------- |
| `billing.price_unmapped`            | plan has no active `stripe_prices` row            | run bootstrap, then preflight     |
| `billing.price_mismatch`            | catalog amount differs from the mapped Price      | run bootstrap, then preflight     |
| checkout `SERVICE_UNAVAILABLE`      | kill switch, Managed Payments, or missing mapping | inspect the `billing.*` reason    |
| `billing.webhook_signature_invalid` | wrong `whsec_` for this endpoint                  | copy the endpoint secret again    |
| `billing.webhook_livemode_mismatch` | test event on the live endpoint (or reverse)      | pair the key and endpoint by mode |

## 6. Rollback and grandfathering

- Stripe Prices are immutable. To go back, create a new Price with the previous
  amount, re-run the bootstrap, and preflight. Existing subscriptions keep their
  current Price either way.
- Do not delete a Product or Price with active subscribers. Archive it.
- If the catalogue and the provider disagree, checkout stays closed until the
  bootstrap and preflight pass. Keeping `CHECKOUT_KILL_SWITCH=1` during the
  window is safer than a stream of 503s.
- Database migrations are forward-only; restore from a backup only if a schema
  change must be undone.

## 7. Per-change checklist

- [ ] The plan row, entitlements, limits, scope, channel and visibility are in a
      migration.
- [ ] A new entitlement key also has its code and `entitlement_catalog` row.
- [ ] The migration is applied (staging automatically; production through its
      path).
- [ ] `--check` lists the intended plans and no unintended one.
- [ ] The write run completed and printed the `bpc_` id.
- [ ] `stripe_prices` has the expected active rows for this mode.
- [ ] `stripe:preflight` exits 0.
- [ ] A staging checkout (and a change/seat preview) succeeded.
- [ ] The webhook endpoint and `whsec_` are correct for this environment.
- [ ] Checkout was disabled during the window, and re-enabled after the checks.

## 8. Known gaps

- The webhook endpoint is manual per environment (Dashboard or API).
- The bootstrap selects every active paid plan, including unlisted/invoice
  plans; keep those at zero price.
- `invoice.paid` can hit a snapshot race with
  `customer.subscription.created` and lose the payment-history row; see #1729.
  It does not affect inventory or entitlements.
