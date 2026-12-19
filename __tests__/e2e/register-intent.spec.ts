import type { Browser, Page } from '@playwright/test';
import { expect, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** The intent of a call to action survives the sign-up and the activation link (#1192). */

/** Registers with the intent and opens the activation link. */
async function activate(
  page: Page,
  browser: Browser,
  intent: string,
  accountType: 'student' | 'manager' = 'student',
) {
  const email = `intent_${crypto.randomUUID()}@example.com`;
  const password = 'IntentPass1!';
  await page.goto(`/register?intent=${intent}`);
  await page.getByLabel(t('RegisterPage.name_label')).fill('Ada Intent');
  await page.getByLabel(t('RegisterPage.email_label')).fill(email);
  await page.getByRole('combobox', { name: t('RegisterPage.account_type_label') }).click();
  await page.getByRole('option', { name: t(`RegisterPage.account_type_${accountType}`) }).click();
  await page.getByLabel(t('RegisterPage.password_label')).fill(password);
  await page.getByRole('button', { name: t('RegisterPage.register_button') }).click();
  await expect(page.getByText(t('RegisterPage.SUCCESS_ACTIVATION_LINK_SENT'))).toBeVisible();

  const { data, error } = await createTypedServiceClient().auth.admin.generateLink({
    type: 'signup',
    email,
    password,
  });
  expect(error).toBeNull();

  // Another browser context: the activation link is often opened on another device.
  const other = await browser.newContext();
  const mail = await other.newPage();
  const origin = new URL(page.url()).origin;
  await mail.goto(
    `${origin}/auth/callback?token_hash=${data.properties?.hashed_token}&type=signup&next=/login`,
  );
  return mail;
}

test('a visitor from the demo quiz lands on the quiz page after activation', async ({
  page,
  browser,
}) => {
  const mail = await activate(page, browser, 'start-quiz');
  await expect(mail).toHaveURL(/\/app\/study\/quiz/);
  await mail.context().close();
});

for (const [accountType, landing] of [
  ['manager', /\/setup\/org/],
  ['student', /\/app$/],
] as const) {
  test(`a ${accountType} with the organisation intent lands on ${landing.source}`, async ({
    page,
    browser,
  }) => {
    const mail = await activate(page, browser, 'university-plan', accountType);
    await expect(mail).toHaveURL(landing);
    await mail.context().close();
  });
}

test('an organisation plan of the price list carries the organisation intent', async ({ page }) => {
  await page.goto('/pricing?audience=organization');
  await expect(
    page.locator('main a[href="/register?intent=university-plan"]').first(),
  ).toBeVisible();
});
