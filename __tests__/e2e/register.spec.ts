import { expect, test } from '@playwright/test';
import { t } from '#test/e2e/utils';

const heading = t('RegisterPage.header');
const nameLabel = t('RegisterPage.name_label');
const emailLabel = t('RegisterPage.email_label');
const passwordLabel = t('RegisterPage.password_label');
const submitButton = t('RegisterPage.register_button');

const successHeading = t('RegisterPage.success_header');
const successDesc = t('RegisterPage.success_description');
const activationHint = t('RegisterPage.activation_instructions');

test.describe('Registration Flow', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/register');
    await expect(page.getByText(heading).first()).toBeVisible();
  });

  test('Positive: valid submission shows activation-email confirmation', async ({ page }) => {
    const uniqueEmail = `testuser_${Date.now()}@example.com`;

    const nameInput = page.getByLabel(nameLabel);
    await nameInput.click();
    await nameInput.fill('Jan Kowalski');
    await expect(nameInput).toHaveValue('Jan Kowalski');
    await page.getByLabel(emailLabel).fill(uniqueEmail);
    await page.getByLabel(passwordLabel).fill('StrongPassword1');

    // ADR-0016 §4.5: sign-up asks for name, e-mail and password only.
    await expect(page.getByRole('combobox')).toHaveCount(0);

    await page.getByRole('button', { name: submitButton }).click();

    await expect(page.getByText(successHeading)).toBeVisible();
    await expect(page.getByText(successDesc)).toBeVisible();
    await expect(page.getByText(activationHint)).toBeVisible();
    await expect(page.getByLabel(nameLabel)).not.toBeVisible();
  });

  // #300 / AUT-05: a duplicate address gets the same neutral 202 as a fresh
  // registration — no account-enumeration signal.
  test('Positive: existing e-mail shows the neutral activation message, not an error', async ({
    page,
  }) => {
    const nameInput = page.getByLabel(nameLabel);
    await nameInput.click();
    await nameInput.fill('Jan Testowy');
    await expect(nameInput).toHaveValue('Jan Testowy');
    await page.getByLabel(emailLabel).fill('student1@dev.local');
    await page.getByLabel(passwordLabel).fill('Passw0rd123!');

    await page.getByRole('button', { name: submitButton }).click();

    await expect(page.getByText(successHeading)).toBeVisible();
    await expect(page.getByText(activationHint)).toBeVisible();
    await expect(page.getByText(/INTERNAL_SERVER/)).toHaveCount(0);
  });
});
