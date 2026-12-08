# Plans, Features & Limits

> Canonical reference for plan entitlements and quota resolution (#232).
> Historical design: [`plans/archive/org-features-and-limits.md`](plans/archive/org-features-and-limits.md).
> Last updated: 2026-12-04 (monthly, weekly and 5-hour AI windows, #1721; #1712; #1650; #1511 PR6).

## Summary

A plan is a **template**: `plan_entitlements` and `plan_limits` rows keyed by
`plan_key`. Users and orgs _point at_ a plan (`profiles.personal_plan_key`,
`organizations.plan`); they never get a private copy of its limits.

- **Features** resolve live: `organizations.plan` → `plan_entitlements` for the
  org layer, and `org_roles.entitlement_profile` for the role layer. There is no
  per-role feature store (D27).
- **Limits** are **never copied**. Every check reads the relevant plan's
  `plan_limits` row live.
- There is **no** `org_limits` table (dropped in #229), no per-org limit
  override, and no per-user limit override.
- Writing a `plan_limits.limit_value` (SQL, or the admin app's
  `PUT /api/v1/plan-limits/[id]`) takes effect on the **next request for every
  existing org and user on that plan** — no backfill, no restart, no per-org
  snapshot to refresh. The same is true of changing `organizations.plan`.
- A plan can also be **`unlisted`** (B3, #1495): a sales-led contract that every
  public read hides and that only its assigned organizations may hold. It is the
  same template — the entitlement and limit rows are ordinary
  `plan_entitlements`/`plan_limits` rows, and no per-org row exists. Its
  `billing_mode` (`stripe`, `invoice` or `none`) decides whether checkout may
  sell it, and `plan_assignments` pins it to organizations. See
  [plans/extendability.md](plans/extendability.md#adding-a-sales-led-contract-plan-unlisted).
- **`sales_channels`** says where a plan is sold (#1511): `individual` (the plan
  and organization checkout) or `seat_pool` (an organization seat licence). A
  plan can be sold through both. Every buyer surface applies one channel filter
  **on top of** `visibility`; the values are closed in `SALES_CHANNELS`
  (`@studiq/authz`) and by a CHECK on the column. See
  [plans/extendability.md](plans/extendability.md#adding-a-sales-channel).
- The three **AI seat licences** — `ai_lite` / `ai_pro` / `ai_max` at
  19.99 / 39.99 / 79.99 zł per seat per month — are `public` plans sold only on
  the `seat_pool` channel. Each carries `ai.chat` and one monthly quota. A seat
  licence grants its own keys; the org plan does not filter it (ADR-0015 D38).

## Data model

| Table / column                                                                                         | Meaning                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `subscription_plans`                                                                                   | Plan catalog (`key`, name, price, `scope`). A plan carries no persona dimension: the same keys form one personal ladder and one organization ladder.                                                                                                                                                                           |
| `plan_entitlements (plan_key, entitlement_key)`                                                        | Feature template for a plan.                                                                                                                                                                                                                                                                                                   |
| `plan_limits (plan_key, limit_key, limit_value)`                                                       | Limit template for a plan. `-1` = unlimited.                                                                                                                                                                                                                                                                                   |
| `profiles.personal_plan_key`                                                                           | Personal plan, nullable. A student or an educator starts on the free plan; a manager holds none (ADR-0007) and buys only for an organization. An organization purchase never writes it (#228).                                                                                                                                 |
| `organizations.plan`                                                                                   | Organization plan (catalogue default `launch`).                                                                                                                                                                                                                                                                                |
| `org_seat_pools` / `org_seat_assignments`                                                              | A pool of N seat licences; the pool's `plan_key` FKs a `scope='personal'` plan sold on the `seat_pool` channel, whose keys are all `seatEligible` (D15/D33, #1511). `org_seat_assignments` is one member occupying one licence; a seat grants the plan's own keys (D38).                                                       |
| `seat_pool_daily_activity (pool_id, date, tokens)`                                                     | The licence's raw daily AI record: one row per pool per UTC day, written by `reserve_ai_tokens` and `settle_ai_budget`. The windows bound the licence; this table keeps the history and has no enforcement reader. It has no client grant (RLS on, no policy); `service_role` holds `SELECT` alone.                            |
| `ai_token_reservations (id, user_id, organization_id, pool_id, day, reserved, created_at, expires_at)` | A stream's **hold** (#1712, #1721): one row per stream, keyed by a server uuid, written by `reserve_ai_budget` and deleted by `settle_ai_budget`. It is not a charge and not a ledger. No client grant (RLS on, no policy); `service_role` holds `SELECT` alone. A row past `expires_at` is ignored by every read and reserve. |
| `ai_usage_windows (id, user_id, pool_id, kind, anchor_start, anchor_end, used)`                        | One AI counter per scope (member or seat pool), kind (`session`, `week`, `month`) and anchor (#1721). `used` is charged tokens only; every read adds the open holds of `ai_token_reservation_windows`. No client grant (RLS on, no policy); `service_role` holds `SELECT` alone, for the seats page.                           |
| `ai_token_reservation_windows (reservation_id, window_id, reserved, expires_at)`                       | The windows one stream's hold covers (#1721). Written by `reserve_ai_budget`; the cascade removes it when the reservation is settled. A row past `expires_at` never counts.                                                                                                                                                    |
| `user_feature_overrides (user_id, feature_key, is_enabled, expires_at)`                                | Strongest feature layer; expired rows are ignored.                                                                                                                                                                                                                                                                             |
| `entitlement_flags (key, is_enabled)`                                                                  | Global kill switch only; a missing row fails closed (D8).                                                                                                                                                                                                                                                                      |

The `free` / `launch` defaults and the nullable manager plan come from the
plan-catalogue migrations (`20261125170000_plan_catalog_owned_by_migrations.sql`,
`20261126170000_plan_key_rename_manager_plan.sql`,
`20261127090000_org_team_tier.sql` and `20261128090000_ai_seat_licences.sql`),
not from the original table migrations. The current matrix is
`20261128090000_ai_seat_licences.sql`: Free / Plus / Pro / Max on `free` /
`plus` / `pro` / `max`, Launch / Team / Hub / Campus, and the three AI licences.
The organization ladder is cumulative — Launch carries `flashcards` + `quiz`,
Team adds `quiz.templates`, Hub adds `stats.insights`, Campus adds `branding` —
with 5/3, 25/10, 100/40 and 1 000/100 members/groups. No organization plan
carries `max_ai_tokens_per_month` (AI is an organization licence), and an
organization plan is never a seat pool: a pool is a licence of a personal plan.

| Plan      | Channel     | Entitlements | `max_ai_tokens_per_month` | Price / seat / month |
| --------- | ----------- | ------------ | ------------------------- | -------------------- |
| `ai_lite` | `seat_pool` | `ai.chat`    | 3 000 000                 | 19.99 zł             |
| `ai_pro`  | `seat_pool` | `ai.chat`    | 9 000 000                 | 39.99 zł             |
| `ai_max`  | `seat_pool` | `ai.chat`    | 30 000 000                | 79.99 zł             |

The tiers differ in quota only. A licence plan carries **one** `plan_limits`
row on purpose: a missing row is `0`, and `max(org, seat, personal)` ignores it
(ADR-0015 D38). The quota is monthly, as the licence is billed.

Feature keys: `ENTITLEMENTS` in
`packages/authz/src/entitlements.ts` (`ai.chat`, `flashcards`,
`quiz`, `quiz.templates`, `stats.insights`, `branding`). The four legacy
management markers (`org.manage`, `group.manage`, `member.manage`,
`role.builder`) left the catalog in phase 2b-7 — authority is permissions only
(ADR-0015 §4.1). `documents` is on the roadmap but has no surface yet, so it is
absent in v1 — excluded from the catalog, plans and pricing until it ships;
re-entry is data-only (catalog metadata, a flag row and the plan rows), not a
resolver change (ADR-0015 §5.1, open catalog).

> **2026-11-23 (phase 5d, register row 12).** The two keys are renamed and now
> enforced: `quiz.builder` → **`quiz.templates`** gates the saved-quiz library
> writes on `/api/v1/teacher/quizzes` (`POST`, `PUT`/`DELETE [id]`,
> `POST [id]/questions`, `POST [id]/create-assignment`, `PUT [id]/bulk`); the
> reads (`GET` list/detail) and the ad-hoc assignment path
> (`/edu/assignments/new` without `?quizId`, `POST /api/v1/teacher/assignments`)
> stay open — and
> `advanced.stats` → **`stats.insights`** gates the diagnostic stats reads
> (`/api/v1/stats/student/insights`, `/api/v1/stats/weak-points`,
> `/api/v1/stats/teacher/groups`, `/api/v1/stats/teacher/activity`,
> `/api/v1/stats/teacher/feed`); the descriptive stats reads
> (`stats/student/overview`, `stats/activity`, `stats/student`,
> `stats/teacher`, `stats/teacher/quizzes`) stay free. The line is descriptive
> (what happened) free, diagnostic (why / what to do) paid. Enforcement is
> API + UI only (`requireEntitlement` + the plan card): entitlements are plan
> data, not authority, so there is deliberately no RLS twin (ADR-0015 §7).

Limit keys: `LIMITS` in
`packages/authz/src/limits.ts` — the single source of truth
for both the resolver and the DB rows:

| Scope                     | Keys                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `user` (per-member)       | `max_flashcards`, `max_decks`, `max_questions`, `max_question_banks`, `max_quiz_attempts_per_day`, `max_ai_tokens_per_month` |
| `org` (organization-wide) | `max_students`, `max_groups`                                                                                                 |

## Plan-template propagation

`handle_new_organization()` — org creation
(`supabase/migrations/20261122120000_org_plan_writer_removed.sql`):

1. creates the `admin` / `teacher` / `member` system roles with their
   `entitlement_profile` (`all`, `all`, `learner`);
2. seeds their RBAC permissions;
3. writes no entitlements and no limits: both org layers resolve live from
   `organizations.plan`.

It creates **no seat pools** (pools are created on demand since Phase B.5).

`change_org_plan(org_id, plan)` — plan change:

1. validates the org and the plan, then updates `organizations.plan`;
2. nothing else — the org layer is derived live from
   `plan_entitlements`/`plan_limits`, so there is no feature snapshot to
   re-sync.

Editing `plan_entitlements` therefore changes existing orgs on the next
resolution, exactly as editing `plan_limits` does. The role layer is the
`org_roles.entitlement_profile` value; a plan change does not rewrite it, and
there is no other per-role feature state to reconcile.

## Feature resolution

`EntitlementResolver.resolveEntitlements(ctx)` —
`packages/server/src/services/entitlement.resolver.ts` (ADR-0015 §6.1; the
only reader of the plan/role/seat/override/flag tables, memoized once per
request on the ctx). Resolution order:

1. **Verified membership** — `active_org_id` is a cookie; only a real
   `org_members` row makes it an org context.
2. **Plan entitlement** (profile layer, ADR-0015 §5.3)
   - `org_roles.entitlement_profile`: `all` → the org plan ceiling, `learner` →
     `flashcards`, `quiz`, `ai.chat`, `branding` ∩ ceiling, `none` → nothing.
   - Seated (`org_seat_assignments` via `getSeatPlanKey`): the seat plan's
     `plan_entitlements` are granted as its own purchase — the org ceiling does
     not filter them (ADR-0015 D38, #1511). `addPool` and the
     `seatEligible ⇒ scope: 'personal'` invariant keep a seat from carrying an
     org-scope key. The role layer is `profile + seat`; there is no revoke
     subtraction (phase 7, D27).
3. **Personal plan** — applied on top of the entitlement above:
   `profiles.personal_plan_key` → `plan_entitlements`. A plan the member pays for
   personally is never shadowed by an org on a lower tier — a student on StudiQ
   Pro inside a free `launch` org keeps `ai.chat`. Inside an org the personal
   layer only adds `personalPortable` keys (D3): a personal plan cannot hand a
   `member` role an org-scoped entitlement such as `branding`. Inside a verified
   org a personal plan whose own `scope='organization'` never applies — that is
   the legacy org-buyer mirror (#228, D34); the plan's `scope` is read from the
   batched `plan_entitlements` embed, so the rule costs no extra query.
4. **User overrides** — an active `user_feature_overrides` row is the final word
   on its key in both directions (D26). Rows with `expires_at` in the past stay
   in the table for audit but are ignored.
5. **Kill switch** — `entitlement_flags.is_enabled = false` removes a surface
   key for everyone; a **missing row fails closed** (D8). Baseline keys
   (`flashcards`, `quiz`) are never gated (D9), and keys an active override owns
   are skipped (D26).
6. **Quota-0 exclusion** — an entitlement whose quota limit resolves to `0` is
   not effective, so the API and the UI agree.

## Limit resolution

`getEffectiveLimit(ctx, limitKey)` — `packages/server/src/services/limits.ts`,
a wrapper over the single resolver's composed `limits`
(`packages/server/src/services/entitlement.resolver.ts`, `composeLimits`).

> **2026-11-21 (phase 3b, ADR-0015 §6.2):** the seat is no longer exclusive
> (#233 Q1/Q3 reversed for user-scope keys): per-member keys now take
> `max(org, seat, personal)` with `-1` short-circuiting, so a `free` seat in a
> `hub` org keeps the hub flashcard allowance (5000) instead of the seat's 100.
> `max_ai_tokens_per_month` now comes from the personal plan: no organization plan
> carries an AI quota (#1493). Membership is
> verified before the seat plan is consulted, so a forged `active_org_id`
> plus a stale seat row resolves the personal plan (user keys) / `0` (org
> keys), never the seat's values. The resolution is batched — one
> `plan_entitlements` and one `plan_limits` read per resolution — at most
> seven queries in total.

**Rule (#233, org scope unchanged):** org-scope capacity (`scope: 'org'`) always
comes from the verified organization's plan — no seat and no personal plan can
widen it. Per-member keys (`scope: 'user'`) take the most permissive layer:
`max(org, seat, personal)`, so an org on the free tier never undercuts a plan
the member bought. A personal plan whose `scope='organization'` is excluded
inside an org — it is the legacy org-buyer mirror (#228, D34). A missing
`plan_limits` row is `0` (blocked) in every path; for a **seat** it is a silent
`0`, because a licence plan carries one quota row by design (ADR-0015 D38).

| Context                                          | `scope: 'user'` keys                          | `scope: 'org'` keys            |
| ------------------------------------------------ | --------------------------------------------- | ------------------------------ |
| No active org                                    | personal plan                                 | `0` (no org capacity to grant) |
| Active org, seated verified member               | max(org, seat, personal)                      | org plan                       |
| Active org, unseated verified member             | max(org, personal)                            | org plan                       |
| Active org, organization-scope personal plan     | max(org, seat) (personal excluded)            | org plan                       |
| Active org id without membership (forged cookie) | personal plan                                 | `0`                            |
| Plan lacks the key                               | `0` + `warn()` (org/personal); `0` for a seat | `0` + `warn()`                 |

`ctx.activeOrgId` comes from a client cookie, so the resolver verifies the
`org_members` row before treating it as a tenant scope — and before reading the
seat plan: a spoofed org id has no row and falls back to the personal plan
(user keys) or `0` (org keys), ignoring any stale seat row.

**Managers (ADR-0007):** a manager is an organization buyer and holds no
personal plan: `profiles.personal_plan_key` is NULL, `handle_new_user()` mints
`free` only for a student or an educator, and the checkout refuses a personal
plan for a manager. A manager buys and changes only an organization plan, for an
organization where they hold `org.billing.manage` (the Admin role). Limits come
from the org plan, plus a seat if one is assigned; outside every organization a
manager resolves no plan, so user-scope limits are `0`. A legacy personal plan
left on a manager profile is inert inside an org (an organization-scope plan is
excluded) and is not reachable by a new purchase.

`checkOrgLimit(orgId, limitKey, count, increment, client?)`
resolves **only** the org's plan and treats a missing `plan_limits` row as `0`
(blocked). An unknown organization throws `NOT_FOUND` (404). It is used before
the caller is a member — invite accept (`max_students`, with the service-role
client) — and for org-scoped group creation (`max_groups`).

Content counts follow the same scope rule: for `max_flashcards`, `max_decks`,
`max_questions` and `max_question_banks` the count inside an org is
`created_by = caller AND organization_id = active org`, so personal-space
content never consumes org capacity. Outside an org it is the caller's content
(`created_by` only). `max_quiz_attempts_per_day` and `max_ai_tokens_per_month`
already count per user.

## Plan display (`GET /api/v1/me/plan`)

`SubscriptionPlanService.getMyPlan(ctx)` —
`packages/server/src/services/subscription-plan.service.ts`

The plan page must show the plan the caller's limits and features are actually
resolved from, so `key` follows the same precedence as the resolvers — all three
layers now membership-verified through the single resolver (phase 3b):

1. **Seated student/educator in a verified org** → the seat plan
   (`org_seat_assignments` → `org_seat_pools.plan_key`). The seat feature
   upgrade (#270) is unchanged.
2. **A caller holding `org.billing.manage` in a verified org** →
   `organizations.plan` (phase 4a/5b: the key, not the persona, is the org's
   billing contact, so they keep seeing the org subscription — #181). An
   organization purchase changes only `organizations.plan`: it never writes the
   buyer's `personal_plan_key` (#228), so the buyer's personal plan stays the
   free tier outside an organization. Inside a verified org personal never
   applies and `organizations.plan` is NOT NULL, so there is no personal
   fallback on this path.
3. **Everyone else (or no active org)** → `profiles.personal_plan_key`. An
   unseated member's `active_org_id` membership never replaces their personal
   plan on this page (#181).

> **2026-11-21 (phase 3b, D28):** `key` keeps the single-plan value above, but
> `features` and `limits` are now the **effective** resolved set/limits
> (`max(org, seat, personal)` for user-scope keys), and the response carries the
> additive `sources` array naming every layer that contributed. A forged
> `active_org_id` with a stale seat row resolves the personal plan here too.
> The current-plan card on `/app/billing` and `/edu/billing` names one plan, so
> it renders that plan's **catalogue** row for `key` (features and limits), not
> this effective union; it shows no lists while the catalogue is unavailable.

Plan display is still a single `key`, not the union: an unseated member's
limits can come from the org plan while this page shows their personal plan
(#181/#270).

The organization ladder on `/pricing?audience=organization` badges its "current
plan" from the same precedence (#228, D34): a member who may bill the active org
(`org.billing.manage`) reads `/api/v1/me/plan` (the active org's plan), while
everyone else keeps reading `/api/v1/me/personal-plan`.

Value semantics:

| Value | Meaning                                                                                                   |
| ----- | --------------------------------------------------------------------------------------------------------- |
| `-1`  | Unlimited.                                                                                                |
| `0`   | No limit row defined for that plan — blocked in **both** paths (`getEffectiveLimit` and `checkOrgLimit`). |
| `> 0` | Hard cap; `current + increment > value` throws `USAGE_LIMIT_EXCEEDED` (HTTP 429).                         |

Enforcement points:

| Limit key                   | Checked in                                                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `max_flashcards`            | `flashcard.service` (create + bulk)                                                                                                                               |
| `max_decks`                 | `flashcard-deck.service`                                                                                                                                          |
| `max_questions`             | `question.service`                                                                                                                                                |
| `max_question_banks`        | `question-bank.service` (create + bulk)                                                                                                                           |
| `max_quiz_attempts_per_day` | `quiz.service`                                                                                                                                                    |
| `max_groups`                | `group.service` (`checkOrgLimit`)                                                                                                                                 |
| `max_students`              | `invitation.service` accept (`checkOrgLimit`)                                                                                                                     |
| `max_ai_tokens_per_month`   | `/api/v1/ai/chat` via `getUsage` — every window of the member **and** of the seat licence; the same surface also requires the `ai.chat` entitlement (ADR-0015 §7) |

`getUsage(ctx, key)` returns `{ plan, limitKey, binding, member, pool }`;
`member` is the caller's three windows, `pool` is the seat licence's three plus
its `poolId` (`null` outside an org and for an unseated member), and `binding` is
the bounded window with the least remaining (the pool before the member, then
session, week, month). Each window is `{ kind, used, limit, resetsAt }`:
`used` is charged tokens plus the open holds of streams in flight, `limit` is
`-1` when unlimited, and `resetsAt` is `null` before the window opens (the month
always names its period end). The read is one `read_ai_usage_windows` call on the
service client with the explicit actor; `GET /api/v1/ai/usage` returns the same
object.

### AI token accounting (`max_ai_tokens_per_month`)

`getEffectiveLimit` composes the per-member ceiling: `max(org, seat, personal)`
with `-1` short-circuiting. A missing `plan_limits` row is `0`; a seat can only
raise the org value, never lower it. A licence plan reads its quota without the
"missing limit" warning (D38).

The AI quotas are per member per **month**:

| Source         | `max_ai_tokens_per_month` |
| -------------- | ------------------------- |
| `free`         | 0                         |
| `plus`         | 3 000 000                 |
| `pro`          | 7 500 000                 |
| `max`          | 15 000 000                |
| `ai_lite` seat | 3 000 000                 |
| `ai_pro` seat  | 9 000 000                 |
| `ai_max` seat  | 30 000 000                |

The layers compose with `max`, so a Plus member on an `ai_pro` seat resolves
9 000 000; neither layer can lower the other.

The month is split into three **anchored** windows, per scope (a member and a
seat pool separately, so a pool of N seats cannot burst past `N ×` the session
share by rotating members):

| Window    | Anchor                                                                | Cap              |
| --------- | --------------------------------------------------------------------- | ---------------- |
| `session` | The first accepted reservation on a scope with no active session row; | 5% of the month  |
|           | ends `start + 5 h`. No sliding, no carryover.                         |                  |
| `week`    | The same at `start + 7 days`.                                         | 30% of the month |
| `month`   | The scope's billing period (see below).                               | the plan's month |

`public.ai_window_limit(month, kind)` derives the share in SQL (integer division
truncates, so it is `floor`), and `aiWindowLimit` in
`packages/server/src/lib/limit-windows.ts` mirrors it for the client. An
integration test compares the two.

The month anchor is `public.ai_month_period(actor, org_id, livemode)`:

1. the member's live personal subscription period (`billing_subscriptions`
   `user_id`, no `licence_pool_id`, `livemode`, status
   `active`/`trialing`/`past_due`);
2. else, when the actor is seated in `org_id`, the pool's mirror period — a
   seat-only member's paid entitlement is the pool;
3. else the UTC calendar month.

A period that no longer covers now (a webhook lag) falls through to the next
rule, so a window always exists to bound. `ai_pool_month_period` answers the same
for the pool scope. A period change opens a new month row; the old row keeps its
`used`, and a hold that names it still charges it. A tier move or a seat change
changes the cap a read and a reserve compute; it never touches `used`.

**No backfill**: every scope starts at zero at the cutover. That is a one-time
give-away, never a mid-period reset. The daily ledgers keep the history.

**Billing cycle**: the month cap applies to one billing period. The catalogue
sells monthly plans only, so an annual period would make the monthly cap an
annual cap; a yearly product needs its own window derivation.

After a stream finishes, the route settles the hold; a stream with no bounded
window charges the daily ledger through
`public.reserve_ai_tokens(uuid, uuid, integer, integer, integer)` with
`p_actor, p_org_id, p_input_tokens, p_output_tokens, p_limit` (ADR-0015 R29,
#1650, #1712). One call writes the member row and the licence row. The function:

- is `security definer` with `set search_path = ''`, and `EXECUTE` is granted to
  `service_role` alone: `authenticated` and `anon` cannot call it, directly or
  through PostgREST, so a member cannot write the ledger for itself. The route
  passes the authenticated user as `p_actor`, and a null actor raises `28000`;
- derives the day as `(now() at time zone 'utc')::date` **inside** the function.
  There is no `p_day` argument: a caller cannot pre-charge a future day or forge
  another day's pool ledger (#1712 F2);
- `user_daily_activity` accepts **no client write**:
  `INSERT`, `UPDATE` and `DELETE` are revoked from `authenticated` (and `anon`),
  so a direct PostgREST write fails with `42501`. The two stats triggers are
  `security definer` too, and together with this RPC they are the only
  user-client writers of the table. `service_role` keeps its grants for test
  cleanup. The counter is therefore metered by the RPC and cannot be reset by
  writing the row;
- records the member increment in **one** statement — a single `insert … on
conflict … do update` that always adds to the day's committed row. Two
  concurrent reservations serialize on the row, so neither increment is lost
  (R29). The write does **not** refuse past the ceiling: by then the stream has
  been served, and a refused write would leave the stored total just below the
  limit, so the pre-stream gate could never trip again. One stream may overshoot
  by its own token count — that is the quota's precision, not a bug.
  `p_limit = -1` is unlimited;
- derives the licence from the caller's own `org_members` and
  `org_seat_assignments` rows for `p_org_id`, and the quota from `plan_limits`
  for the pool's `plan_key`, inside the same call. The caller supplies no pool
  and no cap. An org id with no membership or no seat writes the member row only
  (personal usage);
- charges the pool at most one tier quota per member on the daily record: only
  the part of the write still under the quota reaches
  `seat_pool_daily_activity`, so a larger personal plan cannot drain the licence
  with one request. That table is now the raw daily record — the windows bound
  the pool;
- returns `accepted`, `input_total`, `output_total`.

`accepted` means "this write stayed within the ceiling" (`-1` reports `true`);
it is informational. A `false` is typed state, logged and never an error: the
stream has already been served, and the user-facing gate is the pre-stream
`getUsage` check in `/api/v1/ai/chat`, which reads the windows below — so the
**next** request trips because the windows are now truthful.

### The licence's windows (#1650, #1721)

`ai_usage_windows` holds one counter per scope (member or seat pool), kind
(`session`, `week`, `month`) and anchor, with columns `(id, user_id, pool_id,
kind, anchor_start, anchor_end, used)`. `used` is charged tokens only; every read
adds the open holds of `ai_token_reservation_windows`. `seat_pool_daily_activity`
stays as the licence's raw daily record and primary-key history; no app path
reads it for enforcement after #1721.

`public.read_ai_usage_windows(p_actor, p_org_id, p_livemode, p_limit)` is the
pre-stream read. It is `service_role` only, takes the actor explicitly, writes
nothing, and answers `(scope_kind, scope_id, kind, used, limit_value, resets_at)`:
three member rows always, and three pool rows when the actor is seated in the
org. `used` is the charged total plus the open holds, so the gate counts streams
in flight (#1712). The pool's month limit is
`least(pool total, the provider's billed quantity) × tier monthly quota` for
`p_livemode`, with `-1` unlimited. The billing-mode filter keeps a test-mode
quantity from moving a live allowance.

`/api/v1/ai/chat` refuses with `USAGE_LIMIT_EXCEEDED` (429) when any bounded
window of the member **or** of the licence is spent. The gate runs before the
stream, so **a refusal writes nothing** — no window, no hold, no ledger row. The
refusal carries `detail: { scope, window }` (`scope` is `member` or `pool`,
`window` is `session`, `week` or `month`), and the copy names the window in both
locales. The error code stays `ERROR_USAGE_LIMIT_EXCEEDED`, so metrics and
alerting keep one series.

`/manage/seats` shows the licence's month line always, and the session or week
line only when that window is the binding one (`used / limit`); the roster shows
one "AI this billing period" column from each member's month window, plus the
tier quota.

### The reservation (#1712)

The gate above is a read. Between it and the charge a second stream can read the
same headroom, so N members starting together could each charge a quota after
being accepted just under the cap. A bounded stream therefore **reserves** its
budget before the model call and **settles** the true usage after it.

`public.reserve_ai_budget(p_actor, p_org_id, p_livemode, p_limit, p_prompt_tokens)`
is `service_role` only: `EXECUTE` is revoked from `public`, `anon` and
`authenticated`, so a signed-in client cannot call it (directly, or through
PostgREST) and park the pool's windows. The route calls it on the service client
and passes the authenticated user as `p_actor`; the function raises `28000` when
it is null and derives the pool, quota and allowance from that actor's own
membership and seat in `p_org_id`. It takes advisory transaction locks on the
member and then the pool, reads every active window and its open holds under both
locks, and holds the least of:

- the member's month: `p_limit − (month row + open holds)`;
- the member's session and week shares: `ai_window_limit(p_limit, kind) − (row +
open holds)`;
- the licence's month, session and week: the same for the pool's month limit;
- the member's per-pool capacity: `quota − least(member month used, quota)`, where
  the member month total already includes this member's open holds;
- the per-request cap, **32 768 tokens**, prompt and answer together.

`-1` drops that term. The pool, quota, capacity and cap come from the database;
`p_limit` is only the resolved per-member bound, so a caller can raise only its
own member term. The function returns **zero rows** when no window has room, and
the route maps that to `USAGE_LIMIT_EXCEEDED` (429) without a hold or a window:
a refused request never opens a window. Two further refusals keep a hold from
being abused: a member has at most **3 open holds** (a 4th returns zero rows),
and a remainder below **1 024 tokens** returns zero rows instead of a hold the
clamp would truncate. A prompt that does not fit the remaining budget is not a
spent budget, so it raises `P0002` instead (below); that case is `422
AI_REQUEST_TOO_LARGE`, not 429. The hold expires 15 minutes after it is written:
the stream timeout is 10 minutes, so a live stream cannot outlive its hold, and
every read and reserve filters `expires_at > now()`. A crashed stream leaves an
inert row; the next settle by the same user deletes it. There is no sweeper.

`p_prompt_tokens` is the route's conservative prompt estimate (#1712 F3):
`8 192` for the system prompt, tool schemas and envelope, four ASCII characters
per token, and one token per non-ASCII character (Polish diacritics, CJK, emoji).
A text part is counted as its text; every other part is counted as its
serialized JSON under the same rule, plus a 32-token envelope, so a tool input
or output costs what it contains, not a flat fee. A `file` or `reasoning-file`
part is accepted only when its URL starts with `data:` and it carries no
provider reference: a `data:` URL is counted by its base64, and any other file
part is refused. The route reads that rule on the **raw** body, because the SDK
message schema drops `providerReference` from a `reasoning-file` part, so the
validated message cannot carry the shape the rule refuses (#1712 R3-F1). An
image's multimodal token cost can still exceed base64/4;
that stays a residual. The estimate is deliberately an upper bound:
an under-estimate would be provider spend the ledger never sees. The function
raises `22023` when the estimate is missing. A prompt the remaining budget cannot
pay for raises `P0002`: `p_prompt_tokens + 256 > reserved`, where `reserved`
already nets off the member's open holds and the per-member quota. An existing
hold therefore always pays for the prompt plus the 256-token output floor.

**A request that is too large answers `422 AI_REQUEST_TOO_LARGE`
(`ERROR_AI_REQUEST_TOO_LARGE`), not 429.** Three cases reach it, and all write no
ledger row and call no model:

- the estimate cannot fit the 32 768 cap, refused **before** the reserve;
- the estimate fits the cap but not the remaining member or pool budget, refused
  **by** the reserve as `P0002`;
- a `file` or `reasoning-file` part the estimate cannot bound (a non-`data:`
  URL or a provider reference), refused **before** the estimate.

The message is larger than what is left, so the copy says the message is too
large; the user can shorten it and send it again. A budget that is **spent** — the
pool day or the member's day is at its limit, the member holds 3 streams already,
or the remainder is under 1 024 tokens — is a different answer: the reserve
returns zero rows and the route answers `429 USAGE_LIMIT_EXCEEDED`. Shortening the
message does not help there. The effective prompt ceiling is about 97 300 ASCII
characters per request.

`public.settle_ai_budget(p_actor, p_reservation_id, p_input_tokens,
p_output_tokens)` is `service_role` only for the same reason. It takes the
member lock and then the pool lock, deletes the hold with `id = … and user_id =
p_actor returning …` — a second settle, or another user's id, matches no row and
charges nothing — and charges the clamped `input + output` to the **window ids
the hold names**, plus the member row and, when the hold has a pool, that pool's
daily record for the reservation's own day. A settle after a session reset, a
week reset or a period rollover therefore charges the window that paid for the
stream. The charge stops at the hold; the overrun is returned and logged, and
every window stays hard. The route captures `ctx.userId` in the settle closure,
so the settle names its actor rather than relying on the request's cookie
client.

The route clamps the model call to the hold: `maxOutputTokens` is
`max(256, min(16 000, reserved − promptTokens))`. `maxOutputTokens` applies per
step, so a per-step stop condition is the second guard a 30-step loop needs. A
tool result is capped at 16 384 characters. Before every step the route
re-estimates the prompt with the tool result included, caps that step's output
at the hold minus the spend and the re-sent prompt, and withholds the tools when
a follow-up no longer fits. The stop condition projects the next call from the
last step and ends the loop before a call the hold cannot pay for. Before its
model call a tool reads the hold left after the finished steps, the running
step's prompt and the nested holds; it caps the nested output at the smaller of
4 096 and that remainder, or returns a stated note; the route adds the nested
usage to the settle, so the same reservation charges it once and the clamp keeps
the member row and the pool inside the hold; the tool never writes the ledger
(#1712 R3-F2). A stream that reached the provider and did not finish
normally — an abort, a client disconnect, the 10-minute timeout, or a provider
error after output — is charged its **whole hold**, split as the prompt estimate
plus the remainder (#1712 F1). Reasoning tokens are billed and never delivered,
so a character estimate would under-charge by an order of magnitude; the hold is
the only server-side bound on what the request could cost. A request that never
reached the provider (`experimental_onStepStart` did not run) releases the hold
at 0, and a normal finish settles the reported usage. The once-guard and the SQL
scoped delete still refuse a second charge. On the unbounded path (`limit` and
pool both `-1`) there is no hold, so an abort there charges nothing; no pool
bound exists on that path, so it is not a quota bypass. The ledgers keep settled
usage, so `getUsage().current` and the roster describe charged tokens, not holds.

Client caches can lag server enforcement: `useApiQuery` defaults to
`staleTime: Infinity`, so the UI may keep showing an old count/quota until it
refetches. Resolution itself is immediate.

## Where to change plan data

- **Templates** — `supabase/migrations/20261128090000_ai_seat_licences.sql`
  (the single home since #1494; the seed never writes a plan row). It re-asserts
  the whole eleven-plan matrix and deletes no plan. `bun run env:reset-db --yes`
  re-applies the matrix from the migrations, discarding runtime edits.
- **Runtime** — admin app: `GET/POST /api/v1/plan-limits`,
  `PUT/DELETE /api/v1/plan-limits/[id]` (id, not plan key). For
  `plan-features` the routes are `GET/POST /api/v1/plan-features` and
  `DELETE /api/v1/plan-features/[id]` (no update — remove and re-add). The
  admin UI at `/subscription-plans` currently shows limits read-only.
- **Org plan** — `change_org_plan(org_id, plan)` (service-role only) moves
  `organizations.plan`; changing the column directly has the same effect.

## Tests

- `__tests__/integration/limits-resolution.test.ts` — limits follow
  `organizations.plan` changes made **without** `change_org_plan()`, a spoofed
  `active_org_id` cookie does not grant org capacity, and the #233 precedence
  matrix (personal plan never raises org capacity).
- `__tests__/integration/change-org-plan.test.ts` — the plan RPC moves only
  `organizations.plan` and leaves the role-permission layer untouched.
- `__tests__/integration/plan-limit-catalog.test.ts` — every active plan
  defines every required limit key (#233 fail-closed catalog guard).
- `__tests__/integration/limit-count-scope.test.ts` — org-context content
  counts exclude personal-space content (#233).
- `__tests__/integration/plan-limit-enforcement.test.ts` /
  `plan-limits.test.ts` — HTTP enforcement paths.
- `__tests__/integration/org-features.test.ts` — role/seat resolution and the
  phase-7 dropped-surface invariant.
- `__tests__/integration/reserve-ai-tokens.test.ts` — the shipped
  `reserve_ai_tokens` on the service client with an explicit actor: a concurrent
  burst (both increments stored, exactly one reports the ceiling), the
  single-call overshoot, `-1` unlimited, the null-actor raise, the DELETE revoke,
  and the seat pool windows (#1650, #1721): one call writes the member row and
  the pool daily record, the pool charge stops at one tier quota per member,
  `read_ai_usage_windows` filters the allowance by billing mode, and a member
  rotated onto a spent pool reads the spent 5-hour window. The `budget
reservation` block (#1712, #1721) pins the hold: reserve then settle leaves the
  true usage in every window, two concurrent reserves serialize on the pool lock
  and never pass the window, a third reserve is refused, a double settle and a
  foreign id charge nothing, a stale hold blocks nothing, an overrun clamps at
  the hold, a member with a larger personal plan is refused on a spent pool
  window, the seats page counts the hold, a member's fourth open hold is refused,
  a remainder under 1 024 is refused, a signed-in user's direct
  `reserve_ai_budget` **and** `reserve_ai_tokens` calls fail `42501` (the RPCs are
  `service_role` only), the old `(date, …)` form no longer resolves, the actor's
  row lands on the server's UTC day, and an estimate above the cap returns zero
  rows with no ledger row.
- `__tests__/integration/ai-usage-windows.test.ts` — the window model on the
  shipped bodies: the first reserve opens the three member windows, a second
  draws the same counters, a window that ends at `now()` is closed and replaced,
  a period change opens a new month row while the old keeps `used`, a tier and
  seat change move the cap only, a settle after a session, week and period reset
  charges the window the hold names, two members share the pool windows and
  rotation cannot exceed the pool session, a reserve counts in every window, a
  spent window is reported and refuses without writing, the SQL share matches
  `aiWindowLimit`, the seven monthly values hold with no daily key, no client
  role reads the window tables, and a foreign actor sees no pool row.
- `__tests__/unit/services/limits.test.ts` — `getUsage` maps the three member
  windows and the pool windows, derives the binding window, answers `null` for
  the pool outside an org and for an unseated member, fills a window the read
  omitted, and fails the read when the usage read fails; `reserveAiBudget` and
  `settleAiBudget` map their rows and their zero-row refusals.
- `__tests__/unit/api/ai-chat-route.test.ts` — the route gate refuses `429`
  `USAGE_LIMIT_EXCEEDED` with the exact `{ scope, window }` detail when a member
  session or a pool week is spent, re-reads usage after a zero-row reserve and
  names the newly spent window, sends no detail on the open-hold cap, allows a
  member under the cap, never blocks an unlimited (`-1`) pool, reserves before a
  bounded stream with the prompt estimate, refuses a null reservation without
  calling the model, refuses an
  oversized prompt — user text or a tool part of the same size — with
  `422 AI_REQUEST_TOO_LARGE` and no reservation, charges
  the whole hold on an abort after the provider started, releases it at 0 before
  the provider, clamps the output and settles once.
- `__tests__/unit/ai/token-budget.test.ts` — the prompt estimate (ASCII,
  non-ASCII, a tool part's serialized content, a small file part), `promptFits`,
  the allowance floor and ceiling, the pinned cap and floor, and the stop
  condition below and at the budget.
- `__tests__/integration/ai-seat-licence.test.ts` — the seat licence resolves
  `ai.chat` and the tier quota for its assigned member only, and an assignment
  row in another org grants nothing (#1511).
- `__tests__/integration/plan-catalog.test.ts` — the eleven-plan matrix,
  including each plan's channel and the three licences; a double replay leaves
  the same matrix.
- `__tests__/qa/MGR/MGR-AI-01.spec.ts` — the served walk (#1511 PR6, #1721): a
  manager buys one Lite seat, A spends the licence's 5-hour window through
  `reserve_ai_budget` and `settle_ai_budget` on the service client, the seat
  rotates to B, and B's `POST /api/v1/ai/chat` is refused `429` with
  `detail: { scope: "pool", window: "session" }` while the member stays at `0`
  and the window at `150 000`; `/manage/seats` shows the licence's month line
  and the binding session line.
