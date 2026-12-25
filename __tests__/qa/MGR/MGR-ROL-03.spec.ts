import { PERMISSIONS } from '@studiq/authz';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { asJson, json } from '#test/helpers/json';
import { loadTenant, loginAs, type QaRole, type QaTenant } from '#test/qa/fixtures/tenant';
import { FIXTURE_EXPLANATION } from '#test/helpers/question-text';

/**
 * MGR-ROL-03 — the closed-catalog role permission editor (`/manage/roles` → „Uprawnienia roli”).
 *
 * Prerequisite (reconciled with the tenant seeder): an **existing custom role** with
 * one member. The legacy manual seed (`manager@dev.local`, password `pass`) is never
 * used; the case's own tenant provides the manager (admin), the custom role, the
 * custom-role user and the content the scopes are checked against.
 *
 * Tenant: `__tests__/qa/profiles/MGR-ROL-03.json` declares `{ profile: "content", plan:
 * "hub" }`, so the suite seeds one organization with its admin (`manager`), teacher,
 * member (`student`) and default group **before Playwright starts**:
 *
 *   bun scripts/qa-tenant.ts --all --run <suffix>
 *   bun scripts/qa-tenant.ts MGR-ROL-03 --fresh
 *
 * `--plan hub` puts *this tenant's own* organization on Hub through
 * `change_org_plan()`. The plan is no longer the permission gate (2a-2: role writes
 * need `org.role.manage`, which the Admin role holds on every plan); the tenant stays
 * on Hub because the case's own seed does. This is tenant-local — the plan catalog,
 * feature flags and every other org are untouched.
 *
 * The spec then provisions the case's own prerequisite **through the product API**:
 * it creates the `content-reader` custom role, clears it through the editor, creates
 * the three content families that make the scopes distinguishable — `own` by the
 * custom-role member, `group` shared with the tenant's default group, `org` at
 * organization level — and finally grants the role to the member. Nothing is written
 * through the service role.
 *
 * The editor renders the **closed catalog** (ADR-0015 §4.1, §9), not a hardcoded
 * subset: 44 rows in 10 sections, with each row's scope options limited to that key's
 * `allowed_scopes`. Saving sends one entry per catalog key — ticked rows carry the
 * chosen scope, unticked rows `null` — so a save can never delete a permission the
 * editor does not render. A reset is therefore "untick every row", not an empty
 * payload.
 *
 * Acceptance points:
 * 1. „Uprawnienia roli” opens the editor with the ten catalog sections and 44 rows;
 *    the five content sections (Fiszki, Talie, Tematy, Banki pytań, Pytania) carry
 *    the scopes their key allows — three for a read, two (Własne / Organizacja) for
 *    a write, because a content write cannot hold „Grupa” (#961). Each save carries
 *    the complete catalog.
 * 2. „Zapisz uprawnienia” shows the toast „Uprawnienia zaktualizowane”, closes the
 *    dialog and persists exactly the chosen content scopes: 20 at „Własne”, the five
 *    reads at „Grupa”, 20 at „Organizacja”. Reopening the editor shows them
 *    pre-selected. The role's entitlement profile („Profil uprawnień”) is part of the
 *    same dialog and round-trips as `none` for this custom role.
 * 3. A user holding that role sees content according to the scope, for every section:
 *    „Własne” → only their own rows, „Grupa” → their own + group-linked rows,
 *    „Organizacja” → every row of the organization. This is checked for all five
 *    sections on the API the pages call and on the user's own content pages.
 * 4. Changing the scope replaces the previous one (own → group → organization), so the
 *    saved permissions are live, not a one-off snapshot.
 * 5. A changed draft warns before it is lost (#1820): the back control, a reload, a
 *    failed save, the Back button, the „g h” shortcut and logout.
 *
 * Walk (2026-12-25, fix/1820-role-permissions-page @ 405b7be33): on a role page with a
 * changed draft, „Wyloguj się” opens „Wyjść bez zapisywania?” before any logout request;
 * „Zostań” keeps the draft and the session (Save is still enabled and
 * `/api/v1/me/orgs` answers 200), and „Wyjdź” posts the logout and lands on `/login`
 * with no browser `beforeunload` prompt. An unchanged role page logs out without the app
 * dialog and lands on `/login` with no browser prompt. Reload raises the browser prompt
 * only while the draft is changed; the back control, failed save, Back and „g h” hold
 * the page until „Wyjdź”.
 *
 * Mutation (proves this spec can fail):
 * A. `user-menu-content.tsx` `guardedLeave(() => void handleLogout(user?.id ?? null))`
 *    → `void handleLogout(user?.id ?? null)` (logout leaves without the guard): dirty
 *    logout skips the
 *    app dialog; the spec fails at `warning.getByRole('button', { name: 'Zostań'
 *    }).click()` with `TimeoutError: locator.click: Timeout 4000ms exceeded. waiting for
 *    getByRole('dialog', { name: 'Wyjść bez zapisywania?' }).getByRole('button', {
 *    name: 'Zostań' })`. Result: KILLED.
 * B. `user-menu-content.tsx` both `leaveDocument('/login')` calls →
 *    `window.location.href = '/login'` (import dropped): dirty logout „Wyjdź” fires a
 *    `beforeunload` prompt; the spec fails at `expect(logoutDialogs, 'dirty logout
 *    Leave fires no browser prompt').toEqual([])` with `dirty logout Leave fires no
 *    browser prompt` and received `[ "beforeunload" ]`. Result: KILLED.
 */

const CASE = 'MGR-ROL-03';

const ROLE_NAME = 'content-reader';
const ROLE_DESCRIPTION = 'Custom role for MGR-ROL-03';

/** Polish copy of `ManageRolesPage` (the case is written against the Polish UI). */
const TOAST_SAVED = 'Uprawnienia zaktualizowane';
const SAVE_LABEL = 'Zapisz uprawnienia';
const CANCEL_LABEL = 'Anuluj';

type Scope = 'own' | 'group' | 'organization';

/** The three content families, keyed by the scope they are visible in. */
type ContentScope = 'own' | 'group' | 'org';

const SECTIONS = [
  { key: 'flashcard', title: 'Fiszki' },
  { key: 'deck', title: 'Talie' },
  { key: 'topic', title: 'Tematy' },
  { key: 'question_bank', title: 'Banki pytań' },
  { key: 'question', title: 'Pytania' },
] as const;

const ACTIONS = ['read', 'create', 'update', 'delete'] as const;

/**
 * The closed catalog the editor renders (ADR-0015 §4.1): one row per key, grouped
 * into ten sections. The arithmetic behind the counts is the catalog itself —
 * 102 radios = 23 keys at all three scopes (69) + the eleven banned content
 * writes at own and organization only (22) + `group.invite` at group and
 * organization (2) + the nine `org.*` keys at organization only (9). The 11
 * content-write `Grupa` radios are gone (#961).
 */
const CATALOG_KEYS = Object.keys(PERMISSIONS);
const CATALOG_ROWS = 44;
const CATALOG_RADIOS = 102;
const CATALOG_SECTIONS = [
  'Fiszki',
  'Talie',
  'Tematy',
  'Pytania',
  'Banki pytań',
  'Testy',
  'Kartkówki',
  'Statystyki',
  'Grupy',
  'Organizacja',
] as const;

/**
 * The three scope words the editor renders, with the scope each one selects. The
 * last one is also a section heading, so it is never asserted by text alone.
 */
const SCOPE_LABELS: Record<string, Scope> = {
  Własne: 'own',
  Grupa: 'group',
  Organizacja: 'organization',
};

/** How many catalog keys allow a scope — the number of radios that render its label. */
function scopeRadioCount(scope: Scope): number {
  return Object.values(PERMISSIONS).filter((definition) => definition.allowedScopes.includes(scope))
    .length;
}

/** Content names, one per scope family, so the UI can be asserted by name. */
const CONTENT_NAMES = {
  deck: { own: 'deck-own', group: 'deck-group', org: 'deck-org' },
  topic: { own: 'topic-own', group: 'topic-group', org: 'topic-org' },
  bank: { own: 'bank-own', group: 'bank-group', org: 'bank-org' },
} as const;

interface ContentRow {
  id: string;
  name: string;
}

interface CardRow {
  id: string;
}

interface QuestionRow {
  id: string;
}

/** The content the three scopes are checked against, as created by this run. */
interface CaseContent {
  decks: Record<ContentScope, ContentRow>;
  topics: Record<ContentScope, ContentRow>;
  banks: Record<ContentScope, ContentRow>;
  cards: Record<ContentScope, CardRow>;
  questions: Record<ContentScope, QuestionRow>;
}

/** The seeded tenant plus the state this spec provisioned through the API. */
interface CaseContext {
  tenant: QaTenant;
  content: CaseContent;
  roleId: string;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  expect(response.status(), `GET ${url}`).toBe(200);
  const body = await json<ApiEnvelope<T>>(response);
  expect(body.success, `GET ${url} success`).toBe(true);
  return body.data;
}

async function postJson<T>(page: Page, url: string, data: unknown): Promise<T> {
  const response = await page.request.post(url, { data });
  expect(response.status(), `POST ${url} → ${await response.text()}`).toBe(201);
  const body = await json<ApiEnvelope<T>>(response);
  expect(body.success, `POST ${url} success`).toBe(true);
  return body.data;
}

async function putJson<T>(page: Page, url: string, data: unknown): Promise<T> {
  const response = await page.request.put(url, { data });
  expect(response.status(), `PUT ${url} → ${await response.text()}`).toBe(200);
  const body = await json<ApiEnvelope<T>>(response);
  expect(body.success, `PUT ${url} success`).toBe(true);
  return body.data;
}

/**
 * Delete the tenant's content through the product API, so a repeated run on the same
 * seeded tenant starts from an empty organization instead of inheriting the previous
 * run's rows. Cards/questions go first, then their decks/banks, then the topics.
 *
 * A question can only be deleted by its creator, so a row the admin is refused is
 * removed by the member account instead (both calls are the product's own DELETE).
 */
async function resetContent(page: Page, tenant: QaTenant): Promise<void> {
  for (const path of [
    '/api/v1/questions',
    '/api/v1/flashcards',
    '/api/v1/flashcards/decks',
    '/api/v1/questions/banks',
    '/api/v1/topics',
  ]) {
    const ownedByMember: string[] = [];
    for (const row of await listRows(page, path)) {
      const url = `${path}/${row.id}`;
      const response = await page.request.delete(url);
      if (response.status() === 403) {
        ownedByMember.push(url);
        continue;
      }
      expect(response.status(), `DELETE ${url}`).toBe(200);
    }
    if (ownedByMember.length === 0) continue;

    await signInAs(page, tenant, 'student', /\/app(\/|$)/);
    for (const url of ownedByMember) {
      const response = await page.request.delete(url);
      expect(response.status(), `DELETE ${url} (as the member who created it)`).toBe(200);
    }
    await signInAs(page, tenant, 'manager', /\/manage$/);
  }
}

/**
 * The case's prerequisite: the custom role exists before the editor is opened.
 * Grants are cleared through the editor itself (a repeated run on the same seeded
 * tenant can still carry the previous run's rows), because the write endpoint now
 * takes the complete catalog and an empty payload would be rejected.
 */
async function ensureCustomRole(page: Page): Promise<string> {
  const roles = await getJson<Array<{ id: string; name: string; isSystem: boolean }>>(
    page,
    '/api/v1/organization/roles',
  );
  const existing = roles.find((role) => !role.isSystem && role.name === ROLE_NAME);
  if (existing) return existing.id;

  const role = await postJson<{ id: string }>(page, '/api/v1/organization/roles', {
    name: ROLE_NAME,
    description: ROLE_DESCRIPTION,
  });
  return role.id;
}

/** The id of one of the tenant org's system roles (`admin`, `teacher`, `member`). */
async function orgRoleId(page: Page, name: string): Promise<string> {
  const roles = await getJson<Array<{ id: string; name: string }>>(
    page,
    '/api/v1/organization/roles',
  );
  const role = roles.find((candidate) => candidate.name === name);
  if (!role) throw new Error(`tenant org has no ${name} role`);
  return role.id;
}

/** Give the tenant's member (the student account) an org role. */
async function setMemberRole(page: Page, tenant: QaTenant, roleId: string): Promise<void> {
  const reader = tenant.users.student;
  if (!reader) throw new Error(`tenant ${tenant.case} has no seeded student user`);
  await putJson(page, '/api/v1/organization/members', {
    targetUserId: reader.id,
    newOrgRoleId: roleId,
  });
}

/**
 * Create the three content families that make the three scopes distinguishable,
 * through the product API:
 *
 * - `own`   — created by the custom-role member,
 * - `group` — created by the admin and shared with the tenant's default group,
 * - `org`   — created by the admin, in the org, not shared with any group.
 *
 * Group scope must therefore yield own + group, organization scope all three, and
 * own scope only the first. Everything stays inside the tenant's own organization.
 */
async function createContent(page: Page, tenant: QaTenant): Promise<CaseContent> {
  const groupId = tenant.group?.id;
  if (!groupId) throw new Error(`tenant ${tenant.case}: the content profile seeds no group`);

  const createCard = (deckId: string, scope: ContentScope): Promise<CardRow> =>
    postJson<CardRow>(page, '/api/v1/flashcards', {
      deckId,
      front: `${CONTENT_NAMES.deck[scope]}-front`,
      back: `${CONTENT_NAMES.deck[scope]}-back`,
    });
  const createQuestion = (bankId: string, scope: ContentScope): Promise<QuestionRow> =>
    postJson<QuestionRow>(page, '/api/v1/questions', {
      bankId,
      type: 'mcq',
      explanation: FIXTURE_EXPLANATION,
      content: `${CONTENT_NAMES.bank[scope]}-question`,
      answers: [
        { content: 'correct', isCorrect: true },
        { content: 'wrong', isCorrect: false },
      ],
    });

  // `own` — the member creates their own deck/topic/bank and one row in each, while
  // still holding the default `member` role (a role without grants cannot create).
  await signInAs(page, tenant, 'student', /\/app(\/|$)/);
  const ownDeck = await postJson<ContentRow>(page, '/api/v1/flashcards/decks', {
    name: CONTENT_NAMES.deck.own,
    visibility: 'personal',
  });
  const ownTopic = await postJson<ContentRow>(page, '/api/v1/topics', {
    name: CONTENT_NAMES.topic.own,
    visibility: 'personal',
  });
  const ownBank = await postJson<ContentRow>(page, '/api/v1/questions/banks', {
    name: CONTENT_NAMES.bank.own,
    visibility: 'personal',
  });
  const ownCard = await createCard(ownDeck.id, 'own');
  const ownQuestion = await createQuestion(ownBank.id, 'own');

  // `group` and `org` — the admin creates both; only the `group` rows are shared
  // with the tenant's default group.
  await signInAs(page, tenant, 'manager', /\/manage$/);
  const groupDeck = await postJson<ContentRow>(page, '/api/v1/flashcards/decks', {
    name: CONTENT_NAMES.deck.group,
    visibility: 'group',
    groupIds: [groupId],
  });
  const orgDeck = await postJson<ContentRow>(page, '/api/v1/flashcards/decks', {
    name: CONTENT_NAMES.deck.org,
    visibility: 'personal',
  });
  const groupTopic = await postJson<ContentRow>(page, '/api/v1/topics', {
    name: CONTENT_NAMES.topic.group,
    visibility: 'group',
    groupIds: [groupId],
  });
  const orgTopic = await postJson<ContentRow>(page, '/api/v1/topics', {
    name: CONTENT_NAMES.topic.org,
    visibility: 'personal',
  });
  const groupBank = await postJson<ContentRow>(page, '/api/v1/questions/banks', {
    name: CONTENT_NAMES.bank.group,
    visibility: 'group',
    groupIds: [groupId],
  });
  const orgBank = await postJson<ContentRow>(page, '/api/v1/questions/banks', {
    name: CONTENT_NAMES.bank.org,
    visibility: 'personal',
  });
  const groupCard = await createCard(groupDeck.id, 'group');
  const orgCard = await createCard(orgDeck.id, 'org');
  const groupQuestion = await createQuestion(groupBank.id, 'group');
  const orgQuestion = await createQuestion(orgBank.id, 'org');

  return {
    decks: {
      own: { id: ownDeck.id, name: ownDeck.name },
      group: { id: groupDeck.id, name: groupDeck.name },
      org: { id: orgDeck.id, name: orgDeck.name },
    },
    topics: {
      own: { id: ownTopic.id, name: ownTopic.name },
      group: { id: groupTopic.id, name: groupTopic.name },
      org: { id: orgTopic.id, name: orgTopic.name },
    },
    banks: {
      own: { id: ownBank.id, name: ownBank.name },
      group: { id: groupBank.id, name: groupBank.name },
      org: { id: orgBank.id, name: orgBank.name },
    },
    cards: {
      own: { id: ownCard.id },
      group: { id: groupCard.id },
      org: { id: orgCard.id },
    },
    questions: {
      own: { id: ownQuestion.id },
      group: { id: groupQuestion.id },
      org: { id: orgQuestion.id },
    },
  };
}
/** Rows of a tenant scope: own → 1, group → 2 (own + group), organization → 3. */
function visibleFor<T>(rows: Record<ContentScope, T>, scope: Scope): T[] {
  if (scope === 'own') return [rows.own];
  if (scope === 'group') return [rows.own, rows.group];
  return [rows.own, rows.group, rows.org];
}

/**
 * Real login through the API, then boot the app with the locale the case's copy is
 * written in and the tenant's organization active. Logs the previous user out first
 * so the manager ↔ custom-role user switch is a real session switch.
 */
async function signInAs(
  page: Page,
  tenant: QaTenant,
  role: QaRole,
  waitFor: RegExp,
): Promise<void> {
  await page.request.post('/api/v1/auth/logout');
  await loginAs(page, tenant, role, { locale: 'pl', waitFor });
}

interface ListRow {
  id: string;
  [key: string]: unknown;
}

interface ListBody {
  success: boolean;
  data: { items?: ListRow[] } | ListRow[];
}

/** Fetch a list endpoint as the signed-in user and return its rows. */
async function listRows(page: Page, path: string): Promise<ListRow[]> {
  const response = await page.request.get(path);
  expect(response.status(), `GET ${path}`).toBe(200);
  const body = await json<ListBody>(response);
  expect(body.success, `GET ${path} success`).toBe(true);
  return Array.isArray(body.data) ? body.data : (body.data.items ?? []);
}

async function listIds(page: Page, path: string): Promise<string[]> {
  return (await listRows(page, path)).map((row) => row.id).toSorted();
}

interface RolePermission {
  permissionName: string;
  scope: string;
}

async function readRoleDetail(
  page: Page,
  roleId: string,
): Promise<{ permissions: RolePermission[]; entitlementProfile: string }> {
  const response = await page.request.get(`/api/v1/organization/roles/${roleId}`);
  expect(response.status(), `GET /api/v1/organization/roles/${roleId}`).toBe(200);
  const body = await json<{
    success: boolean;
    data: { permissions: RolePermission[]; entitlementProfile: string };
  }>(response);
  expect(body.success, 'role detail success').toBe(true);
  return { permissions: body.data.permissions, entitlementProfile: body.data.entitlementProfile };
}

async function readRolePermissions(page: Page, roleId: string): Promise<RolePermission[]> {
  return (await readRoleDetail(page, roleId)).permissions;
}

/** Open a row's action menu, then „Uprawnienia” (#1804: one trigger per row). */
async function openPermissionEditor(page: Page, roleName: string) {
  await page.getByRole('button', { name: `Więcej akcji: ${roleName}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Uprawnienia', exact: true }).click();
  // #1820: the matrix is the body of the role's own page, not a dialog.
  await page.waitForURL(/\/manage\/roles\/[0-9a-f-]{36}$/);
  const editor = page.locator('main');
  await expect(
    editor.getByRole('heading', { name: `Edytuj uprawnienia: ${roleName}` }),
  ).toBeVisible();
  return editor;
}

/** Every ticked row back to „not granted” — the editor's reset is unticking, not an empty payload. */
async function clearAllGrants(dialog: Locator) {
  const ticked = dialog.locator('input[data-perm-toggle="true"]:checked');
  while ((await ticked.count()) > 0) await ticked.first().uncheck();
  await expect(dialog.locator('input[data-perm-toggle="true"]:checked')).toHaveCount(0);
}

/**
 * Tick the five content sections at one scope. „Grupa” grants the five reads only:
 * a content write cannot hold it (#961), so the write rows are cleared instead.
 */
async function setContentSections(dialog: Locator, scope: Scope) {
  for (const section of SECTIONS) {
    for (const action of ACTIONS) {
      const name = `${section.key}.${action}`;
      const toggle = dialog.locator(`input[data-perm-toggle="true"][name="${name}"]`);
      if (scope === 'group' && action !== 'read') {
        if (await toggle.isChecked()) await toggle.uncheck();
        continue;
      }
      await toggle.check();
      await dialog
        .locator(`input[data-perm-radio="true"][name="${name}"][value="${scope}"]`)
        .check();
    }
  }
  await expect(dialog.locator('input[data-perm-radio="true"]:checked')).toHaveCount(
    tickedFor(scope),
  );
}

/** The content actions one scope pass grants: the five reads at group, every action otherwise. */
function actionsFor(scope: Scope): readonly (typeof ACTIONS)[number][] {
  return scope === 'group' ? ['read'] : ACTIONS;
}

/** The content grants one scope pass saves: 20 own, the five reads at group, 20 organization. */
function tickedFor(scope: Scope): number {
  return SECTIONS.length * actionsFor(scope).length;
}

/** The complete permission payload one save must send: one entry per catalog key. */
interface SaveBody {
  permissions: { permissionName: string; scope: string | null }[];
}

/**
 * A full manager round: sign in, open the role editor, set the five content sections
 * to `scope`, save, assert the toast + the complete payload + persistence + readback.
 */
async function saveRoleScope(page: Page, context: CaseContext, scope: Scope): Promise<void> {
  await signInAs(page, context.tenant, 'manager', /\/manage$/);

  // Enter the page the way a manager does: dashboard → „Role” in the sidebar.
  await page.locator('a[href="/manage/roles"]').first().click();
  await expect(page).toHaveURL(/\/manage\/roles$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Role' })).toBeVisible();

  const row = page.getByRole('row', { name: new RegExp(ROLE_NAME) });
  await expect(row).toHaveCount(1);

  const dialog = await openPermissionEditor(page, ROLE_NAME);

  // The editor renders the closed catalog: ten sections, 44 rows, one scope option
  // per key's `allowed_scopes` (102 radios in total).
  await expect(dialog.locator('[data-perm-row]')).toHaveCount(CATALOG_ROWS);
  await expect(dialog.locator('input[data-perm-radio="true"]')).toHaveCount(CATALOG_RADIOS);
  for (const title of CATALOG_SECTIONS) {
    // By role, not text: „Organizacja” is the last section heading **and** a scope
    // label, so a text match resolves to 45 elements (strict-mode violation).
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
  for (const [label, labelScope] of Object.entries(SCOPE_LABELS)) {
    // A scope radio is named by its own label, so this counts the radios that render
    // the word; `.first()` would let a duplicate hide one that failed to render.
    await expect(dialog.getByRole('radio', { name: label, exact: true })).toHaveCount(
      scopeRadioCount(labelScope),
    );
  }

  await setContentSections(dialog, scope);

  const saveRequest = page.waitForRequest(
    (request) =>
      request.method() === 'PUT' &&
      new URL(request.url()).pathname ===
        `/api/v1/organization/roles/${context.roleId}/permissions`,
  );
  await dialog.getByRole('button', { name: SAVE_LABEL }).click();

  // The payload is the whole catalog, not just the 20 ticked rows (D24).
  const body = asJson<SaveBody>((await saveRequest).postDataJSON());
  expect(body.permissions, 'complete catalog payload').toHaveLength(CATALOG_ROWS);
  expect(new Set(body.permissions.map((entry) => entry.permissionName))).toEqual(
    new Set(CATALOG_KEYS),
  );
  expect(body.permissions.filter((entry) => entry.scope !== null)).toHaveLength(tickedFor(scope));

  // Step 3: toast „Uprawnienia zaktualizowane”, back on the list, which reloads.
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: TOAST_SAVED }),
    'save toast',
  ).toBeVisible();
  await expect(page).toHaveURL(/\/manage\/roles$/);
  await expect(row.getByText(`${tickedFor(scope)} uprawnień`)).toBeVisible();

  // The write persisted exactly the chosen scopes, not a subset or a stale merge.
  const permissions = await readRolePermissions(page, context.roleId);
  expect(permissions).toHaveLength(tickedFor(scope));
  for (const permission of permissions) {
    expect(permission.scope, `${permission.permissionName} scope`).toBe(scope);
  }
  expect(new Set(permissions.map((permission) => permission.permissionName)).size).toBe(
    tickedFor(scope),
  );

  // Reopening the editor renders the saved scopes pre-selected.
  const reopened = await openPermissionEditor(page, ROLE_NAME);
  for (const section of SECTIONS) {
    for (const action of actionsFor(scope)) {
      await expect(
        reopened.locator(`input[name="${section.key}.${action}"][value="${scope}"]`),
        `${section.key}.${action} pre-selected ${scope}`,
      ).toBeChecked();
    }
  }
  await expect(reopened.locator('input[data-perm-radio="true"]:checked')).toHaveCount(
    tickedFor(scope),
  );
  await reopened.getByRole('link', { name: CANCEL_LABEL }).click();
  await expect(page).toHaveURL(/\/manage\/roles$/);
}

/** A visible text match: the cards render both a mobile and a desktop copy. */
function visibleText(page: Page, text: string) {
  return page.getByText(text, { exact: true }).filter({ visible: true });
}

/**
 * Step 4: sign in as the holder of the custom role and assert the content that user
 * may see, on the API the pages call and on the user's content pages.
 */
async function expectReaderContent(page: Page, context: CaseContext, scope: Scope): Promise<void> {
  await signInAs(page, context.tenant, 'student', /\/app(\/|$)/);

  const expectedDecks = visibleFor(context.content.decks, scope);
  const expectedCards = visibleFor(context.content.cards, scope);
  const expectedTopics = visibleFor(context.content.topics, scope);
  const expectedBanks = visibleFor(context.content.banks, scope);
  const expectedQuestions = visibleFor(context.content.questions, scope);

  // „Własne” → only own; „Grupa” → own + group; „Organizacja” → all org content.
  expect(await listIds(page, '/api/v1/flashcards/decks'), 'decks').toEqual(
    expectedDecks.map((row) => row.id).toSorted(),
  );
  expect(await listIds(page, '/api/v1/flashcards'), 'flashcards').toEqual(
    expectedCards.map((row) => row.id).toSorted(),
  );
  expect(await listIds(page, '/api/v1/topics'), 'topics').toEqual(
    expectedTopics.map((row) => row.id).toSorted(),
  );
  expect(await listIds(page, '/api/v1/questions/banks'), 'question banks').toEqual(
    expectedBanks.map((row) => row.id).toSorted(),
  );
  expect(await listIds(page, '/api/v1/questions'), 'questions').toEqual(
    expectedQuestions.map((row) => row.id).toSorted(),
  );

  // The reader's deck page renders exactly the visible decks.
  await page.goto('/app/flashcards');
  for (const deck of expectedDecks) {
    await expect(visibleText(page, deck.name), `visible deck ${deck.name}`).toHaveCount(1);
  }
  for (const deck of Object.values(context.content.decks).filter(
    (candidate) => !expectedDecks.some((expected) => expected.id === candidate.id),
  )) {
    await expect(visibleText(page, deck.name), `hidden deck ${deck.name}`).toHaveCount(0);
  }

  // The other content pages follow the same scope matrix.
  await page.goto('/app/topics');
  for (const topic of expectedTopics) {
    await expect(visibleText(page, topic.name), `visible topic ${topic.name}`).toHaveCount(1);
  }
  for (const topic of Object.values(context.content.topics).filter(
    (candidate) => !expectedTopics.some((expected) => expected.id === candidate.id),
  )) {
    await expect(visibleText(page, topic.name), `hidden topic ${topic.name}`).toHaveCount(0);
  }

  await page.goto('/app/questions');
  for (const bank of expectedBanks) {
    await expect(visibleText(page, bank.name), `visible bank ${bank.name}`).toHaveCount(1);
  }
  for (const bank of Object.values(context.content.banks).filter(
    (candidate) => !expectedBanks.some((expected) => expected.id === candidate.id),
  )) {
    await expect(visibleText(page, bank.name), `hidden bank ${bank.name}`).toHaveCount(0);
  }
}

test.describe('@case:MGR-ROL-03 @area:MGR @prio:P2 role permission editor', () => {
  test.setTimeout(240_000);

  test('scopes saved in the role editor drive the member content access', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} needs the content tenant profile`).toBe('content');
    expect(tenant.plan, `${CASE} needs its tenant org on Hub`).toBe('hub');
    expect(tenant.org, `${CASE} needs the seeded organization`).toBeTruthy();
    expect(tenant.group, `${CASE} needs the seeded default group`).toBeTruthy();

    // --- Prerequisite: the custom role, zero grants, and the scope content --------
    // Everything below is provisioned through the product API, so a repeated run on
    // the same seeded tenant starts from the case's own prerequisite rather than
    // from the state the previous run left behind.
    await signInAs(page, tenant, 'manager', /\/manage$/);
    const roleId = await ensureCustomRole(page);
    // The default `member` role first, so the member can create (and clean up) the
    // content that is theirs before the custom role takes its grants away.
    await setMemberRole(page, tenant, await orgRoleId(page, 'member'));
    await resetContent(page, tenant);
    const content = await createContent(page, tenant);
    // The custom role's single member: the tenant's student account.
    await setMemberRole(page, tenant, roleId);

    const context: CaseContext = { tenant, content, roleId };

    // Role and content are in place; the editor opens on the tenant's own role.
    await page.goto('/manage/roles');
    await expect(page.getByRole('heading', { level: 1, name: 'Role' })).toBeVisible();

    // The prerequisite is a role with no grants. A reset is "untick every row" in
    // the editor (the API takes the complete catalog, so `{permissions: []}` is
    // rejected now); the save sends all 44 keys as `null`.
    const resetDialog = await openPermissionEditor(page, ROLE_NAME);
    await expect(resetDialog.locator('[data-perm-row]')).toHaveCount(CATALOG_ROWS);
    await clearAllGrants(resetDialog);
    const resetSave = resetDialog.getByRole('button', { name: SAVE_LABEL });
    if (await resetSave.isEnabled()) {
      const resetRequest = page.waitForRequest(
        (request) =>
          request.method() === 'PUT' &&
          new URL(request.url()).pathname === `/api/v1/organization/roles/${roleId}/permissions`,
      );
      await resetSave.click();
      const resetBody = asJson<SaveBody>((await resetRequest).postDataJSON());
      expect(resetBody.permissions, 'reset sends every catalog key').toHaveLength(CATALOG_ROWS);
      expect(resetBody.permissions.every((entry) => entry.scope === null)).toBe(true);
    } else {
      // A role that holds nothing has no change to save (#1820): leave through „Anuluj”.
      await resetDialog.getByRole('link', { name: CANCEL_LABEL }).click();
    }
    await expect(page).toHaveURL(/\/manage\/roles$/);
    expect(await readRolePermissions(page, roleId), 'a reset role holds no rows').toHaveLength(0);

    const roleRow = page.getByRole('row', { name: new RegExp(ROLE_NAME) });
    await expect(roleRow.locator('td').nth(1).getByText('Niestandardowa')).toBeVisible();
    await expect(roleRow.locator('td').nth(2)).toHaveText('1');
    await expect(roleRow.locator('td').nth(3)).toHaveText('0 uprawnień');

    // The dialog also writes the role's entitlement profile; a custom role stays on
    // the fail-closed `none` unless a manager picks another.
    expect((await readRoleDetail(page, roleId)).entitlementProfile).toBe('none');

    // „Własne” for all five sections → the member sees only their own content.
    await saveRoleScope(page, context, 'own');
    await expectReaderContent(page, context, 'own');

    // „Grupa” for all five sections → own + group content, never org-only content.
    await saveRoleScope(page, context, 'group');
    await expectReaderContent(page, context, 'group');

    // „Organizacja” for all five sections → all of the organization's content.
    await saveRoleScope(page, context, 'organization');
    await expectReaderContent(page, context, 'organization');

    expect(pageErrors, 'uncaught page errors during the walk').toEqual([]);
  });

  test('the role page opens by link, guards a changed draft and names an unknown role', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);
    await signInAs(page, tenant, 'manager', /\/manage$/);
    const roleId = await ensureCustomRole(page);

    // A deep link and a reload show the matrix at once; nothing is saved without a change.
    await page.goto(`/manage/roles/${roleId}`);
    const editor = page.locator('main');
    await expect(
      editor.getByRole('heading', { level: 1, name: `Edytuj uprawnienia: ${ROLE_NAME}` }),
    ).toBeVisible();
    await expect(editor.locator('[data-perm-row]')).toHaveCount(CATALOG_ROWS);
    await expect(editor.getByRole('button', { name: SAVE_LABEL })).toBeDisabled();
    await expect(editor.getByRole('link', { name: 'Wróć do ról' })).toBeFocused();

    // A changed draft warns before the back control leaves; „Zostań” keeps it.
    await editor.locator('input[data-perm-toggle="true"]:not(:checked)').first().check();
    await expect(editor.getByRole('button', { name: SAVE_LABEL })).toBeEnabled();
    await editor.getByRole('link', { name: 'Wróć do ról' }).click();
    const warning = page.getByRole('dialog', { name: 'Wyjść bez zapisywania?' });
    await expect(warning).toBeVisible();
    await warning.getByRole('button', { name: 'Zostań' }).click();
    await expect(warning).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/manage/roles/${roleId}$`));
    await expect(editor.getByRole('button', { name: SAVE_LABEL })).toBeEnabled();

    // A reload asks through the browser's own prompt; dismissing it keeps the draft.
    const prompt = page.waitForEvent('dialog');
    void page.evaluate(() => window.location.reload());
    const dialog = await prompt;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();

    // A failed save keeps the draft and the guard.
    const saveRoute = `**/api/v1/organization/roles/${roleId}/permissions`;
    await page.route(saveRoute, (route) => route.fulfill({ status: 500, body: '{}' }));
    await editor.getByRole('button', { name: SAVE_LABEL }).click();
    await expect(editor.getByRole('button', { name: SAVE_LABEL })).toBeEnabled();
    await editor.getByRole('link', { name: 'Wróć do ról' }).click();
    await warning.getByRole('button', { name: 'Zostań' }).click();
    await page.unroute(saveRoute);

    await editor.getByRole('link', { name: 'Wróć do ról' }).click();
    await page
      .getByRole('dialog', { name: 'Wyjść bez zapisywania?' })
      .getByRole('button', { name: 'Wyjdź' })
      .click();
    await expect(page).toHaveURL(/\/manage\/roles$/);

    // Entered from the list, so Back stays in the document. It is held, and „Zostań” keeps the
    // draft; „Wyjdź” then goes where Back was going.
    await openPermissionEditor(page, ROLE_NAME);
    await editor.locator('input[data-perm-toggle="true"]:not(:checked)').first().check();
    await page.evaluate(() => window.history.back());
    await warning.getByRole('button', { name: 'Zostań' }).click();
    await expect(page).toHaveURL(new RegExp(`/manage/roles/${roleId}$`));
    await expect(editor.getByRole('button', { name: SAVE_LABEL })).toBeEnabled();

    // A navigation made from code (here the „g h” shortcut) is held too.
    await editor.getByRole('heading', { level: 1 }).click();
    await page.keyboard.press('g');
    await page.keyboard.press('h');
    await warning.getByRole('button', { name: 'Zostań' }).click();
    await expect(page).toHaveURL(new RegExp(`/manage/roles/${roleId}$`));

    await page.evaluate(() => window.history.back());
    await warning.getByRole('button', { name: 'Wyjdź' }).click();
    await expect(page).toHaveURL(/\/manage\/roles$/);

    // An id that names no role shows the not-found card, not a broken editor.
    await page.goto('/manage/roles/00000000-0000-4000-8000-000000000000');
    await expect(page.getByRole('heading', { name: 'Nie znaleziono roli' })).toBeVisible();

    // Logout is asked before the session ends, and „Wyjdź” brings no second browser prompt.
    // The listener claims any browser prompt so Playwright cannot auto-handle it away: an
    // unclaimed `beforeunload` still reaches `/login`, which is how a leak goes unseen.
    const logoutDialogs: string[] = [];
    page.on('dialog', (browserDialog) => {
      logoutDialogs.push(browserDialog.type());
      void browserDialog.accept();
    });
    await page.goto(`/manage/roles/${roleId}`);
    await editor.locator('input[data-perm-toggle="true"]:not(:checked)').first().check();
    const logOut = async () => {
      await page.locator('[data-sidebar="footer"] button').click();
      await page.getByRole('menuitem', { name: 'Wyloguj się', exact: true }).click();
    };
    await logOut();
    await warning.getByRole('button', { name: 'Zostań' }).click();
    await expect(editor.getByRole('button', { name: SAVE_LABEL })).toBeEnabled();
    expect((await page.request.get('/api/v1/me/orgs')).status(), 'still signed in').toBe(200);
    await logOut();
    await warning.getByRole('button', { name: 'Wyjdź' }).click();
    await expect(page).toHaveURL(/\/login(\?|$)/);
    expect(logoutDialogs, 'dirty logout Leave fires no browser prompt').toEqual([]);

    // A clean logout skips the app dialog and lands on `/login` with no browser prompt.
    await signInAs(page, tenant, 'manager', /\/manage$/);
    await page.goto(`/manage/roles/${roleId}`);
    await expect(
      editor.getByRole('heading', { level: 1, name: `Edytuj uprawnienia: ${ROLE_NAME}` }),
    ).toBeVisible();
    await logOut();
    await expect(page).toHaveURL(/\/login(\?|$)/);
    expect(logoutDialogs, 'clean logout fires no browser prompt').toEqual([]);
  });
});
