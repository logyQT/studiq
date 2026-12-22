import { expect, test } from '@playwright/test';
import { t } from '#test/e2e/utils';

const heading = t('LoginPage.header');
const emailLabel = t('LoginPage.email_label');
const passwordLabel = t('LoginPage.password_label');
const submitButton = t('LoginPage.login_button');

const PASSWORD = 'pass';

const USERS = [
  {
    role: 'manager',
    email: 'manager@dev.local',
    redirectUrl: /\/manage/,
  },
  {
    role: 'educator',
    email: 'teacher1@dev.local',
    redirectUrl: /\/edu/,
  },
  {
    role: 'student',
    email: 'student1@dev.local',
    redirectUrl: /\/app/,
  },
] as const;

test.describe('Login Flow', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByText(heading).first()).toBeVisible();
  });

  for (const user of USERS) {
    test(`Positive [${user.role}]: successful login redirects to correct page`, async ({
      page,
    }) => {
      const emailInput = page.getByLabel(emailLabel);
      await emailInput.click();
      await emailInput.fill(user.email);
      await expect(emailInput).toHaveValue(user.email);
      await page.getByLabel(passwordLabel).fill(PASSWORD);
      await page.getByRole('button', { name: submitButton }).click();

      await expect(page).toHaveURL(user.redirectUrl);
      await expect(page.getByText(heading).first()).not.toBeVisible();
    });
  }
});

/** Student with a classroom org, so `useOrgs` auto-selects after login. */
const DEEP_LINK_EMAIL = 'student-classroom@dev.local';
const DEEP_LINK_PATH = '/app/study/quiz';

test.describe('Login deep link (#458)', () => {
  test('lands on ?next= with the quiz gate enabled and no stale 401', async ({ page, context }) => {
    test.setTimeout(120_000);

    // Every user-scoped fetch that used to 401 pre-auth and poison the cache.
    const userScoped: { path: string; status: number }[] = [];
    const USER_SCOPED_PATHS = [
      '/api/v1/me/entitlements',
      '/api/v1/me/orgs',
      '/api/v1/me/permissions',
    ];
    page.on('response', (res) => {
      const pathname = new URL(res.url()).pathname;
      if (USER_SCOPED_PATHS.includes(pathname)) {
        userScoped.push({ path: pathname, status: res.status() });
      }
    });

    const orgSwitch = page
      .waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname === '/api/v1/me/orgs/switch',
        { timeout: 15_000 },
      )
      .catch(() => null);

    await page.goto(`/login?next=${DEEP_LINK_PATH}`);
    await expect(page.getByText(heading).first()).toBeVisible();

    await page.getByLabel(emailLabel).click();
    await page.getByLabel(emailLabel).fill(DEEP_LINK_EMAIL);
    await expect(page.getByLabel(emailLabel)).toHaveValue(DEEP_LINK_EMAIL);
    await page.getByLabel(passwordLabel).fill(PASSWORD);
    await page.getByRole('button', { name: submitButton }).click();

    await page.waitForURL(new RegExp(`${DEEP_LINK_PATH}$`));

    const switchResponse = await orgSwitch;
    if (switchResponse) expect(switchResponse.status()).toBe(200);
    await expect
      .poll(async () => (await context.cookies()).some((c) => c.name === 'active_org_id'), {
        timeout: 5_000,
      })
      .toBe(true);

    await page.waitForTimeout(750);
    await expect(page).toHaveURL(new RegExp(`${DEEP_LINK_PATH}$`));

    expect(userScoped.filter((r) => r.status === 401)).toEqual([]);
    expect(
      userScoped.filter((r) => r.path === '/api/v1/me/entitlements' && r.status === 200),
    ).not.toEqual([]);

    const openOnly = page.locator('#quiz-type-open');
    await expect(openOnly).toBeVisible();
    await openOnly.click();
    await expect(openOnly).toHaveAttribute('aria-checked', 'true');

    const generate = page.getByRole('button', { name: t('AppFlashcardStudyPage.generate_quiz') });
    await expect(generate).toBeEnabled();
    await expect(page.getByRole('button', { name: /^Upgrade$/ })).toHaveCount(0);

    await page.goto(`/login?next=${DEEP_LINK_PATH}`);
    await expect(page).toHaveURL(new RegExp(`${DEEP_LINK_PATH}$`));
    await expect(page.locator('#quiz-type-open')).toBeVisible();
  });
});
