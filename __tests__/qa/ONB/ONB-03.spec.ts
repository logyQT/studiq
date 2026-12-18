import { request as apiRequest, type APIRequestContext, type Page } from '@playwright/test';
import { expectNeutralLandingRedirect } from '#test/helpers/dashboard';
import { json } from '#test/helpers/json';
import { resetFirstRunTenant } from '#test/helpers/db-admin';
import { qaAppUrl } from '#test/helpers/qa-pointer';
import { expect, loadTenant, loginAs, test } from '#test/qa/fixtures/tenant';

/**
 * ONB-03 — joining an existing organization with an invite code (teacher role).
 *
 * Prerequisite (reconciled with the tenant seeder): an educator with **no
 * organization** and a live `teacher` invitation minted by the org's manager —
 * the same graph MGR-INV produces. The legacy manual teacher account (password
 * `pass`) is never used.
 *
 * Tenant: `{ "profile": "content", members: [manager/admin], solo: invitee }` in
 * `__tests__/qa/profiles/ONB-03.json`, seeded once before the suite by
 * `bun scripts/qa-tenant.ts --all --run <suffix>`:
 *
 * - `members` declares the exact roster the invite needs: one `manager` who is
 *   the org `admin` (and therefore may mint a `teacher` invitation);
 * - `solo` declares the one account that belongs to **no** organization — the
 *   educator who joins (and the one who walks the bad-code path);
 * - the default group `G1` comes with the org, so the `/setup` join step previews a real
 *   organization.
 *
 * The spec never seeds accounts, orgs, roles or groups. What stays in the test is
 * the case's own prerequisite — the invitation — because a code is single-use and
 * cannot live in `qa/.tenants/ONB-03.json`: it is minted through the real product
 * endpoint (`POST /api/v1/organization/invites`, the MGR-INV-01 request) by the
 * seeded manager, so the inviter authority, the `teacher` role scope and the
 * 7-day expiry are production-shaped. `afterEach` returns the tenant to its
 * seeded state (the joiner is removed through `DELETE /api/v1/organization/members`),
 * so the case's step 4 — and CI's retries/`--repeat-each` — start from an org-less
 * educator again instead of a half-joined one.
 *
 * Nothing global is written — no settings, flags, plans or platform rows — and no
 * other case's tenant is touched.
 */

const CASE = 'ONB-03';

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
let INVITEE: QaAccount;

function resolveCaseAccounts(): void {
  ORG = required(TENANT.org, 'organization');
  MANAGER = required(TENANT.users.manager, 'manager (admin)');
  INVITEE = required(TENANT.users.invitee, 'invitee (the org-less educator)');
}

const INVITES_PATH = '/api/v1/organization/invites';
const MEMBERS_PATH = '/api/v1/organization/members';

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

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

/** A manager API context with the tenant org active, so invites are org-scoped. */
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

/** The org's `teacher` role id — the role the case's invite grants. */
async function teacherRoleId(api: APIRequestContext): Promise<string> {
  const response = await api.get('/api/v1/organization/roles');
  expect(response.status(), 'GET /api/v1/organization/roles').toBe(200);
  const body = await json<ApiEnvelope<Array<{ id: string; name: string }>>>(response);
  const role = body.data.find((candidate) => candidate.name === 'teacher');
  if (!role) throw new Error(`tenant ${CASE}: the org has no "teacher" role`);
  return role.id;
}

/** Mint one live `teacher` invitation through the real MGR-INV-01 endpoint. */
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

/** Fresh per suite repetition: an invitation is single-use and time-limited. */
let invite: Invite;

async function currentOrgs(page: Page): Promise<OrgMembership[]> {
  const response = await page.request.get('/api/v1/me/orgs');
  expect(response.status(), 'GET /api/v1/me/orgs').toBe(200);
  const body = await json<{ success: boolean; data: { orgs: OrgMembership[] } }>(response);
  expect(body.success).toBe(true);
  return body.data.orgs;
}

test.beforeEach(resolveCaseAccounts);

// A fresh code per attempt: the invite has to belong to this attempt's tenant,
// and minting it in the per-attempt hook keeps that true regardless of how the
// previous attempt ended.
test.beforeEach(async () => {
  // A retry starts from the first-run state: the previous attempt may have
  // joined (and written the completion marker) before it failed.
  await resetFirstRunTenant(INVITEE.id);

  const api = await managerApi();
  try {
    invite = await mintInvite(api, INVITEE.email, await teacherRoleId(api));
  } finally {
    await api.dispose();
  }
});

test.afterEach(async () => {
  // The case walks one educator: steps 1-3 join with the valid code, step 4 retries
  // with the invalid one, so the account has to be org-less again for "joins
  // nothing" to be provable. CI seeds once and retries/repeats against the same
  // tenant, so restore the seeded state after every test: the joiner is removed
  // through the product's own endpoint (which also drops its group membership and
  // seat). A run that failed before joining is fine — 404 means nothing to restore.
  const api = await managerApi();
  try {
    const removed = await api.delete(`${MEMBERS_PATH}?userId=${INVITEE.id}`);
    expect([200, 404], 'restore the org-less educator').toContain(removed.status());
  } finally {
    await api.dispose();
  }

  // The join writes `setup_completed_at`; clear it with the membership so the
  // next test starts on the action step again.
  await resetFirstRunTenant(INVITEE.id);
});

test.describe('@case:ONB-03 @area:ONB @prio:P2 join an organization by invite code', () => {
  // The case's accounts are module-level state refreshed per attempt; serial
  // mode keeps that explicit even if the project ever enables full parallelism.
  test.describe.configure({ mode: 'serial' });

  test('a valid code previews the organization and joins it as teacher', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    // Prerequisite: the teacher has no organization, so the landing resolves
    // `/setup` for them once `/me/orgs` has settled empty.
    await loginAs(page, TENANT, 'invitee', {
      locale: 'pl',
      activeOrgId: null,
      waitFor: /\/setup$/,
    });
    expect(await currentOrgs(page)).toEqual([]);
    await expectNeutralLandingRedirect(page);

    await page.goto('/setup');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Przygotuj swoją przestrzeń.' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dalej', exact: true })).toBeVisible();

    // 1. "Dołącz" (the secondary action) opens the join form.
    await page.getByRole('button', { name: 'Dołącz', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Masz zaproszenie?' })).toBeVisible();
    await expect(page.getByText('Kod lub link zaproszenia', { exact: true })).toBeVisible();

    // 2. Paste the invite code from MGR-INV.
    await page.locator('#setup-invite-code').fill(invite.token);

    // 3. Preview: valid, the org name, the role, and the join button.
    await expect(page.getByText('Zaproszenie jest ważne.', { exact: true })).toBeVisible();
    await expect(page.locator('main').getByText(ORG.name, { exact: true })).toBeVisible();
    await expect(page.getByText('teacher', { exact: true })).toBeVisible();
    const joinButton = page.getByRole('button', { name: 'Dołącz', exact: true });
    await expect(joinButton).toBeVisible();
    await expect(joinButton).toBeEnabled();

    // Previewing must not consume the invitation or add a membership.
    expect(await currentOrgs(page)).toEqual([]);

    await joinButton.click();

    // Accepted: the confirmation, then the teaching destination.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Gotowe. Miłej pracy.' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Przejdź do prowadzenia', exact: true }).click();
    await expect(page).toHaveURL(/\/edu$/);
    const switcher = page.locator(
      '[data-slot="sidebar-header"] button[data-sidebar="menu-button"]',
    );
    await expect(switcher).toContainText(ORG.name);
    await expect(switcher).toContainText('Teacher');

    // The accepted invite granted exactly this org with the teacher role.
    const orgs = await currentOrgs(page);
    expect(orgs).toHaveLength(1);
    expect(orgs[0]).toMatchObject({
      id: ORG.id,
      name: ORG.name,
      orgRoleName: 'teacher',
      isActive: true,
    });

    // Onboarding is over: /setup shows the confirmation, not the action step.
    await page.goto('/setup');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Gotowe. Miłej pracy.' }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Przygotuj swoją przestrzeń.' })).toHaveCount(0);

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });

  test('an invalid code shows the documented error and joins nothing', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await loginAs(page, TENANT, 'invitee', {
      locale: 'pl',
      activeOrgId: null,
      waitFor: /\/setup$/,
    });
    expect(await currentOrgs(page)).toEqual([]);

    // 4. Repeat with the invalid code "abc".
    await page.goto('/setup');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Przygotuj swoją przestrzeń.' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Dołącz', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Masz zaproszenie?' })).toBeVisible();
    await page.locator('#setup-invite-code').fill('abc');

    await expect(
      page.getByText('Ten kod jest nieprawidłowy albo wygasł. Sprawdź kod i spróbuj ponownie.', {
        exact: true,
      }),
    ).toBeVisible();

    // No organization preview and the field keeps its value.
    await expect(page.getByText('Zaproszenie jest ważne.', { exact: true })).toHaveCount(0);
    await expect(page.locator('#setup-invite-code')).toHaveValue('abc');
    await expect(page.getByRole('button', { name: 'Dołącz', exact: true })).toBeVisible();

    // The failed attempt changed nothing: still org-less, and still on the action step.
    expect(await currentOrgs(page)).toEqual([]);
    await page.goto('/setup');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Przygotuj swoją przestrzeń.' }),
    ).toBeVisible();

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });
});
