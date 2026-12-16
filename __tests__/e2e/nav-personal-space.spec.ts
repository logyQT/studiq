import { expect, type Page, test } from '@playwright/test';
import { t } from '#test/e2e/utils';

const PASSWORD = 'pass';

/**
 * The four surfaces that hold organization rows: empty for a caller with no
 * membership. The title key is the surface's own heading, so a member check
 * proves the page rendered instead of its 404.
 */
const SHARED_SURFACES = [
  { url: '/app/assignments', titleKey: 'AppAssignmentsPage.title' },
  { url: '/app/reports', titleKey: 'QuestionReports.page_title' },
  { url: '/edu/assignments', titleKey: 'EduAssignmentsPage.title' },
  { url: '/edu/reports', titleKey: 'QuestionReports.page_title' },
] as const;

async function loginAs(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill(email);
  await page.getByLabel(t('LoginPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();
}

/** The rendered sidebar ids. Reads `data-nav-id`, never a label (R48). */
async function sidebarIds(page: Page): Promise<string[]> {
  return page
    .locator('[data-slot="sidebar"] a[data-nav-id]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-nav-id') ?? ''));
}

test.describe('the personal-space nav gate', () => {
  test('a caller with no organization membership does not see the shared surfaces', async ({
    page,
  }) => {
    await loginAs(page, 'student3@dev.local');
    await page.waitForURL(/\/app(\/|$)/, { timeout: 15_000 });

    const ids = await sidebarIds(page);
    expect(ids.length, 'the sidebar rendered').toBeGreaterThan(0);
    expect(ids).not.toContain('app.assignments');
    expect(ids).not.toContain('app.reports');

    for (const { url, titleKey } of SHARED_SURFACES) {
      await page.goto(url);
      await expect(page.getByRole('heading', { name: '404' }), url).toBeVisible();
      await expect(page.getByRole('heading', { name: t(titleKey) }), url).toHaveCount(0);
    }
  });

  test('the first HTML of /app omits the shared entries for a zero-membership caller', async ({
    page,
  }) => {
    await loginAs(page, 'student3@dev.local');
    await page.waitForURL(/\/app(\/|$)/, { timeout: 15_000 });

    const response = await page.request.get('/app');
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).not.toContain('data-nav-id="app.assignments"');
    expect(html).not.toContain('data-nav-id="app.reports"');
  });

  test('a member who selects the personal workspace loses the shared surfaces', async ({
    page,
  }) => {
    await loginAs(page, 'student1@dev.local');
    await page.waitForURL(/\/(app|edu)(\/|$)/, { timeout: 15_000 });

    expect(await sidebarIds(page)).toContain('app.assignments');

    const trigger = page
      .locator('[data-slot="sidebar"] [data-sidebar="header"] [data-sidebar="menu-button"]')
      .first();
    await trigger.click();
    await page.getByRole('menuitem', { name: t('DashboardLayout.personal_workspace') }).click();

    // The switch lands on `/app`, the page already on screen, so only the
    // refreshed server tree can take the entries away.
    await expect.poll(async () => (await sidebarIds(page)).includes('app.assignments')).toBe(false);
    const ids = await sidebarIds(page);
    expect(ids).not.toContain('app.reports');

    for (const { url, titleKey } of SHARED_SURFACES) {
      await page.goto(url);
      await expect(page.getByRole('heading', { name: '404' }), url).toBeVisible();
      await expect(page.getByRole('heading', { name: t(titleKey) }), url).toHaveCount(0);
    }
  });

  test('a member keeps the shared surfaces and their pages render', async ({ page }) => {
    await loginAs(page, 'teacher1@dev.local');
    await page.waitForURL(/\/edu(\/|$)/, { timeout: 15_000 });

    const ids = await sidebarIds(page);
    expect(ids).toContain('edu.assignments');
    expect(ids).toContain('edu.reports');

    for (const { url, titleKey } of SHARED_SURFACES) {
      await page.goto(url);
      await expect(page.getByRole('heading', { name: '404' }), url).toHaveCount(0);
      await expect(page.getByRole('heading', { name: t(titleKey) }), url).toBeVisible();
    }
  });
});
