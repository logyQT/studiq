import { expect, test } from '@playwright/test';
import { expectNeutralLandingRedirect } from '#test/helpers/dashboard';
import { json } from '#test/helpers/json';
import { qaDbNow, resetFirstRunTenant } from '#test/helpers/db-admin';
import { loadTenant, loginAs, tenantUser } from '#test/qa/fixtures/tenant';

/**
 * ONB-02 — a teacher creates a class without invitations.
 *
 * Prerequisite ONB-01: an educator who is not a member of any organization is
 * sent to `/setup` (the first-run chooser), and `/edu` redirects back there.
 * The spec then walks the case: create „Moja Klasa”, check the live preview, the
 * done screen, and the `/edu` landing with the org switcher showing the class.
 *
 * The tenant is a `bare` one (`bun scripts/qa-tenant.ts ONB-02 --profile bare
 * --fresh`): one seeded educator, no organization, no group. Each independent
 * run uses a fresh run suffix, so the account has never onboarded; the derived
 * ids still come from `tenantKey`/`tenantId`.
 *
 * The selected organization is the only org this teacher belongs to, so the
 * spec never reads or mutates another worker's tenant. No global admin setting,
 * feature flag, plan or singleton row is touched: the class is created through
 * the product's own UI and the assertions are scoped to this teacher.
 */

const CASE = 'ONB-02';
const ORG_NAME = 'Moja Klasa';

test.describe('ONB-02 — teacher creates a class without invitations', () => {
  test('first-run educator creates „Moja Klasa” and lands on /edu', async ({ page }) => {
    const tenant = loadTenant(CASE);
    expect(tenant.profile, 'ONB-02 needs the bare (no-org) tenant profile').toBe('bare');

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    // A retry replays this spec against the same seeded tenant, where the
    // previous attempt already created „Moja Klasa”. Put the account back in its
    // first-run state before logging in, otherwise the /setup gate is gone.
    const attemptStarted = await qaDbNow();
    await resetFirstRunTenant(tenantUser(tenant, 'teacher').id, attemptStarted);

    // --- Prerequisite ONB-01: an org-less educator lands on /setup ---------
    // `/login` 307s the educator to the neutral `/dashboard`; the landing reads
    // the settled empty org list and the declared EDUCATOR exception and
    // replaces the URL with `/setup`.
    await loginAs(page, tenant, 'teacher', { locale: 'pl', waitFor: /\/setup/ });
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
    await expectNeutralLandingRedirect(page);

    const actionTitle = page.getByRole('heading', {
      level: 1,
      name: 'Przygotuj swoją przestrzeń.',
    });
    await expect(actionTitle).toBeVisible();
    const next = page.getByRole('button', { name: 'Dalej', exact: true });
    await expect(next).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dołącz', exact: true })).toBeVisible();

    // ONB-01: a direct /edu visit must bounce back to the first-run action step.
    await page.goto('/edu');
    await expect(page).toHaveURL(/\/setup$/, { timeout: 15_000 });
    await expect(actionTitle).toBeVisible();

    // --- Step 1: „Dalej” opens the create form ----------------------------
    await next.click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Nazwij swoją pierwszą klasę.' }),
    ).toBeVisible();

    // --- Step 2: name the class -------------------------------------------
    await page.getByLabel('Nazwa klasy').fill(ORG_NAME);

    // The case is explicitly "bez zaproszeń": no invite row is offered.
    await expect(page.locator('input[type="email"]')).toHaveCount(0);

    const createResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/v1/setup/finalize',
    );
    await page.getByRole('button', { name: 'Utwórz i wejdź', exact: true }).click();

    const created = await createResponse;
    expect(created.status(), 'POST /api/v1/setup/finalize').toBe(200);
    const createdBody = await json<{
      data?: { destination?: string; organizationId?: string };
    }>(created);
    expect(createdBody.data?.destination).toBe('/edu');
    const orgId = createdBody.data?.organizationId;
    expect(orgId, 'created organization id').toBeTruthy();

    // The confirmation replaces the form.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Gotowe. Miłej pracy.' }),
    ).toBeVisible();
    await expect(
      page.getByText('Twoja przestrzeń z klasą jest gotowa.', { exact: true }),
    ).toBeVisible();

    // --- Step 3: „Przejdź do prowadzenia” → /edu --------------------------
    await page.getByRole('button', { name: 'Przejdź do prowadzenia', exact: true }).click();
    await expect(page).toHaveURL(/\/edu(\/|$)/, { timeout: 15_000 });
    await expect(page.getByText('Panel Nauczyciela', { exact: true })).toBeVisible();

    // The sidebar org switcher shows the class the teacher just created.
    const sidebar = page.locator('[data-slot="sidebar"]');
    await expect(sidebar.getByText(ORG_NAME, { exact: true })).toBeVisible();
    await expect(
      sidebar.locator('[data-slot="dropdown-menu-trigger"]').filter({ hasText: ORG_NAME }),
    ).toContainText('Admin');

    // Server state from the same session: exactly one org, active, admin role.
    const orgsResponse = await page.request.get('/api/v1/me/orgs');
    expect(orgsResponse.ok(), 'GET /api/v1/me/orgs').toBe(true);
    const orgsBody = await json<{
      data?: { orgs?: Array<{ id: string; name: string; orgRoleName: string; isActive: boolean }> };
    }>(orgsResponse);
    expect(orgsBody.data?.orgs).toHaveLength(1);
    expect(orgsBody.data?.orgs?.[0]).toMatchObject({
      id: orgId,
      name: ORG_NAME,
      orgRoleName: 'admin',
      isActive: true,
    });

    // Regression #305: the dashboard must not bounce back to /setup after the
    // org cache is refreshed.
    await expect(page).not.toHaveURL(/\/setup/);
    await expect(page.getByRole('heading', { name: 'Gotowe. Miłej pracy.' })).toHaveCount(0);

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });
});
