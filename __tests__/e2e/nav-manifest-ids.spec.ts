import { expect, type Page, test } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { HEADER_IDS, NAV_MANIFEST, type NavId } from '@/lib/nav-manifest';

const PASSWORD = 'pass';

const APP_IDS: readonly NavId[] = [
  'app.overview',
  'app.learn',
  'app.cram',
  'app.quiz',
  'app.live',
  'app.decks',
  'app.topics',
  'app.questions',
  'app.assignments',
  'app.reports',
  'app.stats.content',
  'app.stats.results',
  'app.stats.activity',
];

const TEACHER_IDS: readonly NavId[] = [
  'edu.overview',
  'edu.decks',
  'edu.topics',
  'edu.questions',
  'edu.quizzes',
  'edu.assignments',
  'edu.reports',
  'edu.groups',
  'edu.stats.content',
  'edu.stats.results',
  'edu.stats.activity',
];

const MANAGE_IDS: readonly NavId[] = [
  'manage.overview',
  'manage.members',
  'manage.invites',
  'manage.groups',
  'manage.reports',
  'manage.roles',
  'manage.seats',
  'manage.settings',
];

const KNOWN_IDS: ReadonlySet<string> = new Set(NAV_MANIFEST.map((entry) => entry.id));

async function loginAs(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill(email);
  await page.getByLabel(t('LoginPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();
}

/**
 * The rendered sidebar ids. Every assertion reads `data-nav-id`, never a label,
 * so a copy change cannot turn this spec red (R48).
 */
async function sidebarIds(page: Page): Promise<string[]> {
  return page
    .locator('[data-slot="sidebar"] a[data-nav-id]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-nav-id') ?? ''));
}

async function expectSidebarIds(page: Page, ids: readonly NavId[]) {
  // The gates resolve after the shell mounts, so wait for the settled count
  // before reading the order.
  await expect(page.locator('[data-slot="sidebar"] a[data-nav-id]')).toHaveCount(ids.length);
  const rendered = await sidebarIds(page);
  expect(rendered).toEqual([...ids]);
  for (const id of rendered) expect(KNOWN_IDS.has(id), id).toBe(true);
}

test.describe('nav manifest ids', () => {
  test('a student sees the /app ids, and the header carries its own', async ({ page }) => {
    await loginAs(page, 'student1@dev.local');
    await page.waitForURL(/\/app(\/|$)/, { timeout: 15_000 });
    await expectSidebarIds(page, APP_IDS);

    // The marketing header is the second consumer: four dashboard links on `/`.
    await page.goto('/');
    await expect(page.locator('header a[data-nav-id]')).toHaveCount(HEADER_IDS.student.length);
    const headerIds = await page
      .locator('header a[data-nav-id]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-nav-id') ?? ''));
    expect(headerIds).toEqual([...HEADER_IDS.student]);
  });

  test('an educator sees the /edu ids', async ({ page }) => {
    await loginAs(page, 'teacher1@dev.local');
    await page.waitForURL(/\/edu(\/|$)/, { timeout: 15_000 });
    await expectSidebarIds(page, TEACHER_IDS);
  });

  test('a manager sees the /manage ids in both locales and on a phone', async ({ page }) => {
    await loginAs(page, 'manager@dev.local');
    await page.waitForURL(/\/manage(\/|$)/, { timeout: 15_000 });
    await expectSidebarIds(page, MANAGE_IDS);

    const origin = new URL(page.url()).origin;
    await page.context().addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: origin }]);
    await page.reload();
    await expectSidebarIds(page, MANAGE_IDS);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('[data-sidebar="trigger"]').click();
    await expectSidebarIds(page, MANAGE_IDS);
  });
});
