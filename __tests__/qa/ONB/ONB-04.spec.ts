import { expect, test } from '@playwright/test';
import { expectNeutralLandingRedirect } from '#test/helpers/dashboard';
import { json } from '#test/helpers/json';
import { qaDbNow, resetFirstRunTenant } from '#test/helpers/db-admin';
import { loadTenant, loginAs } from '#test/qa/fixtures/tenant';

/**
 * ONB-04 — Manager bez organizacji → /setup.
 *
 * Prerequisite: a signed-in manager who belongs to **no organization**. That is
 * the `bare` tenant profile with the manager account:
 *
 *   bun scripts/qa-tenant.ts ONB-04 --profile bare --role manager --fresh
 *
 * Each independent run seeds a fresh run suffix, because the run itself creates
 * the organization: reusing the account would skip the first-run gate. All ids
 * still come from `tenantKey`/`tenantId`, and the created organ is the only row
 * the spec touches, so nothing shared with another worker is read or mutated.
 *
 * Polish copy is asserted because the case quotes the Polish UI; the fixture
 * pins `NEXT_LOCALE=pl` so a locale cookie from an earlier case cannot change
 * the strings under test.
 */

const CASE = 'ONB-04';
const ORG_NAME = 'Test Uczelnia';

const COPY = {
  staffTitle: 'Przygotuj swoją przestrzeń.',
  nameLabel: 'Nazwa przestrzeni',
  create: 'Utwórz i wejdź',
  empty: 'Podaj nazwę przestrzeni.',
  doneTitle: 'Gotowe. Miłej pracy.',
  doneButton: 'Przejdź do zarządzania',
  admin: 'Admin',
} as const;

test('a manager without an organization creates it from /setup and lands on /manage', async ({
  page,
}) => {
  const tenant = loadTenant(CASE);
  expect(tenant.profile, `${CASE} needs the bare (no-org) tenant profile`).toBe('bare');
  expect(tenant.role, `${CASE} needs a bare manager`).toBe('manager');
  const manager = tenant.users.manager;
  if (!manager) throw new Error(`tenant ${CASE} has no seeded manager`);

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  // A retry replays this spec against the same seeded tenant, where the previous
  // attempt already created the organization. Put the manager back in its
  // first-run state before logging in, otherwise `/login` skips `/setup/org`.
  const attemptStarted = await qaDbNow();
  await resetFirstRunTenant(manager.id, attemptStarted);

  // --- Prerequisite: a manager with zero organizations, signed in -----------
  // `/login` 307s the manager to the neutral `/dashboard`; the landing sees the
  // settled empty org list plus the declared manager onboarding exception and
  // replaces the URL with `/setup` (step 1: "po zalogowaniu obserwuj adres").
  await loginAs(page, tenant, 'manager', { locale: 'pl', waitFor: /\/setup$/ });

  await expect(page).toHaveURL(/\/setup$/, { timeout: 20_000 });
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');

  await expectNeutralLandingRedirect(page);

  const beforeResponse = await page.request.get('/api/v1/me/orgs');
  expect(beforeResponse.status(), 'GET /api/v1/me/orgs').toBe(200);
  const before = await json<{ data: { orgs: unknown[] } }>(beforeResponse);
  expect(before.data.orgs, 'the fixture manager must belong to no organization').toEqual([]);

  // Adjacent regression: the dashboard itself is gated, not just `/login`.
  await page.goto('/manage');
  await expect(page).toHaveURL(/\/setup$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { name: COPY.staffTitle })).toBeVisible();

  // The create action is preselected; its primary button opens the name form.
  await page.getByRole('button', { name: 'Dalej', exact: true }).click();

  // --- Step 2a: an empty name is a local error and sends nothing -------------
  const nameInput = page.getByLabel(COPY.nameLabel);
  const createButton = page.getByRole('button', { name: COPY.create, exact: true });
  const packets: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/v1/setup/finalize'
    ) {
      packets.push(request.postData() ?? '');
    }
  });

  await expect(nameInput).toHaveValue('');
  await createButton.click();
  await expect(page.getByText(COPY.empty)).toBeVisible();
  expect(packets, 'an empty name sends no setup packet').toEqual([]);

  // --- Step 2b: name the organization and create it ------------------------
  await nameInput.fill(ORG_NAME);

  const createResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/setup/finalize',
  );
  await createButton.click();

  const created = await createResponse;
  expect(created.status(), 'POST /api/v1/setup/finalize').toBe(200);
  const createdBody = await json<{
    data?: { destination?: string; organizationId?: string };
  }>(created);
  expect(createdBody.data?.destination).toBe('/manage');
  const orgId = createdBody.data?.organizationId;
  expect(orgId, 'created organization id').toBeTruthy();

  // Expected: Done, then the manager dashboard.
  await expect(page.getByRole('heading', { name: COPY.doneTitle })).toBeVisible();
  await page.getByRole('button', { name: COPY.doneButton, exact: true }).click();
  await expect(page).toHaveURL(/\/manage(\/|$)/, { timeout: 20_000 });

  // The org switcher shows the new organization with the creator's Admin role.
  const sidebar = page.locator('[data-slot="sidebar"]');
  await expect(sidebar.getByText(ORG_NAME, { exact: true })).toBeVisible();

  const switcher = sidebar
    .locator('[data-slot="dropdown-menu-trigger"]')
    .filter({ hasText: ORG_NAME });
  await expect(switcher).toHaveCount(1);
  await expect(switcher).toContainText(COPY.admin);

  await switcher.click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const orgItem = menu.getByRole('menuitem').filter({ hasText: ORG_NAME });
  await expect(orgItem).toHaveCount(1);
  await expect(orgItem).toContainText(COPY.admin);
  await page.keyboard.press('Escape');

  // Server state from the same session: exactly one organization, active, and
  // owned through the `admin` role.
  const afterResponse = await page.request.get('/api/v1/me/orgs');
  expect(afterResponse.status(), 'GET /api/v1/me/orgs').toBe(200);
  const after = await json<{
    data: { orgs: Array<{ id: string; name: string; orgRoleName: string; isActive: boolean }> };
  }>(afterResponse);
  expect(after.data.orgs).toHaveLength(1);
  expect(after.data.orgs[0]).toMatchObject({
    id: orgId,
    name: ORG_NAME,
    orgRoleName: 'admin',
    isActive: true,
  });

  // Expected: the organization owns the three system roles `member`, `teacher`
  // and `admin`. `/organization/roles` reads `org_roles` for the active org, so
  // this asserts the rows the trigger created, not just UI copy.
  const rolesResponse = await page.request.get('/api/v1/organization/roles');
  expect(rolesResponse.status(), 'GET /api/v1/organization/roles').toBe(200);
  const rolesBody = await json<{
    data: Array<{ name: string; isSystem: boolean; memberCount: number }>;
  }>(rolesResponse);
  expect(rolesBody.data.map((role) => role.name).toSorted()).toEqual([
    'admin',
    'member',
    'teacher',
  ]);
  expect(rolesBody.data.every((role) => role.isSystem)).toBe(true);
  expect(rolesBody.data.find((role) => role.name === 'admin')?.memberCount).toBe(1);

  // Adjacent regression (#305/#306): a reload of the dashboard must keep the
  // freshly created organization active instead of bouncing back to setup.
  await page.reload();
  await expect(page).toHaveURL(/\/manage(\/|$)/, { timeout: 20_000 });
  await expect(sidebar.getByText(ORG_NAME, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: COPY.staffTitle })).toHaveCount(0);

  expect(pageErrors, 'uncaught page errors').toEqual([]);
});
