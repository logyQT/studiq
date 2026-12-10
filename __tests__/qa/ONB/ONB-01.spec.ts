import type { Page } from '@playwright/test';
import { expectNeutralLandingRedirect } from '#test/helpers/dashboard';
import { json } from '#test/helpers/json';
import { expect, loadTenant, loginAs, test } from '#test/qa/fixtures/tenant';

/**
 * ONB-01 — Nauczyciel bez organizacji → /setup.
 *
 * The prerequisite is a signed-in educator with **no organization**, which is the
 * `bare` tenant profile (`qa/cases/ONB-01.md::ONB-01::qa-shared`):
 *
 *   bun scripts/qa-tenant.ts ONB-01 --profile bare
 *
 * The spec never creates accounts or orgs; it only signs the fixture educator in
 * and observes where the app sends them. Nothing global is written and the tenant
 * owns no org, group, deck or other row that another case could touch, so the
 * three acceptance points are independent of shared mutable state.
 *
 * Polish copy is asserted because the case quotes the Polish UI, and Polish is the
 * suite default; the fixture pins `NEXT_LOCALE=pl` explicitly so a leftover locale
 * cookie from an earlier case cannot change the strings under test.
 */

const TENANT = loadTenant('ONB-01');

const ACTION = {
  title: 'Przygotuj swoją przestrzeń.',
  next: 'Dalej',
  join: 'Dołącz',
  createForm: 'Nazwij swoją pierwszą klasę.',
  joinForm: 'Masz zaproszenie?',
  back: 'Wstecz',
} as const;

/**
 * The on-screen precondition: the account really has zero organizations.
 * Asserting it here keeps the redirect tests from passing for the wrong reason
 * (`/setup` also renders on an empty list caused by a failed `/me/orgs` call).
 */
async function expectNoOrganizations(page: Page): Promise<void> {
  const response = await page.request.get('/api/v1/me/orgs');
  expect(response.status(), 'GET /api/v1/me/orgs').toBe(200);
  const body = await json<{ success: boolean; data: { orgs: unknown[] } }>(response);
  expect(body.success).toBe(true);
  expect(body.data.orgs, 'the fixture educator must belong to no organization').toEqual([]);
}

function actionHeading(page: Page) {
  return page.getByRole('heading', { level: 1, name: ACTION.title });
}

test('an educator without an organization lands on the /setup action step right after login', async ({
  page,
}) => {
  await loginAs(page, TENANT, 'teacher', { locale: 'pl', waitFor: /\/setup$/ });
  await expectNoOrganizations(page);

  // `/login` forwards an authenticated visitor to the neutral `/dashboard`
  // (307, no area named); the landing then replaces it with the declared
  // educator onboarding screen once `/me/orgs` has settled empty.
  await expectNeutralLandingRedirect(page);
  await page.goto('/login');

  await expect(page).toHaveURL(/\/setup$/, { timeout: 20_000 });
  await expect(actionHeading(page)).toBeVisible();
  await expect(page.getByRole('button', { name: ACTION.next, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: ACTION.join, exact: true })).toBeVisible();
});

test('/edu redirects an educator without an organization back to /setup', async ({ page }) => {
  await loginAs(page, TENANT, 'teacher', { locale: 'pl', waitFor: /\/setup$/ });
  await expectNoOrganizations(page);

  await page.goto('/edu');

  await expect(page).toHaveURL(/\/setup$/, { timeout: 20_000 });
  await expect(actionHeading(page)).toBeVisible();
  // The bounce must leave the action step usable, not just rewrite the URL.
  await expect(page.getByRole('button', { name: ACTION.next, exact: true })).toBeVisible();
});

test('both actions open their form and Previous returns to the action step', async ({ page }) => {
  await loginAs(page, TENANT, 'teacher', { locale: 'pl', waitFor: /\/setup$/ });
  await expectNoOrganizations(page);
  await page.goto('/setup');
  await expect(actionHeading(page)).toBeVisible();

  await page.getByRole('button', { name: ACTION.next, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: ACTION.createForm })).toBeVisible();

  await page.getByRole('button', { name: ACTION.back, exact: true }).click();
  await expect(actionHeading(page)).toBeVisible();

  await page.getByRole('button', { name: ACTION.join, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: ACTION.joinForm })).toBeVisible();

  await page.getByRole('button', { name: ACTION.back, exact: true }).click();
  await expect(actionHeading(page)).toBeVisible();
});
