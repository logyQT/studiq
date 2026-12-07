import { expect, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** The intent of a call to action survives the sign-up and the activation link (#1192). */

test('a visitor from the demo quiz lands on the quiz page after activation', async ({
  page,
  browser,
}) => {
  const email = `intent_${Date.now()}@example.com`;
  const password = 'IntentPass1!';
  await page.goto('/register?intent=start-quiz');
  await page.getByLabel(t('RegisterPage.name_label')).fill('Ada Intent');
  await page.getByLabel(t('RegisterPage.email_label')).fill(email);
  await page.getByRole('combobox', { name: t('RegisterPage.account_type_label') }).click();
  await page.getByRole('option', { name: t('RegisterPage.account_type_student') }).click();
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
  await expect(mail).toHaveURL(/\/app\/study\/quiz/);
  await other.close();
});
