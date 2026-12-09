import { expect, test } from '@playwright/test';
import { t } from '#test/e2e/utils';

const PASSWORD = 'pass';
const ORGS = /WSB Merito|UE Wrocław/;

/** The manager's getting-started card: shown per organisation, dismissed per organisation (#1328). */
test('the manager dismisses the card in one organisation and sees it again in the other', async ({
  page,
}) => {
  // The dev organisations are already set up, which hides the card; an empty one shows it.
  const empty = (pattern: string, data: unknown) =>
    page.route(pattern, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data } })
        : route.continue(),
    );
  await empty('**/api/v1/organization/groups', []);
  await empty('**/api/v1/organization/invites?*', []);
  await empty('**/api/v1/organization/seats/pools', { pools: [] });
  await page.route('**/api/v1/organization/members*', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { success: true, data: [] } })
      : route.continue(),
  );

  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill('manager@dev.local');
  await page.getByLabel(t('LoginPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();
  await page.waitForURL(/\/manage/, { timeout: 15_000 });

  const card = page.getByText(t('ManageOnboarding.title'));
  const switcher = page.getByRole('button', { name: ORGS });
  await expect(switcher).toBeVisible();
  await expect(card).toBeVisible();
  await expect(
    page.getByRole('link', { name: t('ManageOnboarding.invite_teachers') }),
  ).toBeVisible();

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
