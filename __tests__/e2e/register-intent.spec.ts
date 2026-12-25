import type { Browser, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { createTypedServiceClient } from '#test/integration/test-utils';

/**
 * The CTA intent survives registration and activation as a first-run hint
 * (#1192, addendum r1). The account is untyped at activation and lands on
 * `/setup`; the served shell reads the intent from `/setup/state`.
 */
test.setTimeout(90_000);

const PASSWORD = 'IntentPass1!';

async function register(page: Page, intent: string): Promise<string> {
  const email = `intent_${crypto.randomUUID()}@example.com`;
  await page.goto(`/register?intent=${encodeURIComponent(intent)}`);

  await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
  // ADR-0016 §4.5: no persona control on the register form.
  await expect(page.getByRole('combobox')).toHaveCount(0);

  await page.getByLabel(t('RegisterPage.name_label')).fill('Ada Intent');
  await page.getByLabel(t('RegisterPage.email_label')).fill(email);
  await page.getByLabel(t('RegisterPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('RegisterPage.register_button') }).click();
  await expect(page.getByText(t('RegisterPage.SUCCESS_ACTIVATION_LINK_SENT'))).toBeVisible();

  return email;
}

/** Activates through the confirmation template's `next=/setup` in a fresh context. */
async function activate(page: Page, browser: Browser, email: string): Promise<Page> {
  const origin = new URL(page.url()).origin;
  const { data, error } = await createTypedServiceClient().auth.admin.generateLink({
    type: 'signup',
    email,
    password: PASSWORD,
  });
  expect(error).toBeNull();
  const tokenHash = data.properties?.hashed_token;
  expect(tokenHash, 'hashed_token for the signup link').toBeTruthy();

  const other = await browser.newContext();
  const mail = await other.newPage();
  await mail.goto(
    `${origin}/auth/callback?token_hash=${encodeURIComponent(tokenHash!)}&type=signup&next=/setup`,
  );
  await expect(mail).toHaveURL(/\/setup$/, { timeout: 20_000 });
  return mail;
}

test('university-plan marks the institution link, keeps the cards, and a join intent suppresses the mark', async ({
  page,
  browser,
}) => {
  const email = await register(page, 'university-plan');
  const mail = await activate(page, browser, email);

  await expect(mail.getByRole('heading', { name: t('Setup.type.title') })).toBeVisible();
  await expect(mail.getByText(t('Setup.type.institution_mark'))).toBeVisible();
  await expect(mail.getByRole('button', { name: t('Setup.type.student_title') })).toBeVisible();
  await expect(mail.getByRole('button', { name: t('Setup.type.educator_title') })).toBeVisible();

  // The marked link is still the transition: manager, create preselected, Next opens the form.
  await mail.getByRole('button', { name: t('Setup.type.institution') }).click();
  await expect(mail.getByRole('heading', { name: t('Setup.action.staff_title') })).toBeVisible();
  await expect(mail.getByText(t('Setup.action.selected'))).toBeVisible();
  await mail.getByRole('button', { name: t('Setup.action.next') }).click();
  await expect(mail.getByRole('heading', { name: t('Setup.create.manager_title') })).toBeVisible();

  // A join intent suppresses the mark and the page stays on the type step without a token.
  await mail.goto(`${new URL(mail.url()).origin}/setup?intent=join`);
  await expect(mail.getByRole('heading', { name: t('Setup.type.title') })).toBeVisible();
  await expect(mail.getByText(t('Setup.type.institution_mark'))).toHaveCount(0);

  await mail.context().close();
});

test('a start-quiz student skips to Done and lands on /app/study/quiz', async ({
  page,
  browser,
}) => {
  const email = await register(page, 'start-quiz');
  const mail = await activate(page, browser, email);

  await expect(mail.getByRole('heading', { name: t('Setup.type.title') })).toBeVisible();
  await mail.getByRole('button', { name: t('Setup.type.student_title') }).click();
  await expect(mail.getByRole('heading', { name: t('Setup.action.student_title') })).toBeVisible();

  await mail.getByRole('button', { name: t('Setup.action.skip') }).click();
  await expect(mail.getByRole('heading', { name: t('Setup.done.title') })).toBeVisible();
  const doneButton = mail.getByRole('button', { name: t('Setup.done.student_button') });
  await expect(doneButton).toBeVisible();
  await expect(mail.getByRole('button', { name: t('Setup.done.plan_button') })).toHaveCount(0);

  await doneButton.click();
  await expect(mail).toHaveURL(/\/app\/study\/quiz$/, { timeout: 20_000 });

  await mail.context().close();
});

test('a university-plan manager creates a space, then Done lands on /manage/upgrade', async ({
  page,
  browser,
}) => {
  const email = await register(page, 'university-plan');
  const mail = await activate(page, browser, email);

  await expect(mail.getByRole('heading', { name: t('Setup.type.title') })).toBeVisible();
  await mail.getByRole('button', { name: t('Setup.type.institution') }).click();
  await expect(mail.getByRole('heading', { name: t('Setup.action.staff_title') })).toBeVisible();
  await mail.getByRole('button', { name: t('Setup.action.next') }).click();
  await expect(mail.getByRole('heading', { name: t('Setup.create.manager_title') })).toBeVisible();

  await mail
    .getByLabel(t('Setup.create.manager_label'))
    .fill(`Instytucja ${crypto.randomUUID().slice(0, 8)}`);
  await mail.getByRole('button', { name: t('Setup.create.submit') }).click();

  await expect(mail.getByRole('heading', { name: t('Setup.done.title') })).toBeVisible({
    timeout: 20_000,
  });
  const planButton = mail.getByRole('button', { name: t('Setup.done.plan_button') });
  await expect(planButton).toBeVisible();
  await planButton.click();

  await expect(mail).toHaveURL(/\/manage\/upgrade$/, { timeout: 20_000 });
  await expect(mail.getByRole('heading', { name: t('UpgradePage.title') })).toBeVisible();

  await mail.context().close();
});

test('a plan:<key> student skip lands on /app/upgrade, then a returning /setup ignores the intent', async ({
  page,
  browser,
}) => {
  const email = await register(page, 'plan:plus');
  const mail = await activate(page, browser, email);

  await expect(mail.getByRole('heading', { name: t('Setup.type.title') })).toBeVisible();
  await mail.getByRole('button', { name: t('Setup.type.student_title') }).click();
  await expect(mail.getByRole('heading', { name: t('Setup.action.student_title') })).toBeVisible();
  await mail.getByRole('button', { name: t('Setup.action.skip') }).click();

  await expect(mail.getByRole('heading', { name: t('Setup.done.title') })).toBeVisible();
  const planButton = mail.getByRole('button', { name: t('Setup.done.plan_button') });
  await expect(planButton).toBeVisible();
  await planButton.click();

  await expect(mail).toHaveURL(/\/app\/upgrade$/, { timeout: 20_000 });
  await expect(mail.getByRole('heading', { name: t('UpgradePage.title') })).toBeVisible();

  // A returning visit reads setup_completed_at, so the stored intent is ignored.
  const origin = new URL(mail.url()).origin;
  await mail.goto(`${origin}/setup`);
  await expect(mail.getByRole('heading', { name: t('Setup.done.title') })).toBeVisible();
  await expect(mail.getByRole('button', { name: t('Setup.done.plan_button') })).toHaveCount(0);
  const homeButton = mail.getByRole('button', { name: t('Setup.done.student_button') });
  await expect(homeButton).toBeVisible();
  await homeButton.click();
  await expect(mail).toHaveURL(/\/app$/, { timeout: 20_000 });

  await mail.context().close();
});
