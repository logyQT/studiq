# Design — #1711 personal scope for a member (option 1)

- **Status:** implementation-ready; the product decision is settled (ADR-0019).
- **Decision:** option 1 (personal workspace entry), switch shape A, the
  `active_scope=personal` cookie, and no personal entry for a manager.
- **Line numbers** are from `main` at `c0968bb54`. They identify the site; a
  writer checks the line before editing.

## 1. The change in one paragraph

A member gains a **Personal** entry in the org switcher. The entry posts
`{ scope: 'personal' }` to the existing switch route, which clears
`active_org_id` and writes a second cookie `active_scope=personal`.
`GET /api/v1/me/orgs` answers the active scope as a positive value
(`'org' | 'personal' | 'unset'`), so the client stops treating "memberships,
no active org" as a wait. `areaGateState` and `resolveLandingArea` resolve a
chosen personal scope instead of blocking on a skeleton, and the first-org
auto-select runs only while the scope is `unset`. Inside this change the `own`
scope gains an `organization_id IS NULL` conjunct when no org is active, so a
personal read and write stay in the caller's own NULL-org rows (#1710's
cross-scope write). A manager keeps org-only access: no entry, and the API
refuses the personal branch.

## 2. Ordered implementation steps

### Step 1 — the shared scope type

**`packages/authz/src/lib/request-context.ts:1-29`** — add after the
`RequestContext` interface:

```ts
/** Which workspace the caller's last request named. `unset` is first-run. */
export type ActiveScope = 'org' | 'personal' | 'unset';
```

**`packages/authz/src/index.ts:77`** — re-export it with `RequestContext`:
`export type { ActiveScope, RequestContext } from './lib/request-context';`

One declaration, so the server payload and the client gates cannot drift.

### Step 2 — the `own` conjunct at no-org (ships here, not in #1710)

The conjunct rides on the filter object, so one read helper applies it.

**`packages/server/src/lib/postgrest.ts:8-15`** — add `is` to
`FilterableBuilder<T>`, beside `eq`:

```ts
is(column: string, value: boolean | null): T;
```

(`FilterableBuilderWithExtra` at `:17-21` then inherits it; delete its own
`is` line at `:19`, because a redeclaration invites the two to drift.)

**`packages/server/src/lib/query-list.ts:24-28`** — add to `AccessFilter`:

```ts
organization_id_null?: true;
```

**`packages/server/src/lib/query-list.ts:42`** — apply it after the
`organization_id` line:

```ts
if (filter.organization_id_null) filtered = filtered.is('organization_id', null);
```

**`packages/server/src/lib/authz.ts:91-97`** — add `organization_id_null?: true`
to `QueryFilter`. **`:373-378`** — add the same field to
`AccessibleFilterResult`.

**`packages/server/src/lib/authz.ts:116-119`** — the `own` branch of
`buildQueryFilter`:

```ts
case 'own':
  return ctx.activeOrgId
    ? { created_by: ctx.userId, organization_id: ctx.activeOrgId }
    : { created_by: ctx.userId, organization_id_null: true };
```

**`packages/server/src/lib/authz.ts:465-468`** — the `own` branch of
`accessibleFilter`, same shape.

**`packages/server/src/lib/authz.ts:162-163`** — the `own` branch of `can`:

```ts
case 'own':
  return (
    resource.created_by === ctx.userId &&
    (ctx.activeOrgId == null
      ? resource.organization_id == null
      : sameOrgId(resource.organization_id, ctx.activeOrgId))
  );
```

Two halves, two reasons. The no-org half is the requirement: a personal scope
must not read or write a row that belongs to any org. The active-org half is the
same boundary from the other side: `created_by` alone does not name a tenant, so
`own` inside an org must not reach a NULL-org row either. `sameOrgId` returns
`false` for two nulls (`org-id.ts:19-22`), which is why the branch is explicit
and not one call.

**Not in this step:** the manual `.eq('created_by', …)` sites
(`stats.service.ts:91,118,287,296`, `question.service.ts:523,678,714,758`,
`flashcard.service.ts:679`, `flashcard-deck.service.ts:498`,
`question-bank.service.ts:469`, `teacher-assignment.service.ts:562,590,1225`).
They are #1710's remainder and stay untouched; see §5.

### Step 3 — the `active_scope` cookie

**`packages/server/src/lib/active-org-cookie.ts`** — extend the module. It
already owns the flags and the delete-not-`maxAge:0` lesson (`:8-25,37-44`);
reuse both.

- `:4` — `export const ACTIVE_SCOPE_COOKIE = 'active_scope';` and
  `export const PERSONAL_SCOPE = 'personal' as const;` (the `as const` is what
  makes `z.literal(PERSONAL_SCOPE)` in Step 4 type as the single literal).
- After `:35` — `setPersonalScopeCookie(res)`:
  `res.cookies.set(ACTIVE_SCOPE_COOKIE, PERSONAL_SCOPE, { ...ACTIVE_ORG_COOKIE_FLAGS, maxAge: ONE_YEAR_IN_SECONDS })`.
- After `:44` — `clearPersonalScopeCookie(res)`:
  `res.cookies.delete({ name: ACTIVE_SCOPE_COOKIE, ...ACTIVE_ORG_COOKIE_FLAGS })`.
  No `maxAge`, for the reason stated at `:38-41`.
- After `:44` — `isPersonalScopeSelected(cookies)`:
  `cookies.get(ACTIVE_SCOPE_COOKIE)?.value === PERSONAL_SCOPE`. Parameter type:
  `{ get(name: string): { value: string } | undefined }`.

Rename the flag constant only if it reads better as `TENANT_COOKIE_FLAGS`; the
name is cosmetic.

### Step 4 — the switch contract (shape A)

**`packages/server/src/controllers/org.controller.ts`**:

- `:1` — `import { AccountType, type RequestContext } from '@studiq/authz';`
- `:12-14` — replace the schema with the discriminated union:

```ts
const SwitchOrgSchema = z.union([
  z.object({ orgId: z.uuid({ error: ValidationErrorCode.INVALID_INPUT }) }),
  z.object({ scope: z.literal(PERSONAL_SCOPE) }),
]);
```

- `:19-27` — `listOrgs(ctx, personalRequested = false)`; pass the flag to the
  service.
- `:29-47` — `switchOrg` gains one branch before `verifyMembership`:

```ts
if ('scope' in parsed.data) {
  if (ctx.accountType === AccountType.MANAGER) {
    return controllerResponse.error('FORBIDDEN');
  }
  return controllerResponse.success({ scope: 'personal', orgId: null });
}
```

and the org answer becomes
`controllerResponse.success({ scope: 'org', orgId: result.data.organization_id })`.
Both answers carry both fields, so the client discriminates on `scope` alone.

**`packages/server/src/services/org.service.ts:14-85`** — `listOrgs` gains the
second parameter and answers an envelope. `:1` also imports `AccountType`
beside `Permission`:

```ts
async listOrgs(ctx, personalRequested: boolean)
```

Extract the row type as `export interface MyOrg { … }` (today the inline object
at `:16-33`) and return
`ServiceResult<{ activeScope: ActiveScope; orgs: MyOrg[] }>`.

`activeScope` is computed once, before the zero-membership early return at
`:47-50`:

```ts
const activeScope: ActiveScope =
  ctx.activeOrgId != null
    ? 'org'
    : ctx.accountType === AccountType.MANAGER
      ? 'unset'
      : personalRequested
        ? 'personal'
        : 'unset';
```

The manager clause is the "org only" rule (ADR-0007, limits `0`): even a
hand-written `active_scope=personal` never renders a personal workspace for a
manager; `unset` keeps today's auto-select. The early return becomes
`success({ activeScope, orgs: [] })`; the map at `:65-84` becomes
`success({ activeScope, orgs: memberships.map(…) })`. `isActive` stays — it
names _which_ org, `activeScope` names _which layer_; both are read.

**`packages/server/src/controllers/org.controller.ts:19-27`** — return the
service envelope unchanged.

**`apps/web/src/app/(backend)/api/v1/me/orgs/route.ts:6-10`** — read the cookie:

```ts
const personalRequested = isPersonalScopeSelected(req.cookies);
return toNextResponse(await orgController.listOrgs(ctx, personalRequested));
```

**`apps/web/src/app/(backend)/api/v1/me/orgs/switch/route.ts:8-21`** — write the
pair:

```ts
if (result.success && result.data) {
  const res = toNextResponse(result);
  if (readStringField(result.data, 'scope') === 'personal') {
    return setPersonalScopeCookie(clearActiveOrgCookie(res));
  }
  const orgId = readStringField(result.data, 'orgId');
  return orgId ? clearPersonalScopeCookie(setActiveOrgCookie(res, orgId)) : res;
}
```

The clear lives in the route, not the hook, because three callers post to this
route: `use-orgs.ts:65`, `billing/success/page.tsx:88` and
`manage/seats/page.tsx:239`. Each one must leave a consistent cookie pair.

**`apps/web/src/app/(backend)/api/v1/auth/logout/route.ts:12`** — clear both:
`clearPersonalScopeCookie(clearActiveOrgCookie(toNextResponse(response)))`.

### Step 5 — the client reads the scope

**`apps/web/src/lib/orgs.ts`** (new, ~25 lines) — one payload type, one fetcher
and one cache writer, so the two readers and the three writers of the `['orgs']`
entry cannot disagree:

```ts
export interface OrgMembership { … }        // moves from use-orgs.ts:14-32
export interface OrgsPayload {
  activeScope: ActiveScope;
  orgs: OrgMembership[];
}
export function fetchOrgs(): Promise<OrgsPayload> { … apiGet('/api/v1/me/orgs') }
export function withActiveOrg(previous, orgId): OrgsPayload | undefined { … }
```

`OrgMembership` moves here from `use-orgs.ts:14-32`; the four importers
(`use-orgs.ts`, `billing/success/page.tsx:11`, `manage/seats/page.tsx:62`, and
`checkout-mock-form`'s own `CheckoutOrg`) import it from one place.

**`apps/web/src/hooks/use-orgs.ts`**:

- `:54-59` — `useQuery<OrgsPayload>` with `queryFn: fetchOrgs`; derive
  `const orgs = data?.orgs ?? []` and `const activeScope = data?.activeScope ?? 'unset'`.
- `:34-38` — `SwitchOrgVariables` becomes a union:
  `({ orgId: string } | { scope: 'personal' }) & { navigate?: boolean }`.
- `:61-66` — post the discriminated body.
- `:67-133` — `onSuccess` reads `data?.scope`:
  - `personal`: write the cache through `withActiveOrg(previous, null)`.
  - `org`: write it through `withActiveOrg(previous, data?.orgId ?? postedOrgId)`.
  - then `invalidateAuthority(queryClient, { refetchPartitioned: false })` and
    the new `invalidateScopeContent(queryClient)` (Step 9).
  - navigation: `personal` pushes `/app` (the personal shell, no map needed);
    `org` keeps the `fetchQuery` → `resolveDashboardArea` path at `:99-121`.
- `:147-155` — the effect body becomes `if (!shouldAutoSelectFirstOrg({ … })) return;`
  with `activeScope` in the input (Step 6). `needsOnboarding` stays a separate
  early return.
- `:165-193` — return `activeScope` and
  `switchToPersonal: () => switchOrgMutation.mutate({ scope: 'personal', navigate: true })`.
  Keep `switchOrg(orgId)` unchanged, so `area-gate.tsx:133` and the switcher call
  sites do not change.

**`apps/web/src/components/checkout/checkout-mock-form.tsx:150-155`** — same
query key `['orgs']`, so read `fetchOrgs` and pass `data?.orgs` to
`resolveCheckoutOrg` (`:166-171`).

**Two more writers of the `['orgs']` entry** — `billing/success/page.tsx:80-99`
and `manage/seats/page.tsx:236-244`. Both post to the switch route directly and
then write an `OrgMembership[]` array into the cache, which the envelope breaks.
Both must write through the helper in Step 5's `lib/orgs.ts`:

```ts
export function withActiveOrg(
  previous: OrgsPayload | undefined,
  orgId: string | null,
): OrgsPayload | undefined;
```

It sets `activeScope` to `'org'` for an id and `'personal'` for `null`, and sets
`isActive` on the matching row only. `use-orgs.ts:75` uses the same helper,
so the three writers cannot disagree. Their `OrgMembership` type imports
(`billing/success/page.tsx:11`, `manage/seats/page.tsx:62`) move to
`@/lib/orgs`.

### Step 6 — the shell resolves a chosen personal scope

**`apps/web/src/lib/dashboard-home.ts`**:

- `:135-155` — `AreaGateInput` gains `activeScope: ActiveScope`.
- `:191-193` — the pending branch runs only while the scope is `unset`:

```ts
if (input.activeScope === 'unset' && input.orgsCount > 0 && input.activeOrgId === null) {
  return input.autoSelectError ? { state: 'error', source: 'auto-select' } : { state: 'pending' };
}
```

- `:204-219` — `LandingInput` gains `activeScope`.
- `:246-266` — `resolveLandingArea` answers for a chosen personal scope:

```ts
if (input.activeScope !== 'personal' && input.orgsCount > 0 && input.activeOrgId === null) {
  return null;
}
```

The permission read still gates (`:259`), and the map under `null` has
`orgId: null`, so `resolveDashboardArea` answers `/app` (`:70-74`).

- New pure predicate, next to `areaGateState`:

```ts
export function shouldAutoSelectFirstOrg(input: {
  activeScope: ActiveScope;
  orgsCount: number;
  activeOrgId: string | null;
  orgsLoading: boolean;
  autoSelectError: boolean;
  attempted: boolean;
}): boolean;
```

It returns true only when `activeScope === 'unset'`, the list is settled with at
least one membership, no org is active, no failure is latched and no attempt has
run. This is the guard that keeps the auto-select from overriding a chosen
personal scope; it lives here because it is a shell decision, and it is testable
without React.

**`apps/web/src/components/layout/area-gate.tsx:58-68`** — destructure
`activeScope` from `useOrgs()` (`:45-55`) and add it to the `areaGateState`
input.

**`apps/web/src/app/(frontend)/dashboard/page.tsx:40-54`** — destructure
`activeScope` and pass it to `resolveLandingArea`.

### Step 7 — the org switcher

**`apps/web/src/lib/personal-scope.ts`** (new, ~8 lines):

```ts
export function canChoosePersonalScope(accountType: string | undefined | null): boolean {
  return accountType !== 'manager';
}
```

Hide, do not disable: a manager can never have the workspace (ADR-0007 — no
personal plan, limits `0`), so the action will never become possible. That is the
"hide" side of the disabled-versus-hidden rule.

**`apps/web/src/components/layout/org-switcher.tsx`**:

- `:33` — also take `activeScope`, `switchToPersonal`, `accountType`.
- `:57-101` (`!activeOrg`) — this branch is now a real state, not only first run,
  so it must list the memberships or a personal member cannot return to their
  org. Render `orgs.map(org => <DropdownMenuItem key={org.id} onClick={() => switchOrg(org.id)} disabled={isSwitching}>…)`
  above the join item (same row body as `:148-182`), and make the trigger title
  `activeScope === 'personal' ? t('personal_workspace') : t('standalone')`.
  Omit the second line (`role_student`) when `orgs.length > 0`: the caller holds
  no role in the personal scope, and "Student" would be false.
- `:183-192` — add the Personal item above the separator, in the active-org
  branch:

```tsx
{
  canChoosePersonalScope(accountType) && (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className="gap-2 p-2"
        onClick={() => switchToPersonal()}
        disabled={isSwitching}
      >
        <User className="size-4" />
        <span>{t('personal_workspace')}</span>
      </DropdownMenuItem>
    </>
  );
}
```

`DropdownMenuItem` keeps it in the roving-focus order: arrow keys reach it, Enter
activates it. Do not attach the handler to a bare `div`, and do not use
`onMouseDown`.

### Step 8 — i18n

**`apps/web/src/i18n/messages/en.json:492`** and
**`apps/web/src/i18n/messages/pl.json:474`** — add one key under
`DashboardLayout`, beside `orgs_label`:

| Key                                  | en         | pl         |
| ------------------------------------ | ---------- | ---------- |
| `DashboardLayout.personal_workspace` | `Personal` | `Osobiste` |

One key, used in both the trigger and the menu item, because it names the same
destination. `__tests__/unit/i18n/messages.test.ts` fails on an uneven pair, so
both files change together.

### Step 9 — content cache on a switch

**`apps/web/src/lib/query-cache.ts`** — add `invalidateScopeContent(queryClient)`
after `invalidateAuthority` (`:23-44`), and call it from
`switchOrgMutation.onSuccess` for both directions. Mark stale, never refetch:

```ts
for (const queryKey of [
  flashcardKeys.all,
  topicKeys.all,
  questionKeys.all,
  groupKeys.all,
  assignmentKeys.all,
  studentAssignmentKeys.all,
  quizKeys.all,
  quizAttemptKeys.all,
  studentStatsKeys.all,
  searchKeys.all,
])
  void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
```

The rule and the reason:

- **Partitioned keys need nothing.** Every scope-wide list already carries the
  active org in its key: `flashcardKeys.decks.paginated/options`,
  `topicKeys.paginated/options`, `questionKeys.banks.paginated`,
  `groupKeys.list`, `teacherStatsKeys.*`, `billingKeys.*`, and the authority pair
  (`permissionKeys.org`/`entitlementKeys.org` use the literal `'personal'` for
  `null` at `query-keys.ts:80-88`). A switch changes the segment, so the old
  entry is never read under the new scope.
- **Per-id keys cannot mix.** `questionKeys.list` (`:63`) is keyed by `bankId`
  (`question-bank-detail-screen.tsx:110-125`), and `questionKeys.banks.detail` /
  `flashcardKeys.decks.detail` are keyed by a uuid. A row belongs to one scope,
  so the same id never means two different rows. No partition is added.
- **Unpartitioned aggregates must be dropped.** `flashcardKeys.practice.*` and
  `stats.*`, `studentStatsKeys.*`, `assignmentKeys.*`, `quizKeys.*` and
  `searchKeys.*` hold scope-sensitive counts and lists under a scope-free key.
  `useApiQuery` defaults to `staleTime: Infinity`, so an entry left fresh is
  served under the new scope — the #1710 stale read. They are invalidated with
  `refetchType: 'none'` for the same reason as the authority pair at
  `query-cache.ts:13-21`: a refetch now would write the new scope's data under a
  key the outgoing screen still observes. Stale means the next mount fetches.
  The user-initiated switch navigates (`/app` or the new area), so the mount
  happens immediately.

## 3. Cookie semantics

| Property                   | Value                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------- |
| Name                       | `active_scope`                                                                        |
| Value                      | the single literal `personal`; any other value is ignored                             |
| Path / SameSite / HttpOnly | `/`, `lax`, `true` — the same flags as `active_org_id` (`active-org-cookie.ts:21-25`) |
| Max-Age                    | one year (31 536 000 s), same as `active_org_id` (`:6,32`)                            |
| Written by                 | the switch route on `{ scope: 'personal' }`, together with `clearActiveOrgCookie`     |
| Cleared by                 | a switch to an org (same route, org branch), and logout (`logout/route.ts:12`)        |
| Never written              | by `GET /me/orgs`, by `withAuth`, or by any server component                          |

**Precedence and the two mixed states.**

- Verified `active_org_id` **and** `active_scope=personal`: the org wins. `withAuth`
  never reads `active_scope`; `activeOrgId` comes from the membership proof
  (`with-auth.ts:53-107`), and `listOrgs` reports `activeScope: 'org'`. The
  switch route writes the pair together, so this state appears only if a
  `Set-Cookie` was lost; the UI follows the org and is self-consistent.
- `active_scope=personal` **and** no verified org (absent, forged, or the org was
  removed): personal. `withAuth` answers `activeOrgId: null`, `listOrgs` reports
  `'personal'`, and the personal key set applies.
- Neither cookie: `'unset'` → the first-org auto-select runs. **"No cookie" is
  never the personal signal.**
- `active_scope=personal` for a manager: `listOrgs` reports `'unset'`, so the
  client auto-selects as today, and the switch API refuses the branch. The
  residual is a direct API call with a hand-written cookie: `withAuth` still
  yields `activeOrgId: null` and the caller reads only rows they created. That is
  the state a manager already has with no org, and closing it belongs to the
  account-tier work, not here.
- **Membership removal:** the stale `active_org_id` names no membership →
  `activeOrgId: null`. With `active_scope=personal` the caller lands in personal
  scope, which is correct and shows their own content. Without it the scope is
  `'unset'`, and the next org is auto-selected (or onboarding runs when none
  remains). No server hook is needed.

## 4. Tests that can fail

**Unit**

- `__tests__/unit/lib/authz.test.ts` — `buildQueryFilter` and `accessibleFilter`
  add `organization_id_null: true` at no-org; `can` refuses an org row at no-org
  and admits a NULL-org row; `can` refuses a NULL-org row inside an active org.
  The assertion at `:317-321` changes: an own filter at no-org is no longer
  `{ created_by }` alone.
- `__tests__/unit/lib/query-list.test.ts` (new) — `applyAccessFilter` calls
  `.is('organization_id', null)` for the conjunct and does not call it otherwise.
- `__tests__/unit/lib/active-org-cookie.test.ts` — `active_scope` is HttpOnly,
  `SameSite=lax`, `Path=/`, `Max-Age=31536000`; the clear keeps a past `Expires`
  and no `Max-Age` (the round-trip helper at `:8` catches the `maxAge: 0` trap).
- `__tests__/unit/controllers/org.controller.test.ts` — `{ scope: 'personal' }`
  answers `{ scope: 'personal', orgId: null }`; a manager gets `FORBIDDEN`/403; a
  body that is neither is 422; the org answer carries `scope: 'org'`.
- `__tests__/unit/api/org-switch-route.test.ts` (new, pattern:
  `organization-logo-route.test.ts:1-40` — mock `with-auth` and the controller) —
  the personal branch sets `active_scope=personal` **and** deletes
  `active_org_id`; the org branch sets the org **and** deletes `active_scope`.
- `__tests__/unit/services/org.service.test.ts` — `activeScope` is `'personal'`
  when the cookie is present and no org is active, `'unset'` with neither,
  `'org'` for a verified active org, `'unset'` for a manager; every existing
  `listOrgs` assertion reads `result.data.orgs` (rows at `:90-217`).
- `__tests__/unit/lib/dashboard-home.test.ts` — a chosen personal scope is
  `allowed`/`denied` from the map, never `pending`; the landing answers `/app`;
  an `unset` scope with memberships still waits; `shouldAutoSelectFirstOrg` is
  false for `personal`, false for `org`, true only for settled `unset`.
- `__tests__/unit/lib/personal-scope.test.ts` (new) — learner and educator get
  the entry, manager does not.
- `__tests__/unit/lib/orgs.test.ts` (new) — `withActiveOrg` flips `isActive` on
  the named row and moves `activeScope` to `'org'` for an id and `'personal'` for
  `null`.

**Integration**

- `__tests__/integration/active-org-membership.test.ts` — `MyOrgsBody` (`:49-51`)
  becomes `{ activeScope; orgs }`; the forged-cookie test at `:245-255` now
  asserts `activeScope: 'unset'` and `orgs: []`. New: a member posts
  `{ scope: 'personal' }` to the switch route, the response deletes
  `active_org_id` and sets `active_scope`, the next `GET /me/orgs` reports
  `'personal'`, and `GET /me/permissions` answers `orgId: null`.
- `__tests__/integration/personal-scope-content.test.ts` (new) — a member who
  created a bank before joining sees it with the personal cookie and not with the
  org cookie; a personal `POST /questions/banks` writes
  `organization_id = NULL`; a second user reads that bank as 404 (RLS plus the
  filter); a bank the same user created **inside** the org is refused
  (`FORBIDDEN`/404) when they update it in the personal scope — the #1710
  cross-scope write, closed by Step 2.

**End-to-end / QA**

New case `qa/cases/ONB-11.md` + `__tests__/qa/ONB/ONB-11.spec.ts` +
`__tests__/qa/profiles/ONB-11.json`, seeded by
`bun scripts/qa-tenant.ts ONB-11 --profile ONB-11 --fresh`. The filed click path:
register as a student with no org → create a bank and a question in it → accept a
manager's invite → open `Moje pytania` under the org (`0 banków`) → open the org
switcher → `Personal` → `Moje pytania` lists the bank → open it, the question
loads → switch back to the org → the bank is gone again. Run with
`NEXT_LOCALE=pl` and `NEXT_LOCALE=en`. A second leg asserts the item is absent
for a manager account. Extend the existing `SEC-09` switch check only if the
`{ scope: 'personal' }` body needs a forged-caller case; no other QA spec changes
shape.

**Mutation targets** (`bun run mutate -- --file <source> --find … --replace … --test <test> --name <exact title>`)

| Guard                            | Source                                                                                    | Test title                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `own` write filter conjunct      | `packages/server/src/lib/authz.ts:119` — delete `, organization_id_null: true`            | "produces an own filter narrowed to NULL-org rows for the personal default"       |
| `own` read filter conjunct       | `authz.ts:465-468` — delete `, organization_id_null: true`                                | "scopes an own filter to NULL-org rows when no org is active"                     |
| `can` resource conjunct          | `authz.ts:162-168` — `? resource.organization_id == null` → `? true`                      | "refuses an org row for own scope with no active org"                             |
| read helper applies the conjunct | `query-list.ts:42` — delete the `.is(…)` line                                             | "applies the NULL-org conjunct to a read query"                                   |
| personal body accepted           | `org.controller.ts:12-14` — drop the `scope` member from the union                        | "accepts a personal scope body and answers scope personal with a null orgId"      |
| manager refusal                  | `org.controller.ts` personal branch — `AccountType.MANAGER` → `AccountType.STUDENT`       | "refuses a personal switch for a manager"                                         |
| route clears the org cookie      | `me/orgs/switch/route.ts` — `clearActiveOrgCookie(res)` → `res`                           | "clears active_org_id and sets active_scope on a personal switch"                 |
| route clears the scope cookie    | `me/orgs/switch/route.ts` — drop `clearPersonalScopeCookie(…)` on the org branch          | "clears active_scope and sets active_org_id on an org switch"                     |
| `activeScope` reported           | `org.service.ts` — `'personal'` → `'unset'` in the ternary                                | "reports the personal scope when the personal cookie is set and no org is active" |
| gate resolves personal           | `dashboard-home.ts:191` — drop `input.activeScope === 'unset' &&`                         | "resolves a chosen personal scope instead of pausing the gate"                    |
| landing resolves personal        | `dashboard-home.ts:263` — drop `input.activeScope !== 'personal' &&`                      | "lands a personal-scope member on /app instead of waiting"                        |
| auto-select respects the choice  | `dashboard-home.ts` `shouldAutoSelectFirstOrg` — drop `input.activeScope === 'unset' &&`  | "selects the first org only while the scope is unset"                             |
| manager has no entry             | `apps/web/src/lib/personal-scope.ts` — `return accountType !== 'manager'` → `return true` | "withholds the personal workspace from a manager"                                 |
| cache writer keeps the scope     | `apps/web/src/lib/orgs.ts` — `activeScope: orgId ? 'org' : 'personal'` → `'org'`          | "flips the active row and the active scope together"                              |

The switcher's own rendering (the item appears/disappears) has no unit harness in
this repo; the manager leg of `ONB-11` covers it, and the predicate above is
where the decision lives.

## 5. What this change leaves alone, and why

**The personal scope is strict personal in practice.** When this design was
written, practice was on the "left alone" list below. #1785 changed that: in the
personal scope, practice reads and writes describe only the caller's NULL-org
rows. No org card is counted, served or written. The migration
`20261207110000_practice_personal_scope.sql` carries the rule.

- **`resolveScope` (`authz.ts:71-78`).** It already answers the personal set for
  any authenticated caller with no active org (D35). Widening it would widen
  authority; option 1 needs no change.
- **`withAuth`'s membership proof (`with-auth.ts:53-107`).** The cookie becomes a
  tenant only when a membership row proves it. `active_scope` is not an authority
  input, so the proof stays the only one.
- **The entitlement resolver (`entitlement.resolver.ts:256-258,307-311,405-425`).**
  Content is not entitlement-gated, personal plans already apply only outside an
  active org, and a manager holds no personal plan. No plan row, limit or
  catalogue entry changes. A member in personal scope resolves the no-org
  limits, exactly as a no-org caller does today.
- **Content RLS (`20261024124756_rls_all_public_tables.sql:717-736`).** A NULL-org
  row is already creator-only and an org row already needs the org. No policy is
  added or widened; Step 2 narrows the service filter to match RLS.
- **`/app`'s ungated layout (`app/layout.tsx:8-16`, `routes.config.ts:80-83`).**
  `/app` is auth-only and is the personal shell. It needs no new gate.
- **`bank_groups` and the personal-topic link.** A NULL-org bank's group link
  stays dead in both scopes (`group.service.ts:427-448`; `authz.ts:469-484`), and
  a personal topic linked from an org question stays visible but unreachable
  (`topic-access.ts:24-28`). The rule for each link is #1777, not this change.
- **The manual `created_by` sites (#1710).** They are listed in Step 2. The three
  helpers cover lists, detail reads and `check`; a direct count or stats query
  that filters by hand still spans scopes until #1710. This change does not hide
  that gap; it closes the shared path and names the rest.
- **Practice scope (#1785, shipped).** The practice RPCs
  (`get_due_flashcards`, `get_due_breakdown`, `count_new_cards`,
  `get_practice_state_breakdown`) take `p_personal_only`. When it is true the
  predicate is `organization_id IS NULL AND created_by = p_user_id`, so the
  personal scope counts only NULL-org rows and a NULL `p_organization_id` alone
  no longer means "any org". `getStatsAll` partitions `flashcard_practice` and
  `flashcard_review_state` by the caller's scoped card ids (card reads paged at
  1,000, id filters chunked at 100), and the student stats count only scoped
  rows. Per-card `log` and `getStatsForFlashcard` refuse a card the caller cannot
  read, and `batch` drops it, through one predicate
  (`flashcardService.loadVisible`). The student overview answers a personal
  resume deck or none. The org scope keeps its answer. `stats/weak-points` names
  only the decks and topics of the active scope; the link rules stay in #1777.
  Personal `dueToday` is closed: the dashboard
  count delegates to the practice rule, so `suspended_cards`, `suspended_decks`
  and leech rest apply (#1815).

## 6. Risks and the check for each

- **RLS vs filter drift.** The service filter gets stricter; RLS does not move.
  Check: the isolation integration test reads a NULL-org bank as a second user and
  expects 404.
- **Cache.** Unpartitioned aggregates are marked stale, not refetched; a mounted
  screen under the old scope keeps its rows until it remounts, which the switch
  navigation forces. Check: the QA leg opens `Moje pytania` after the switch and
  sees the personal count.
- **A second tab.** The cookie is shared; the other tab keeps its rendered rows
  until focus refetch or navigation, as today. `/me/orgs` has `staleTime` 5 min
  and refetches on focus. No new mechanism.
- **Plan and limits.** A member in personal scope gets the no-org limits, and a
  manager gets none — the reason for the exclusion. Check: the manager leg of
  `ONB-11`, plus the manager refusal unit test.
- **i18n.** One key in both files; the parity test catches a miss. The Polish copy
  is `Osobiste`; review it in the case run.
- **Accessibility.** The Personal item is a `DropdownMenuItem` in the existing
  menu, so roving focus and Enter both work. In personal scope the trigger stays
  a focusable `SidebarMenuButton` and now lists the orgs, so the way back is
  keyboard-reachable.
- **Stale `active_scope` after removal.** Covered in §3: personal is a correct
  landing, and without the cookie the next org is selected.
- **A lost `Set-Cookie`.** The immediate `setQueryData` flip trusts the response;
  the `['orgs']` refetch corrects it within one round trip, and `withAuth` never
  trusted the hint.
- **`GET /me/orgs` shape change.** Every reader and writer is enumerated:
  `use-orgs.ts:56,75`, `checkout-mock-form.tsx:151`,
  `billing/success/page.tsx:91`, `manage/seats/page.tsx:240`,
  `active-org-membership.test.ts:49-51`, `organization-create.test.ts:169`, and
  the QA specs that read the array (`ONB-01`, `ONB-08`, `ONB-10`, `MGR-INV-02`,
  `MGR-INV-04`, `MGR-MEM-04`). A reader that is missed fails at runtime, so the
  writer greps `me/orgs` and `\['orgs'\]` before the PR.

## 7. PR size and process

- **Reviewable lines: ≈ 260** (product code only; tests, the QA case, Markdown
  and the message JSON are excluded by `scripts/pr-triage.ts`). Under the 400-line
  budget, so no `size:exception`.
- **Report-only with two reviewers.** This change adds an API contract — a new
  request shape and a new response envelope on an existing endpoint — so the
  implementer does not self-merge. Two reviewers read the claim table; the QA
  worker runs `ONB-11` in both locales before any merge.
- Gates on the head: `bun run typecheck:all`, `bun run lint`, `bun run knip`,
  `bun run review:static`, `bun run test:unit`, the two integration files, and
  the mutation table in §4 run green.
