import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';

/** The persona section of the account page (#2032). */

test('shows the persona and says why a refused change did not happen', async ({ page }) => {
  await signIn(page, 'teacher');
  await page.route('**/api/v1/setup/account-type', (route) =>
    route.fulfill({ status: 409, json: { success: false, error: 'CONFLICT' } }),
  );
  await page.route('**/api/v1/me/personal-plan', (route) =>
    route.fulfill({ json: { success: true, data: { priceMonthly: 1999 } } }),
  );
  await page.goto('/edu/account');

  const current = page.getByRole('radio', { name: t('AccountPage.persona_educator') });
  await expect(current).toBeChecked();
  const change = page.getByRole('button', { name: t('AccountPage.persona_save'), exact: true });
  await expect(change).toBeDisabled();

  await page.getByRole('radio', { name: t('AccountPage.persona_student') }).check();
  await change.click();

  await expect(
    page.getByRole('alert').filter({ hasText: t('AccountPage.persona_paid_plan') }),
  ).toBeVisible();
});

test('switches a student to a teacher without a reload, and keeps it', async ({ page }) => {
  await signIn(page, 'student');
  await page.goto('/app/account');
  const teaches = page.getByRole('radio', { name: t('AccountPage.persona_educator') });
  await expect(page.getByRole('radio', { name: t('AccountPage.persona_student') })).toBeChecked();

  await teaches.check();
  const change = page.getByRole('button', { name: t('AccountPage.persona_save'), exact: true });
  await change.click();

  await expect(page.getByText(t('AccountPage.persona_changed'))).toBeVisible();
  await expect(teaches).toBeChecked();
  await expect(change).toBeDisabled();
  // The reload reads the claim of the refreshed session.
  await page.reload();
  await expect(teaches).toBeChecked();
});
