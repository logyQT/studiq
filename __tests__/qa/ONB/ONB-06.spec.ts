import { request as apiRequest, type APIRequestContext, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { qaAppUrl, readQaPointer } from '#test/helpers/qa-pointer';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { qaDbNow } from '#test/helpers/db-admin';
import { resetInviteeState } from '#test/qa/fixtures/invitees';
import { expect, loadTenant, loginAs, test } from '#test/qa/fixtures/tenant';

/**
 * ONB-06 — student joins a class with an invite code. The standalone switcher
 * opens `/setup?intent=join`; the same shell renders the join form, its preview
 * and its invalid/expired-code refusals inline.
 *
 * Prerequisite (reconciled with the tenant seeder): a student with **no
 * organization** — the manual seed's „Student3” — and a fresh `member`
 * invitation for their e-mail, i.e. what MGR-INV-01 produces. The legacy manual
 * accounts (`student3@dev.local`, password `pass`) are never used.
 *
 * Tenant: the `org-limit` profile, the only seeded shape that carries accounts
 * which are **not** org members (`invitee1`, `invitee2`) next to an org with an
 * `admin` manager and its default group `G1`:
 *
 *   bun scripts/qa-tenant.ts ONB-06 --fresh
 *
 * The spec never seeds accounts, orgs or groups. What stays in the test is the
 * case's own prerequisite — the invitation — because a code is single-use and a
 * backdated one cannot live in `qa/.tenants/ONB-06.json`:
 *
 * - both `member` invitations are minted through the real product endpoint
 *   (`POST /api/v1/organization/invites`, the MGR-INV-01 request) by the seeded
 *   manager, so the inviter authority, role scope and expiry are production-shaped;
 * - the second one is backdated through the service-role client to make the
 *   „wygasły kod” path a real expired row (no API exposes `expires_at`);
 * - each **attempt** starts from the seeded state: `beforeEach` cancels the
 *   case's own pending invitations and removes its invitee memberships (through
 *   the product endpoints) before minting fresh codes, so an attempt after an
 *   interrupted one sees an org-less student and an unused code instead of a
 *   half-joined tenant.
 *
 * Nothing global is written — no settings, flags, plans or platform rows — and no
 * other case's tenant is touched.
 */

const CASE = 'ONB-06';

const TENANT = loadTenant(CASE);

function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) {
    throw new Error(
      `${CASE} fixture has no ${what}: run \`bun scripts/qa-tenant.ts ${CASE} --fresh\``,
    );
  }
  return value;
}

// The tenant is per attempt: a retry runs against a pristine tenant whose ids
// differ, so everything derived from it is resolved at the start of the attempt.
type QaAccount = { id: string; email: string; password: string };
let ORG: { id: string; name: string };
let MANAGER: QaAccount;
let STUDENT: QaAccount;
let OUTSIDER: QaAccount;

function resolveCaseAccounts(): void {
  ORG = required(TENANT.org, 'organization');
  MANAGER = required(TENANT.users.manager, 'manager (admin)');
  STUDENT = required(TENANT.users.invitee1, 'invitee1 (the org-less student)');
  OUTSIDER = required(TENANT.users.invitee2, 'invitee2 (the org-less outsider)');
}

function caseEmails(): Set<string> {
  return new Set([STUDENT.email, OUTSIDER.email]);
}

/** Polish copy quoted by the case; the default suite locale. */
const COPY = {
  joinTitle: 'Dołącz do klasy',
  setupFieldLabel: 'Kod lub link zaproszenia',
  setupNext: 'Dalej',
  submit: 'Dołącz',
  doneTitle: 'Gotowe. Miłej pracy.',
  doneButton: 'Przejdź do nauki',
  setupInvalid: 'Ten kod jest nieprawidłowy albo wygasł. Sprawdź kod i spróbuj ponownie.',
  setupAlreadyUsed: 'To zaproszenie zostało już użyte albo wygasło. Poproś o nowy link.',
  standalone: 'StudiQ',
  personal: 'Osobiste',
  spaces: 'Przestrzenie',
} as const;

const INVITES_PATH = '/api/v1/organization/invites';
const MEMBERS_PATH = '/api/v1/organization/members';

/** Supabase local defaults (the service-role JWT is the public `supabase start` demo key). */
const LOCAL_SUPABASE_URL = 'http://localhost:54421';
const LOCAL_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

interface Invite {
  id: string;
  token: string;
}

interface OrgMembership {
  id: string;
  name: string;
  orgRoleName: string;
  isActive: boolean;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

/**
 * Resolve the shared Supabase admin credentials (env → CI env → the pointer →
 * local defaults). Used only to backdate the expired invitation.
 */
function resolveSupabase(): { url: string; serviceKey: string } {
  return {
    url:
      process.env.QA_SUPABASE_URL ??
      process.env.NEXT_PUBLIC_SUPABASE_URL ??
      readQaPointer()?.supabaseUrl ??
      LOCAL_SUPABASE_URL,
    serviceKey:
      process.env.QA_SUPABASE_SERVICE_ROLE_KEY ??
      process.env.SUPABASE_SERVICE_ROLE_KEY ??
      LOCAL_SERVICE_ROLE_KEY,
  };
}

/** A manager API context with the tenant org active, so roles/invites are org-scoped. */
async function managerApi(): Promise<APIRequestContext> {
  const api = await apiRequest.newContext({ baseURL: qaAppUrl() });
  const login = await api.post('/api/v1/auth/login', {
    data: { email: MANAGER.email, password: MANAGER.password },
  });
  expect(login.status(), `manager login (${MANAGER.email})`).toBe(200);
  const switched = await api.post('/api/v1/me/orgs/switch', { data: { orgId: ORG.id } });
  expect([200, 204], 'activate the tenant org').toContain(switched.status());
  return api;
}

/** The org's `member` role id — the role MGR-INV-01 grants. */
async function memberRoleId(api: APIRequestContext): Promise<string> {
  const response = await api.get('/api/v1/organization/roles');
  expect(response.status(), 'GET /api/v1/organization/roles').toBe(200);
  const body = await json<ApiEnvelope<Array<{ id: string; name: string }>>>(response);
  const role = body.data.find((candidate) => candidate.name === 'member');
  if (!role) throw new Error(`tenant ${CASE}: the org has no "member" role`);
  return role.id;
}

/** Mint one live invitation through the real MGR-INV-01 endpoint. */
async function mintInvite(
  api: APIRequestContext,
  email: string,
  targetOrgRoleId: string,
): Promise<Invite> {
  const created = await api.post(INVITES_PATH, {
    data: { email, targetOrgRoleId, organizationId: ORG.id, locale: 'pl' },
  });
  expect(created.status(), `POST ${INVITES_PATH}`).toBe(201);
  const body = await json<
    ApiEnvelope<{
      invitationId: string;
      inviteCode: string;
    }>
  >(created);
  expect(body.success).toBe(true);
  expect(body.data.inviteCode).toMatch(/^[0-9a-f]{32}$/);
  return { token: body.data.inviteCode, id: body.data.invitationId };
}

/** The code MGR-INV-01 hands out for the live path and the one for the expired path. */
let invite: Invite;
let expiredInvite: Invite;

async function currentOrgs(page: Page): Promise<OrgMembership[]> {
  const response = await page.request.get('/api/v1/me/orgs');
  expect(response.status(), 'GET /api/v1/me/orgs').toBe(200);
  const body = await json<{ success: boolean; data: { orgs: OrgMembership[] } }>(response);
  expect(body.success).toBe(true);
  return body.data.orgs;
}

function orgSwitcher(page: Page) {
  return page.locator('[data-slot="sidebar-header"] button[data-sidebar="menu-button"]').first();
}

test.beforeEach(async () => {
  resolveCaseAccounts();
  const attemptStarted = await qaDbNow();
  const api = await managerApi();
  try {
    // `beforeEach`, not `beforeAll`: reset on every attempt, so a retry cannot
    // inherit a half-finished attempt even if the worker was not restarted.
    // Cancel this case's leftover invitations and drop the joiner so the org is
    // back to its seeded roster (and its plan slots are free).
    await resetInviteeState(api, (email) => caseEmails().has(email), {
      organizationId: ORG.id,
      createdBefore: attemptStarted,
    });

    const roleId = await memberRoleId(api);
    invite = await mintInvite(api, STUDENT.email, roleId);
    expiredInvite = await mintInvite(api, OUTSIDER.email, roleId);
  } finally {
    await api.dispose();
  }

  // No API exposes `expires_at`, and a profile cannot carry a row that is already
  // expired: backdate this tenant's own invitation so „wygasły kod” is a real
  // expired invitation rather than a fabricated status.
  const db = createSeedDb(resolveSupabase());
  const { error } = await db
    .from('invitations')
    .update({ expires_at: '2020-01-01T00:00:00.000Z' })
    .eq('id', expiredInvite.id);
  if (error) throw new Error(`expire invite ${expiredInvite.id}: ${error.message}`);
});

test.afterEach(async () => {
  // Leave the tenant where it was seeded: the joiner is removed through the
  // product's own endpoint (which also drops its group membership and seat). A
  // no-op run is fine — 404 means there is nothing to restore.
  const api = await managerApi();
  try {
    for (const account of [STUDENT, OUTSIDER]) {
      const removed = await api.delete(`${MEMBERS_PATH}?userId=${account.id}`);
      expect([200, 404], `restore ${account.email} to org-less`).toContain(removed.status());
    }
  } finally {
    await api.dispose();
  }
});

test.describe('@case:ONB-06 @area:ONB @prio:P2 student joins a class by code', () => {
  test('a student without an organization joins with a valid code and sees it in the switcher', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    /**
     * Every setup packet the page sends, so "an empty field sends nothing" is
     * provable. A join from the setup shell is one `/setup/finalize` request,
     * not the old page's `/organization/invites/accept`.
     */
    const joinCalls: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().includes('/api/v1/setup/finalize')) {
        joinCalls.push(request.postData() ?? '');
      }
    });

    await loginAs(page, TENANT, 'invitee1', { locale: 'pl', activeOrgId: null });
    // Precondition on screen: this student belongs to no organization.
    expect(await currentOrgs(page)).toEqual([]);

    await page.goto('/app');
    await expect(orgSwitcher(page)).toContainText(COPY.standalone);
    await expect(orgSwitcher(page)).toContainText(COPY.personal);

    // 1. "Dołącz do klasy" from the standalone switcher.
    await orgSwitcher(page).click();
    await expect(page.getByRole('menu')).toContainText(COPY.spaces);
    await page.getByRole('menuitem', { name: COPY.joinTitle }).click();
    await expect(page).toHaveURL(/\/setup\?intent=join$/);

    // The join action is preselected; its primary button opens the code form.
    await page.getByRole('button', { name: COPY.setupNext, exact: true }).click();

    const field = page.getByLabel(COPY.setupFieldLabel);
    await expect(field).toHaveValue('');
    const submit = page.getByRole('button', { name: COPY.submit, exact: true });

    // "Puste pole – przycisk nie wysyła żądania": an empty field must stay local
    // for both the click and the Enter key. The attempts are proven by the fact
    // that the only setup packet in this test is the valid one.
    await submit.click({ force: true });
    await field.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/setup\?intent=join$/);
    expect(joinCalls, 'an empty field sends nothing').toEqual([]);

    // 2. Paste the code from MGR-INV-01 and join.
    await field.fill(invite.token);
    await expect(submit).toBeEnabled();
    await submit.click();

    // The accept lands on Done; its action opens the student shell.
    await expect(page.getByRole('heading', { name: COPY.doneTitle })).toBeVisible();
    await page.getByRole('button', { name: COPY.doneButton, exact: true }).click();
    await expect(page).toHaveURL(/\/app$/);

    // The switcher immediately shows the joined class, no manual refresh needed:
    // the accept invalidated the org cache before the shell moved on.
    await expect(orgSwitcher(page)).toContainText(ORG.name);

    expect(joinCalls, 'only the valid submit reached the setup packet').toHaveLength(1);
    const [joinBody] = joinCalls;
    if (!joinBody) throw new Error(`${CASE} the setup packet body`);
    expect(JSON.parse(joinBody)).toMatchObject({
      action: 'join',
      join: { token: invite.token },
    });

    // The membership is real: one org, member role, active.
    const orgs = await currentOrgs(page);
    expect(orgs).toHaveLength(1);
    expect(orgs[0]).toMatchObject({
      id: ORG.id,
      name: ORG.name,
      orgRoleName: 'member',
      isActive: true,
    });

    // Refreshing keeps the class in the switcher.
    await page.reload();
    await expect(page).toHaveURL(/\/app$/);
    await expect(orgSwitcher(page)).toContainText(ORG.name);
    await orgSwitcher(page).click();
    await expect(page.getByRole('menu')).toContainText(COPY.spaces);
    await expect(page.getByRole('menuitem', { name: new RegExp(ORG.name) })).toBeVisible();

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });

  test('an invalid and an expired code show the documented error and join nothing', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await loginAs(page, TENANT, 'invitee2', { locale: 'pl', activeOrgId: null });
    expect(await currentOrgs(page)).toEqual([]);

    // 3. Repeat with a bad code through the setup join form the switcher opens.
    await page.goto('/app');
    await orgSwitcher(page).click();
    await page.getByRole('menuitem', { name: COPY.joinTitle }).click();
    await expect(page).toHaveURL(/\/setup\?intent=join$/);
    await page.getByRole('button', { name: COPY.setupNext, exact: true }).click();

    const field = page.locator('#setup-invite-code');
    await expect(page.getByText(COPY.setupFieldLabel, { exact: true })).toBeVisible();

    const invalidPreview = page.waitForResponse(
      (res) => res.url().includes(`${INVITES_PATH}?token=abc`) && res.request().method() === 'GET',
    );
    await field.fill('abc');
    expect((await invalidPreview).status(), 'unknown code preview').toBe(404);
    await expect(page.locator('#setup-invite-error')).toHaveText(COPY.setupInvalid);
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveValue('abc');
    await expect(page.locator('#setup-invite-valid')).toHaveCount(0);

    // The expired code is its own persisted refusal: the preview answers 410 and
    // the form says the code was already used or expired.
    expect(await currentOrgs(page)).toEqual([]);
    await page.goto('/setup?intent=join');
    await page.getByRole('button', { name: COPY.setupNext, exact: true }).click();
    const expiredField = page.locator('#setup-invite-code');
    const expiredPreview = page.waitForResponse(
      (res) =>
        res.url().includes(`${INVITES_PATH}?token=${expiredInvite.token}`) &&
        res.request().method() === 'GET',
    );
    await expiredField.fill(expiredInvite.token);
    expect((await expiredPreview).status(), 'expired code preview').toBe(410);
    await expect(page.locator('#setup-invite-error')).toHaveText(COPY.setupAlreadyUsed);
    await expect(expiredField).toHaveAttribute('aria-invalid', 'true');
    await expect(expiredField).toHaveValue(expiredInvite.token);
    await expect(page.getByRole('button', { name: COPY.submit, exact: true })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    // No membership was created and the student is still standalone.
    expect(await currentOrgs(page)).toEqual([]);
    await page.goto('/app');
    await expect(page).toHaveURL(/\/app$/);
    await expect(orgSwitcher(page)).toContainText(COPY.standalone);
    await orgSwitcher(page).click();
    await expect(page.getByRole('menu')).toContainText(COPY.spaces);

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });
});
