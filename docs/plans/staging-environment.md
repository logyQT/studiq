# Staging environment

**Status:** live (thin slice, 2026-12-04)  
**Target:** a persistent staging environment for release candidates, agent regression runs, final QA and manual testing.

> See also: [`env-tool.md`](env-tool.md) for the local environment; [`deployment.md`](../deployment.md) for production.

## 0. Current implementation (2026-12-04)

- Web: `https://studiq-staging.vercel.app` (Vercel project `studiq-staging`, root `apps/web`).
- Database: Supabase project `studiq-staging` (`eilebtevroqxpszxyuog`, West EU / Ireland).
- Deploy on push: Vercel builds `main` when the push changes more than docs.
  The build command is `bunx next build`; the default `bun run build` exits 6 on
  Vercel because it hits the local build-admission guard.
- Build skip: the project's Ignored Build Step runs
  `bash scripts/vercel-ignored-build-step.sh`. It cancels every preview and
  skips a production build whose diff since the last successful deployment is
  only `docs/`, `.agents/`, `qa/cases/` or `*.md`. A same-commit redeploy always
  builds, so env-var and build-setting changes apply. To force a skipped commit,
  redeploy it from the dashboard and uncheck “Use project's Ignore Build Step”.
  `vercel --prod --force` skips the build cache, not this step.
- Migrations: the Supabase GitHub integration applies `supabase/migrations`
  when `main` moves. It is the only migration writer; do not add a second
  `db push` job.
- Posture: `APP_ENV=staging` and `PAYMENT_DRIVER=stripe` in Stripe test mode.
  Test-mode checkout, subscription and webhook events are live.
- Telemetry: `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS` point
  at Grafana Cloud (EU). `APP_ENV=staging` sets
  `deployment.environment.name=staging`, and the Vercel project sets
  `OTEL_SERVICE_NAME=studiq-staging`. Traces and logs flush per request. The app
  registers no meter provider on Vercel, so `studiq_*` metrics stay local. See
  [ADR-0018](../decisions/0018-canonical-telemetry.md).
- Registration: Supabase signups are disabled and `APP_ENV=staging` refuses
  public signup at the controller. Invite links still work.
  `DISABLE_REGISTRATION` closes signup in any posture.
- Admin: still not deployed; ADR-0009 blocks it.
- Discovery: `robots.txt` disallows every crawler and every response carries
  `X-Robots-Tag: noindex` in staging; a notice banner marks the UI. Dismiss
  hides it for an hour, and Never show again keeps it hidden. A help popover
  states that the app is not for sale, not for real use, and can change or reset
  data.
- Nightly: not added. Push-to-main already deploys; a nightly run is a backstop
  only.
- Build runtime: Vercel uses Bun 1.3.14. The repo pins a Bun 1.4.5 canary for
  local tooling; Vercel does not offer the canary and the build does not need it.

## 1. Goals

- One stable URL for the web app: `https://staging.<domain>`.
- A separate admin deployment: `https://admin.staging.<domain>`, not public.
  **Future work — not deployed; blocked by [ADR-0009](../decisions/0009-admin-is-internal-not-deployed.md).**
- One dedicated Supabase staging project, never production.
- Stripe **test mode** only, with a staging webhook endpoint.
- Registration disabled; staging is invite/seed only.
- Manual deploys gated by a GitHub Environment reviewer.
- Nightly deploys of `main` when it has moved, tagged for traceability.
- Agents can test merged `main` against staging without provisioning an env.
- No production data, no live Stripe keys, no production service-role key.

## 2. Non-goals

- Per-PR preview environments with their own Supabase/Stripe.
- Nightly production releases.
- Migrating production data into staging.
- Making staging the production environment.
- Real payments, live Stripe keys, real customer data.
- A full VPN in front of Vercel itself (see Admin protection).

## 3. Topology

```text
staging.<domain>              Vercel project: apps/web
                              public, registration disabled
admin.staging.<domain>        Vercel project: apps/admin
                              NOT DEPLOYED YET (ADR-0009 blockers)
                              future: protected by SSO / Access / self-hosted proxy
staging Supabase project      separate cloud project
                              migrations + seed via CI
Stripe test mode              test keys, test prices, staging webhook
GitHub Actions                staging environment
                              manual approval + nightly schedule
```

## 4. Decisions to lock before build

| #   | Decision               | Proposed default                                                                                                                                                                                              |
| --- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Staging web visibility | Public, registration disabled, `noindex`, test data only                                                                                                                                                      |
| S2  | Admin protection       | **Not deployed yet.** When deployment is unblocked: Vercel Authentication (All Deployments) or Cloudflare Access plus generated-URL protection; true VPN only if admin is self-hosted. See ADR-0009 blockers. |
| S3  | Supabase project       | New cloud project, separate from production                                                                                                                                                                   |
| S4  | Stripe mode            | Test mode only; `PAYMENT_DRIVER=stripe` on staging after the real driver + signature-verified webhook land                                                                                                    |
| S5  | Registration           | Supabase signups off + `APP_ENV=staging` refuses public signup; `DISABLE_REGISTRATION` closes it in any posture                                                                                               |
| S6  | Deploy gate            | GitHub `staging` environment with required reviewer                                                                                                                                                           |
| S7  | Nightly                | Deploy `main` at 02:00 UTC if it moved; tag `staging-YYYYMMDD-HHMMSS-<short-sha>` so manual and nightly deploys on the same UTC date stay distinct                                                            |
| S8  | Data reset             | Explicit operator action only; no automatic nightly reset                                                                                                                                                     |
| S9  | Agent access           | **Authoritative.** Web app + seeded test accounts; never admin (`apps/admin` is out of scope for QA)                                                                                                          |
| S10 | Production promotion   | Manual, separate workflow; staging never deploys to prod                                                                                                                                                      |

## 5. Vercel

### Projects

The current rollout has **one** Vercel project: the web app. The admin project
is future work — do not create it while the ADR-0009 blockers are unresolved.

| Project | Root directory | Domain             |
| ------- | -------------- | ------------------ |
| web     | `apps/web`     | `staging.<domain>` |

Build settings (web):

```text
Install command: bun install --frozen-lockfile
Build command:   bunx next build
Output:          .next
Node:            22
```

> Vercel has no local stack contract and no build grant, so it cannot run
> `bun run build` (the ADR-0014 `prebuild` guard) or `env build --no-slot`. The
> build command is the documented bypass, `bunx next build`; admission is a
> local-only mechanism.

The admin project (`apps/admin`, `admin.staging.<domain>`) is documented under
[Admin protection](#admin-protection) as a future deployment; it is not part of
this rollout.

### Environment variables

Web project:

```dotenv
NEXT_PUBLIC_SITE_URL=https://staging.<domain>
NEXT_PUBLIC_SUPABASE_URL=https://<staging-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...          # server-only
PAYMENT_DRIVER=stripe
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PORTAL_CONFIGURATION_ID=bpc_...
# DISABLE_REGISTRATION=1       # optional; APP_ENV=staging already closes it
# MAIL_*, LLM_*, OTEL_* as needed for staging
```

Future admin project (do not create yet):

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://<staging-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...
```

> **WARNING — `apps/admin` is not deployed and has no app-level authentication.**
> Its API routes use the service-role client and skip `withAuth`. Do not create
> the admin Vercel project or deploy it, not even temporarily or as a preview,
> until the ordered blockers in
> [`docs/decisions/0009-admin-is-internal-not-deployed.md`](../decisions/0009-admin-is-internal-not-deployed.md)
> clear. When it is eventually deployed, the **S2** edge gate is mandatory but not
> sufficient; the app-level gate must land first.

Use Vercel environment scopes, not committed files. Never put the service-role key or Stripe secret in `NEXT_PUBLIC_*`.

### Deploy mode

The current thin slice uses the Git integration: a push to `main` deploys, with
the Ignored Build Step above. The reviewer-gated path below is future work; it
would **disable Git auto-deploys for the staging project** and deploy through
GitHub Actions with the Vercel CLI. Otherwise a push bypasses the approval gate.

The admin deployment is **not part of this rollout**. Do not add an admin
project, build or deploy step while the ADR-0009 blockers are unresolved.

Run the web sequence from `apps/web`, so `vercel pull` writes
`.vercel/project.json` for the matching project ID and `build`/`deploy` reuse
that same project context:

```bash
# Web project
(
  cd apps/web
  VERCEL_ORG_ID="$VERCEL_ORG_ID" \
  VERCEL_PROJECT_ID="$VERCEL_PROJECT_ID_WEB" \
    vercel pull --yes --environment=production --token="$VERCEL_TOKEN"
  vercel build --prod --token="$VERCEL_TOKEN"
  vercel deploy --prebuilt --prod --token="$VERCEL_TOKEN"
)
```

Keep the deployment URL/ID as a workflow output for rollback.

### Admin protection

Protection must cover **every URL that serves the admin app**, not just the
custom domain: the production domain, generated Vercel deployment URLs
(`<project>-<hash>.vercel.app`), and any aliases. It must cover admin UI pages
as well as `/api/*`.

**S2 is the edge-protection decision for the day admin is deployable**, but
`apps/admin` is **not deployed** and its deployment is blocked by the ordered
items in
[`docs/decisions/0009-admin-is-internal-not-deployed.md`](../decisions/0009-admin-is-internal-not-deployed.md).
There is no app-level auth, no PEM gate, and no token or login inside the app —
access control at the edge is necessary but not sufficient, because the app-level
gate and audit must land first.

Options, in order:

1. **Vercel Authentication / Deployment Protection with "All Deployments"** — team SSO covering preview and production deployments, including generated URLs. Do not rely on Standard Protection alone: it leaves production deployments public.
2. **Cloudflare Access** in front of the admin custom domain **plus** Vercel protection for the generated `*.vercel.app` URLs — identity-aware proxy, Google/GitHub/OTP, closer to a VPN experience. Custom-hostname-only Access is insufficient because generated Vercel URLs bypass it.
3. **True VPN** — host `apps/admin` on a VM/container behind Tailscale/WireGuard, optionally with Cloudflare Tunnel. Vercel-only admin cannot be network-level private.

Whichever option is chosen, verify that both a UI page and an `/api/*` route
return the protection challenge when signed out. There is no second line of
defence inside the app until the ADR-0009 blockers clear.

## 6. Supabase staging

- Create a new Supabase cloud project; do not reuse production.
- Region close to Vercel.
- Configure:
  - Site URL: `https://staging.<domain>`
  - Redirect URLs: staging web URL (add the admin URL only when its deployment is unblocked)
  - **Disable signups**
  - Email confirmation policy for staging: SMTP sandbox or disabled confirmations; do not send real mail to fake addresses
- Apply migrations through CI:

```bash
supabase link --project-ref "$STAGING_SUPABASE_REF"
supabase db push --remote --yes
```

- Back up/snapshot before schema changes.
- Seed:
  - one ops/admin account
  - known test users/orgs
  - plan/feature baseline
- Use the transaction pooler for serverless DB connections if needed.
- Keep the service-role key server-only.

## 7. Registration disabled

`APP_ENV=staging` closes public self-registration at the controller: the API
returns `403` and the register page shows a closed banner instead of the form.
`DISABLE_REGISTRATION=1` does the same in any posture, including production, so
a launch pause needs only an environment change. Supabase signups stay disabled
as the second layer. Invite links keep working because they carry a token.

Verify:

- `/register` shows the closed banner and no form.
- `POST /api/v1/auth/register` without an invite token returns `403`.
- An invited user can still register through `/join?token=…`.
- Seeded test users can log in.
- No public path creates a user.

## 8. Stripe test mode

> Inventory changes (a new plan, a price change, a seat tier or a seat purchase)
> follow the bootstrap order and checklist in
> [`stripe-inventory-runbook.md`](stripe-inventory-runbook.md).

- **Prerequisite: satisfied.** The real Stripe driver, signature-verified
  webhook, preflight and checkout kill switch are on `main` and documented in
  [`deployment.md`](../deployment.md). The thin slice still runs the mock driver.
- Before staging exercises Stripe, create the test-mode prices, portal
  configuration and Dashboard webhook endpoint for staging, then set the test
  keys and `STRIPE_WEBHOOK_SECRET`.
- Test-mode secret key only; never `sk_live_`.
- Staging webhook endpoint:
  `https://staging.<domain>/api/v1/stripe/webhook`
- Vercel Deployment Protection also covers production deployments, so a webhook
  cannot reach the endpoint until protection is handled. Configure the Stripe
  endpoint URL with Vercel's documented automation bypass:
  `https://staging.<domain>/api/v1/stripe/webhook?x-vercel-protection-bypass=<VERCEL_AUTOMATION_BYPASS_SECRET>`
  (keep the secret out of logs), or expose the webhook from an endpoint
  arrangement that is genuinely public. Signature verification with
  `STRIPE_WEBHOOK_SECRET` remains mandatory either way.
- Set `STRIPE_WEBHOOK_SECRET` from the staging endpoint or `stripe listen` (they differ).
- Run the idempotent bootstrap against the staging test account:
  - Products/Prices `studiq_<plan>_monthly`
  - portal configuration
  - `stripe_prices` rows in staging DB
- Success/cancel URLs point at staging.
- Use Stripe test cards; no real money.
- `PAYMENT_DRIVER=mock` stays the default in CI/QA; once the prerequisites above land, staging is the only place that exercises `stripe`.

## 9. Access for agents

- Staging web: public with registration disabled, or protected with a deployment-protection bypass token.
- If protected, pass the bypass via Playwright `extraHTTPHeaders` / `httpCredentials`; never publish the token.
- Agents use seeded test accounts and per-test tenants.
- Agents never use admin.
- A notice banner and `X-Robots-Tag: noindex` are implemented;
  `robots.txt` disallows every crawler when `APP_ENV=staging`. The banner
  pushes the page down. Dismiss brings it back after an hour, and Never show
  again keeps it hidden. Its help popover states the staging limits.

## 10. CI/CD

### GitHub Environment

Create `staging` (manual deploys) with:

- required reviewers
- environment-scoped secrets
- deployment branch policy: `main`

Create `staging-nightly` (scheduled deploys) with:

- no required reviewers, because the run is unattended
- the same environment-scoped secrets
- deployment branch policy: `main`
- referenced only by the schedule workflow, not by `workflow_dispatch`

### Pipeline

```text
checks / lint / typecheck
  → unit
  → integration
  → migrations (Supabase GitHub integration, on main)
  → build web
  → deploy web
  → smoke tests
  → notify Discord
  → tag staging-YYYYMMDD-HHMMSS-<short-sha>
```

The admin build/deploy is deliberately absent: it stays blocked by ADR-0009
until the role-authority, auth/grant/audit and edge-gate work lands.

Use `concurrency` so only one staging deploy runs at a time.

### Manual deploy

`workflow_dispatch` with a `ref` input (default `main`), gated by the `staging` environment.

Do not trust the workflow run's `GITHUB_REF` as the deployment source. Resolve
the input to an exact SHA independently, reject it unless it is `main` or an
ancestor of `origin/main`, and check out that SHA for the deploy. The
`staging` environment reviewer gate stays in place.

### Nightly release

- Schedule `02:00 UTC`.
- Skip if `main` equals the last deployed SHA.
- Nightly runs are unattended: use the separate `staging-nightly` environment
  (same secrets and `main` branch policy, no required reviewers) rather than
  the reviewer-gated `staging` environment. This is a distinct controlled
  path, not an approval bypass for manual deploys.
- Run the same checks/build/deploy/smoke pipeline.
- Migrations stay approval-gated: a nightly run with pending migrations stops
  at the migration gate instead of applying them unattended.
- Tag the deployed commit; publish URL + commit + tag to Discord.

### Migrations

- The Supabase GitHub integration applies `supabase/migrations` when `main`
  moves. It is the only migration writer; a second `db push` job would race it.
- A migration failure stops the schema change, but it does not roll back the
  app deploy; inspect the integration run before the next push.
- Never run a destructive reset as part of a normal deploy.
- An approval gate returns only if staging needs protected migrations. Today it
  applies automatically for a fast feedback loop.

### Rollback

- Roll back production to the previous known-good Vercel deployment with
  `vercel rollback <deployment-id-or-url>` (or Dashboard → Instant Rollback),
  which re-aliases production without rebuilding.
- After the incident is resolved, restore normal promotion: rollback only
  re-aliases production, so confirm the next verified `main` deployment promotes
  to production as usual (or use Promote in the dashboard) before closing the
  incident.
- Database migrations are forward-only; restore from backup if a migration must be reverted.
- Do not delete the Supabase project.

## 11. Smoke tests

After deploy:

- `GET /login` returns 200.
- seeded test user can log in.
- one authenticated API call.
- one Stripe test checkout or webhook replay.
- report result to Discord with deployment URL and commit.

## 12. First three days

### Day 1

1. Create the Vercel web project and domain. (Admin is future work, blocked by ADR-0009; do not create it.)
2. Create Supabase staging project; apply migrations; seed users.
3. Disable Supabase signups + app registration.
4. Add Stripe test keys, webhook, bootstrap prices/portal.
5. Manual deploy web; verify login, invite and test checkout.
6. (Future — blocked by ADR-0009) Protect admin with Vercel Authentication or Cloudflare Access.

### Day 2

1. Add `staging` GitHub environment with required reviewer.
2. Add manual deploy workflow + smoke tests.
3. Add Discord notifications.
4. Document env vars, test accounts, seed/reset commands.

### Day 3

1. Add nightly schedule/tag.
2. Give agents the staging URL, test accounts and rules.
3. Run one regression/QA pass against staging.
4. Decide whether the web app stays public or gets a bypass token.

## 13. Risks and gotchas

- **Vercel is not a VPN.** Use SSO/Access or self-host the admin.
- **Admin is not deployed.** It has no app-level auth and its deployment is blocked by ADR-0009. If that changes, the S2 edge gate is mandatory but not sufficient.
- **Stripe webhook secret is endpoint-specific.**
- **Staging emails** can leak real mail; use sandbox SMTP or disable confirmations.
- **Shared staging data drifts.** Use test tenants and an explicit reset, not one shared account.
- **Never point staging at production Supabase or live Stripe keys.**
- **Staging is for `main`/nightly.** Branch testing needs previews + preview DB/Stripe, later.
- **Rate-limit public login**; add WAF/Cloudflare if staging is public.
- **Migrations are forward-only.** Back up before push.

## 14. Open questions

- Vercel plan: is Deployment Protection / Vercel Authentication available?
- Admin protection: Vercel SSO vs Cloudflare Access vs self-hosted VPN?
- Staging web: public or protected with bypass token?
- Staging email: SMTP sandbox or confirmations off?
- Data reset cadence: manual only, or scheduled with a snapshot?
- Stripe account: are `charges_enabled` / `details_submitted` true in test mode?
- Domain and DNS ownership.
- Who approves staging deploys and who receives nightly notifications?
- Nightly time and retention/tag policy.

## 15. Environment variable reference

```dotenv
# Web
NEXT_PUBLIC_SITE_URL=https://staging.<domain>
NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
PAYMENT_DRIVER=stripe
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PORTAL_CONFIGURATION_ID=bpc_...
# DISABLE_REGISTRATION=1       # optional; APP_ENV=staging already closes it

# Admin — NOT DEPLOYED; no app-level auth; edge gate only when unblocked (S2/ADR-0009)
NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...

# CI/CD
VERCEL_TOKEN=...
VERCEL_ORG_ID=...
VERCEL_PROJECT_ID_WEB=...
VERCEL_PROJECT_ID_ADMIN=...           # future only; admin deploy blocked by ADR-0009
VERCEL_AUTOMATION_BYPASS_SECRET=...   # only if the Stripe webhook URL uses the bypass
STAGING_SUPABASE_REF=...
SUPABASE_ACCESS_TOKEN=...
```
