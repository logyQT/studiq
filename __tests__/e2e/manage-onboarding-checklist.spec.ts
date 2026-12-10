import { expect, type Page, test } from '@playwright/test';
import { t } from '#test/e2e/utils';

const PASSWORD = 'pass';
const ORGS = /WSB Merito|UE Wrocław/;

/** A manager signs in; the landing chain (document → /dashboard → orgs → area) outlives 6 s. */
async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill('manager@dev.local');
  await page.getByLabel(t('LoginPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();
  await page.waitForURL(/\/manage/, { timeout: 15_000 });
}

/**
 * The dev organisations are already set up, which hides the card. One teacher and no
 * group make `invite_teachers` done and `create_group` undone: a spec that answers every
 * source empty cannot tell a step predicate from a constant, and every row would read
 * "undone" even if the predicate were broken.
 */
function stubOrgData(page: Page) {
  const answer = (pattern: string, data: unknown) =>
    page.route(pattern, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data } })
        : route.continue(),
    );

  return Promise.all([
    answer('**/api/v1/organization/groups', []),
    answer('**/api/v1/organization/invites?*', []),
    answer('**/api/v1/organization/seats/pools', { pools: [] }),
    answer('**/api/v1/organization/members*', [
      {
        id: '00000000-0000-4000-8000-000000000001',
        email: 'teacher@dev.local',
        full_name: 'Teacher',
        orgRoleName: 'teacher',
        entitlementProfile: 'all',
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ]),
  ]);
}

/** One step row, by its label; the card draws no count, so the label carries the state. */
function stepLabel(page: Page, key: string) {
  return page.getByRole('link', { name: t(`ManageOnboarding.${key}`) }).locator('span');
}

/** The manager's getting-started card: shown per organisation, dismissed per organisation (#1328). */
test('the manager dismisses the card in one organisation and sees it again in the other', async ({
  page,
}) => {
  await stubOrgData(page);
  await login(page);

  const card = page.getByText(t('ManageOnboarding.title'));
  const switcher = page.getByRole('button', { name: ORGS });
  await expect(switcher).toBeVisible();
  await expect(card).toBeVisible();
  await expect(stepLabel(page, 'invite_teachers')).toHaveCSS(
    'text-decoration-line',
    'line-through',
  );
  await expect(stepLabel(page, 'create_group')).toHaveCSS('text-decoration-line', 'none');

  await page.getByRole('button', { name: t('A11y.dismiss_checklist') }).click();
  await expect(card).toBeHidden();
  await page.reload();
  await expect(switcher).toBeVisible();
  await expect(card).toBeHidden();

  const current = await switcher.innerText();
  const other = current.includes('WSB Merito') ? 'UE Wrocław' : 'WSB Merito';
  await switcher.click();
  await page.getByRole('menuitem', { name: new RegExp(other) }).click();
  await expect(switcher).toContainText(other);
  await expect(card).toBeVisible();
});

/** The `/edu` steps are the teacher's: a manager sets the organisation up on `/manage`. */
test('a manager gets no teacher checklist on /edu', async ({ page }) => {
  await login(page);

  await page.goto('/edu');
  await expect(page.getByText(t('OnboardingChecklist.title'))).toHaveCount(0);
});
