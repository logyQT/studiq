# ADR-0019: Personal scope for a user who belongs to an organization

**Status:** Accepted (product decision settled 2026-12-06; implementation not started)
**Date:** 2026-12-06
**Related:** ADR-0015 (role-based authority), ADR-0007 (manager is an org buyer),
#1711, #1710, #1508, #1777, #1357, #595

---

## 1. Context

#1711 filed a live repro. A user creates a bank and a question before joining an
organization. After the accept the rows keep `organization_id = NULL`, the bank is
absent from `Moje pytania`, its page answers 404 under the active org, and no
control offers a way back. The same shape holds for decks, flashcards, topics and
questions, because they share `accessibleFilter`.

The code has four correct parts and one gap:

- `resolveScope` answers the personal key set while `activeOrgId` is `null`
  (`packages/server/src/lib/authz.ts:71-78`). Inside an org the stored role row is
  the whole answer. That matches ADR-0015 §6.3 and D35, and it stays.
- `withAuth` produces that state for any authenticated caller whose cookie names
  no verified membership (`packages/server/src/lib/with-auth.ts:53-107`), and
  `/me/permissions` answers `orgId: null`
  (`packages/server/src/controllers/permissions.controller.ts:26`).
- RLS limits a NULL-org row to its creator
  (`supabase/migrations/20261024124756_rls_all_public_tables.sql:717-726,728-736`).
- No row moves on a scope change, and no plan gate applies: content is not
  entitlement-gated, and a personal plan applies only outside an active org
  (`packages/server/src/lib/entitlement.resolver.ts:256-258`).
- The gap: nothing could put a member into that state. `/me/orgs` carried no
  scope, `useOrgs` auto-selected the first org
  (`apps/web/src/hooks/use-orgs.ts:147-155`), the switch route required a uuid and
  never cleared the cookie (`packages/server/src/controllers/org.controller.ts:12-14`;
  `apps/web/src/app/(backend)/api/v1/me/orgs/switch/route.ts:15-16`), and the
  shell read "memberships, no active org" as a wait
  (`apps/web/src/lib/dashboard-home.ts:191-193,263`).

ADR-0015 defines the personal layer for **callers outside an org**. It does not
say what the personal layer means for a caller who has memberships.

## 2. Decision

**Option 1 — personal workspace entry — is chosen for v1.** Options 2 (adopt on
join) and 3 (prompt at join) are out.

1. A member holds a **personal scope** beside their organizations. A switch to it
   clears `active_org_id` and records the choice positively in a second cookie,
   `active_scope=personal`. Absence of both cookies keeps the first-org
   auto-selection; absence alone is never the personal signal.
2. The switch contract is the existing route with a discriminated body:
   `POST /api/v1/me/orgs/switch` accepts `{ orgId: string } | { scope: 'personal' }`
   and answers
   `{ scope: 'org' | 'personal', orgId: string | null, branding: BrandingSnapshot | null }`.
   `branding` is what the target organization paints (#2052).
   `GET /api/v1/me/orgs` exposes `activeScope: 'org' | 'personal' | 'unset'`
   beside the rows, because a per-row `isActive` cannot describe a layer that has
   no row.
3. No row changes `organization_id`. No RLS policy is added or widened. No plan,
   limit or catalogue row changes.
4. **A manager gets no personal workspace.** A manager holds no personal plan
   (ADR-0007) and its user limits are `0`. The switcher does not offer the entry,
   and the switch API refuses the personal branch with `FORBIDDEN`. A manager
   stays org-only; no manager personal plan is invented.

> **2026-12-07 (#1785).** The personal scope is **strict personal** in practice
> too. In it, practice reads and writes describe only the caller's NULL-org rows:
> no org card is counted, served or written. Per-card and batch practice refuse
> or drop a card the caller cannot read, through one predicate
> (`flashcardService.loadVisible`). The practice RPCs take an explicit personal
> flag (`p_personal_only`); a NULL org is not "any org" for these callers. In the
> personal scope `stats/weak-points` names personal decks and topics only (#1777). Personal `dueToday` is
> closed: the dashboard count delegates to the practice rule, so
> `suspended_cards`, `suspended_decks` and leech rest apply (#1815).

## 3. Where the ADR-0015 amendment belongs, and what it says

The personal-layer statement belongs in two places. A third gets one clarifying
word.

### §6.3 Permissions (the `if (!org)` branch)

The branch must read **"no active org"**, not "no membership", and the section
must state:

> A chosen personal scope is a legitimate active scope for a member, not a
> transient wait before the first organization. A caller with memberships and no
> active org resolves `PERSONAL_PERMISSION_KEYS` at `own`; the role row is
> consulted only for the active, verified org. `resolveScope` is unchanged: it
> already answers this, and it must not be widened, because widening it would
> widen authority.

The `own` row rule also gains one sentence:

> At `own`, a row is the caller's **and** in the active scope: with no active org
> a NULL-org row (`organization_id IS NULL`), inside an org a row of that org. The
> conjunct ships with #1711, so a personal read and write stay inside the
> creator's own NULL-org rows and an org row is never reached from the personal
> scope (#1710's cross-scope write).

### §7.1 Links, routes and the active org

The section must add the personal scope as a **selectable destination**:

> A member may select a personal scope. It is a positive, server-visible value
> (`active_scope=personal` beside a cleared `active_org_id`), never "the cookie is
> absent". The active scope is one of `org`, `personal` or `unset`; `unset` is the
> first-run state in which the first-org auto-selection may run. A chosen personal
> scope is resolved by the shell, not treated as pending: `areaGateState` and
> `resolveLandingArea` must not hold a skeleton for it. The auto-selection must
> never override an explicit personal choice. Content query keys follow the same
> rule as the authority keys: a scope-wide list carries the active org (or the
> literal `personal`) in its key, and an aggregate that cannot be partitioned is
> invalidated on every switch without a refetch. `active_scope` is a hint to the
> two `/me/orgs` handlers only; `withAuth` still derives `activeOrgId` from the
> membership proof, so no cookie widens a tenant.

### §5.5 Personal plans (one word)

"Outside an org" must read **"outside an active org"**. A personal plan never pays
for an org row and still applies inside an org only through `personalPortable`.
A manager holds no personal plan, so the personal scope is not offered to one.

A new section is not needed. These three statements are the gap.

## 4. Invariants

1. **No row changes `organization_id` without a user action.** Option 1 moves
   nothing.
2. **A personal scope is owner-only.** A member's personal read, detail read and
   write carry `organization_id IS NULL` besides `created_by`
   (`authz.ts:116-119,162-163,465-468`). Without it the personal scope reads and
   writes every row the caller created in any org (#1710).
3. **The active scope is explicit and persists in this browser.**
   `active_scope=personal` is the positive signal; logout and an org switch clear
   it; no cookie keeps the first-org auto-selection.
4. **RLS is not widened.** A NULL-org row stays creator-only; an org row stays
   behind the org.
5. **A manager is org-only** (ADR-0007): no entry, no personal plan, no personal
   branch.
6. **#1711 decides before #1508.** #1508 (`user_permission_scopes`,
   `PERSONAL_ROLE_TEMPLATES`) must define the personal set for the state this ADR
   makes reachable. #1710 is a follow-up for the rest of the boundary; invariant 2
   ships with this change.

## 5. Consequences

- A member always reaches pre-join content through one named entry, and the org
  switcher is the way back.
- No content changes scope, so removal from the last org returns the caller to a
  working personal layer, and no ex-member keeps a service write path into the
  rows they created in the org through the shared helpers.
- The API gains a contract: one discriminated request body, a response envelope on
  `/me/orgs`, and one cookie. The implementation stage is report-only with two
  reviewers and a QA run.
- The shell gains a third scope state. Three predicates must learn it
  (`use-orgs.ts:149`, `dashboard-home.ts:191,263`), or a chosen personal scope
  hangs `/edu` and `/manage` on a skeleton.
- Personal-scope aggregates that cannot be partitioned are invalidated on a
  switch; a mounted screen keeps its rows until it remounts.

## 6. What this decision leaves alone

- `resolveScope` (`authz.ts:71-78`) — already correct; widening it widens
  authority.
- `withAuth`'s membership proof (`with-auth.ts:53-107`) — the only authority over
  `activeOrgId`.
- The entitlement resolver — personal applicability and limits are correct for a
  no-org caller.
- Content RLS (`20261024124756…sql:717-736`) — never widened.
- `/app` (auth-only layout, `routes.config.ts:80-83`) — already the personal
  shell.
- `bank_groups` and a personal topic linked from an org question — both links stay
  as they are under this decision; the rule for each is #1777.
- Manual `created_by` query sites — #1710's remainder.

## 7. Non-goals

- Moving content between organizations.
- A per-org persona or a role that grants personal content.
- A manager personal plan.
- A member-initiated leave (no such path exists; `organization-member.service.ts:282-284`
  refuses self-removal).
- Persisting the scope choice across browsers (a server field).
- The cross-scope link rules (`bank_groups`, personal topic on an org question) —
  those are #1777.

## 8. References

- #1711 — the filed repro and options.
- #1777 — cross-scope links on personal content.
- Design: `docs/plans/1711-personal-scope-design.md`.
- ADR-0015 §5.5, §6.3, §7.1; D35. ADR-0007.
- `docs/plans/role-authority-plan.md` deferral row 14 (#1508).
- Code: `packages/server/src/lib/authz.ts`,
  `packages/server/src/lib/active-org-cookie.ts`,
  `packages/server/src/lib/with-auth.ts`,
  `apps/web/src/hooks/use-orgs.ts`,
  `apps/web/src/lib/dashboard-home.ts`.
