import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, tenantUser } from '#test/qa/fixtures/tenant';

/**
 * AUT-18 — a manager on the routes of the other roles.
 *
 * Contract (ADR-0015 §7.1 + §14.1): the area URLs are auth-only, so `/app`,
 * `/edu` and `/edu/assignments` load for the manager as they do for anyone
 * signed in — a link is navigation and the API is the boundary. `/setup` is
 * auth-only, so the manager gets the page and the confirmation (the manager
 * already belongs to an organization). The deleted `/setup/org` route answers
 * `404` for every signed-in caller.
 *
 * Prerequisite (reconciled with the tenant seeder): the case was written against
 * the legacy manual seed (`manager@dev.local`, `pass`). The suite never signs in
 * as a legacy account; it uses the case's own isolated `content` tenant:
 *
 *   bun scripts/qa-tenant.ts AUT-18 --profile content --fresh
 *
 * `content` gives the case one organization with a manager, an educator and a
 * student, all derived from
 * `tenantKey('qa/cases/AUT-18.md', 'AUT-18#<run>', 'qa-shared')` + `tenantId`.
 * `--fresh` makes every independent run a brand-new tenant, while every id stays
 * deterministic from `qa/.tenants/AUT-18.json` — no hard-coded UUID, no legacy
 * account. The spec reads only its own tenant and writes nothing: no global
 * admin setting, feature flag, plan, platform stat, singleton row or another
 * worker's tenant.
 *
 * The removed `/setup/org` route is asserted to be a real 404 for the manager,
 * not a page and not a persona redirect; `/setup` itself renders the confirmation.
 * The educator case checks the same invariant from the other role.
 *
 * Polish copy is asserted because the case quotes the Polish UI; the fixture pins
 * `NEXT_LOCALE=pl` so a locale cookie from another case cannot change the text.
 */

const CASE = 'AUT-18';

/** Where a manager must land, plus the dashboard marker that proves it rendered. */
const MANAGE = { path: '/manage', title: 'Zarządzanie Uczelnią' } as const;

/** Step 1 — the area routes owned by the other account types. */
const AREA_ROUTES = ['/app', '/edu', '/edu/assignments'] as const;

/** Step 1 — the auth-only onboarding route. */
const SETUP = '/setup';

/** The deleted manager onboarding route. */
const REMOVED_ORG_SETUP = '/setup/org';

/** An area route serves its page to the manager and keeps the URL. */
async function expectAreaLoads(page: Page, path: string): Promise<void> {
  const response = await page.request.get(path, { maxRedirects: 0 });
  expect(response.status(), `GET ${path} must render, not redirect`).toBe(200);
  expect(response.headers()['location'], `${path} must not carry a Location`).toBeUndefined();

  await page.goto(path);
  await expect(page, `browser after GET ${path}`).toHaveURL(new RegExp(`${path}$`));
  await expect(page.locator('[data-slot="sidebar"]')).toHaveCount(1);
}

/** Assert the manager gets `/setup` and the confirmation, not the action step. */
async function expectSetupConfirmation(page: Page): Promise<void> {
  const response = await page.request.get(SETUP, { maxRedirects: 0 });
  expect(response.status(), `GET ${SETUP} must render, not redirect`).toBe(200);

  await page.goto(SETUP);
  expect(new URL(page.url()).pathname, `browser after GET ${SETUP}`).toBe('/setup');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Gotowe. Miłej pracy.' }),
    'the confirmation rendered for the manager',
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Przygotuj swoją przestrzeń.' })).toHaveCount(0);
}

test.describe('AUT-18 — a manager on the routes of the other roles', () => {
  test('the area routes load for the manager while /setup shows the confirmation', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} runs on the content tenant profile`).toBe('content');
    expect(tenant.org, 'the content tenant owns its organization').not.toBeNull();

    const manager = tenantUser(tenant, 'manager');

    await loginAs(page, tenant, 'manager', {
      locale: 'pl',
      waitFor: new RegExp(`${MANAGE.path}$`),
    });
    await expect(page).toHaveURL(new RegExp(`${MANAGE.path}$`));

    // The session behind every assertion below is the tenant's own manager: a
    // different account would make the onboarding verdicts below meaningless.
    const me = await page.request.get('/api/v1/auth/me');
    expect(me.ok(), 'GET /api/v1/auth/me').toBe(true);
    const signedIn = (
      await json<{
        data?: {
          user?: { email?: string; app_metadata?: { account_type?: string } } | null;
        };
      }>(me)
    ).data?.user;
    expect(signedIn?.email, 'the session belongs to the tenant manager').toBe(manager.email);
    // Fixture identity (the seeded account is the manager this case says it is),
    // not an authorization input: the area and the onboarding verdicts below are
    // permission-derived.
    expect(signedIn?.app_metadata?.account_type, 'account type of the signed-in user').toBe(
      'manager',
    );

    for (const path of AREA_ROUTES) {
      await expectAreaLoads(page, path);
    }

    await expectSetupConfirmation(page);
  });

  test('the removed /setup/org answers 404 for the manager while /setup stays open', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);
    await loginAs(page, tenant, 'manager', {
      locale: 'pl',
      waitFor: new RegExp(`${MANAGE.path}$`),
    });

    const response = await page.request.get(REMOVED_ORG_SETUP, { maxRedirects: 0 });
    expect(response.status(), `GET ${REMOVED_ORG_SETUP} must answer 404`).toBe(404);
    expect(
      response.headers()['location'],
      `${REMOVED_ORG_SETUP} must not redirect`,
    ).toBeUndefined();

    const document = await page.goto(REMOVED_ORG_SETUP);
    expect(document?.status(), `${REMOVED_ORG_SETUP} document status`).toBe(404);

    await page.goto(SETUP);
    await expect(page).toHaveURL(/\/setup$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Gotowe. Miłej pracy.' }),
    ).toBeVisible();
  });

  test('an educator gets the /setup confirmation and the removed subroute answers 404', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);

    await loginAs(page, tenant, 'teacher', { locale: 'pl', waitFor: /\/edu$/ });

    const denied = await page.request.get(REMOVED_ORG_SETUP, { maxRedirects: 0 });
    expect(denied.status(), `GET ${REMOVED_ORG_SETUP} as an educator`).toBe(404);

    const document = await page.goto(REMOVED_ORG_SETUP);
    expect(document?.status(), `${REMOVED_ORG_SETUP} document status as an educator`).toBe(404);

    const setup = await page.request.get(SETUP, { maxRedirects: 0 });
    expect(setup.status(), 'GET /setup as an educator').toBe(200);
    await page.goto(SETUP);
    await expect(page).toHaveURL(/\/setup$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Gotowe. Miłej pracy.' }),
    ).toBeVisible();
  });
});
