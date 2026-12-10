import type { Page } from '@playwright/test';
import { expect, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';

/**
 * The phone sidebar is a sheet (#1878). Tapping a destination inside it
 * navigates, and the sheet must be gone before the destination answers the next
 * tap — otherwise the page renders behind the scrim. It must also survive an
 * open that changes nothing, or the trigger would open and close in one frame.
 * A scope switch is the other way out: it can land on the area it was made from,
 * so no pathname changes to report it (#1889).
 *
 * `hasTouch` is what `page.tap()` needs, so every step taps the way a finger
 * does instead of clicking.
 */
test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

const PASSWORD = 'pass';

function sheet(page: Page) {
  return page.locator('[data-slot="sidebar"][data-mobile="true"]');
}

/** The header trigger, then the sheet it opens. */
async function openSheet(page: Page) {
  await page.locator('[data-slot="sidebar-trigger"]').tap();
  await expect(sheet(page)).toBeVisible();
}

/**
 * The org switcher's trigger: the first header button, which is the element that
 * owns the active org (#1889).
 */
function orgSwitcher(page: Page) {
  return sheet(page).locator('[data-sidebar="header"] [data-sidebar="menu-button"]').first();
}

/**
 * The two orgs the seeded manager belongs to (`supabase/seeds/01_seed.sql`). The
 * manager holds a staff role in both, so each switch resolves to `/manage` — the
 * page the switch was made from, which is why no pathname change reports it.
 */
const MANAGER_ORGS = ['WSB Merito', 'UE Wrocław'];

async function managerOrgToSwitchTo(page: Page): Promise<string> {
  const text = await orgSwitcher(page).innerText();
  const active = MANAGER_ORGS.find((name) => text.includes(name));
  const other = MANAGER_ORGS.find((name) => name !== active);
  if (!active || !other) {
    throw new Error(`the org switcher names no seeded org, so nothing can be switched: "${text}"`);
  }
  return other;
}

/**
 * Login for a seeded demo account. The tenant fixture's users hold no org role,
 * so `/manage` has no destination to tap for them; every `/manage` spec logs in
 * as the seeded manager instead.
 */
async function loginDemoManager(page: Page) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill('manager@dev.local');
  await page.getByLabel(t('LoginPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('LoginPage.login_button') }).tap();
  // The landing chain (document → /dashboard → orgs/permissions → area) outlives
  // Playwright's 6 s navigation budget.
  await page.waitForURL(/\/manage(\/|$)/, { timeout: 15_000 });
}

test('a destination tapped on /app closes the sheet and answers the next tap', async ({
  page,
  loginAs,
}) => {
  await loginAs('student');
  await openSheet(page);

  await sheet(page).locator('[data-nav-id="app.decks"]').tap();

  await expect(page).toHaveURL(/\/app\/flashcards$/);
  await expect(sheet(page)).toBeHidden();

  // The open sheet's scrim would swallow this tap, so the dialog appearing is
  // what proves the destination is interactive in one tap. The floating create
  // button is the one control with no empty-state twin.
  await page.locator('[data-mobile-create]').tap();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('the sheet survives an open that changes nothing', async ({ page, loginAs }) => {
  await loginAs('student');
  await openSheet(page);

  // A beat past the open animation: an effect that closed on every run has
  // dismissed the sheet here, before any destination was tapped.
  await page.waitForTimeout(500);
  await expect(sheet(page)).toBeVisible();
});

test('a tap on the current page item closes the sheet and keeps the URL', async ({
  page,
  loginAs,
}) => {
  await loginAs('student');
  await openSheet(page);

  // `/app` is already the destination, so this tap changes no pathname. Only the
  // tap itself can close the sheet, or the tap reads as broken.
  await sheet(page).locator('[data-nav-id="app.overview"]').tap();

  await expect(sheet(page)).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);
});

test('a tap on a control that is not a link keeps the sheet open', async ({ page, loginAs }) => {
  await loginAs('student');
  await openSheet(page);

  // The user menu is a button in the sheet footer. It opens its own drawer, and
  // that drawer is not a destination, so the sheet must stay underneath it.
  const userMenu = sheet(page).locator('[data-sidebar="footer"] [data-sidebar="menu-button"]');
  await expect(userMenu).toBeEnabled();
  await userMenu.tap();

  // A beat past the close animation: a handler that closed on every tap has
  // dismissed the sheet by now, while the exit transition still showed it.
  await page.waitForTimeout(500);
  await expect(sheet(page)).toBeVisible();
  // The drawer proves the tap registered: without it, a tap that missed would
  // pass this test the same way.
  await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();
});

test('a navigation while the sheet is closed does not dismiss the next open', async ({
  page,
  loginAs,
}) => {
  await loginAs('student');
  await expect(sheet(page)).toBeHidden();

  // Move with the sheet closed, through page content rather than the sheet, then
  // open it. The recorded pathname must follow that move, or the open is
  // compared against a stale path and closes in the frame it appears.
  await page.locator('main a[href="/app/flashcards"]').first().tap();
  await expect(page).toHaveURL(/\/app\/flashcards$/);

  await openSheet(page);
  await page.waitForTimeout(500);
  await expect(sheet(page)).toBeVisible();

  // The same comparison is what back/forward needs: a history move under the open
  // sheet is a pathname change, so the sheet leaves with it.
  await page.goBack();
  await expect(page).toHaveURL(/\/app$/);
  await expect(sheet(page)).toBeHidden();
});

test('a destination tapped on /edu closes the sheet and answers the next tap', async ({
  page,
  loginAs,
}) => {
  await loginAs('teacher');
  await openSheet(page);

  await sheet(page).locator('[data-nav-id="edu.groups"]').tap();

  await expect(page).toHaveURL(/\/edu\/groups$/);
  await expect(sheet(page)).toBeHidden();

  const firstGroup = page.getByRole('link', { name: 'Open group G1' });
  await expect(firstGroup).toBeVisible();
  await firstGroup.tap();
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();
});

test('a destination tapped on /manage closes the sheet and answers the next tap', async ({
  page,
}) => {
  await loginDemoManager(page);
  await openSheet(page);

  await sheet(page).locator('[data-nav-id="manage.members"]').tap();

  await expect(page).toHaveURL(/\/manage\/members$/);
  await expect(sheet(page)).toBeHidden();

  const row = page.getByRole('row', { name: /student1@dev\.local/ });
  await expect(row).toBeVisible();
  await row.getByRole('combobox').tap();
  await expect(page.getByRole('listbox')).toBeVisible();
});

test('a switch to the personal workspace on /app closes the sheet', async ({ page, loginAs }) => {
  await loginAs('student');
  await expect(page).toHaveURL(/\/app$/);
  await openSheet(page);

  await orgSwitcher(page).tap();
  await page.getByRole('menuitem', { name: t('DashboardLayout.personal_workspace') }).tap();

  // The personal workspace pushes `/app`, the page already on screen, so the
  // pathname changes nothing and only the switch itself can close the sheet.
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // Reopening starts from the id now in force, so the switch behind it is not
  // read a second time.
  await openSheet(page);
  await expect(orgSwitcher(page)).toContainText(t('DashboardLayout.personal_workspace'));
});

test('a switch between two orgs that both land on /manage closes the sheet', async ({ page }) => {
  await loginDemoManager(page);
  await openSheet(page);

  const otherOrg = await managerOrgToSwitchTo(page);
  await orgSwitcher(page).tap();
  await page.getByRole('menuitem', { name: new RegExp(otherOrg) }).tap();

  // Both orgs resolve to `/manage`, so this is the reported repro: the sheet
  // covered the overview of the org it had just switched to.
  await expect(sheet(page)).toBeHidden();
  expect(new URL(page.url()).pathname).toBe('/manage');

  await openSheet(page);
  await expect(orgSwitcher(page)).toContainText(otherOrg);
  await page.waitForTimeout(500);
  await expect(sheet(page)).toBeVisible();
});

test('opening the org switcher and dismissing it without a switch keeps the sheet open', async ({
  page,
  loginAs,
}) => {
  await loginAs('student');
  await openSheet(page);

  // A beat past the open animation: an effect that closed whenever it ran has
  // dismissed the sheet here, so the menu below would have no sheet to open in.
  await page.waitForTimeout(500);
  await expect(sheet(page)).toBeVisible();

  await orgSwitcher(page).tap();
  await expect(page.getByRole('menu')).toBeVisible();
  // Escape closes the menu only. The id underneath it did not change, which is
  // not a switch, so the sheet stays.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  await expect(sheet(page)).toBeVisible();
});

test('a sheet opened while the orgs load stays open when they arrive', async ({
  page,
  loginAs,
}) => {
  await loginAs('student');
  // A cold load: the shell renders, the memberships are still in flight.
  await page.route(
    (url) => url.pathname === '/api/v1/me/orgs',
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await route.continue();
    },
  );

  await page.goto('/app');
  // The trigger is server-rendered but inert until hydration; a tap on the first
  // frame is lost and the sheet never opens.
  await page.waitForTimeout(500);
  await page.locator('[data-sidebar="trigger"]').tap();
  await expect(sheet(page)).toBeVisible();

  // Past the held payload: the landing organisation is not a switch.
  await page.waitForTimeout(3_500);
  await expect(sheet(page), 'the payload landing closed a sheet nobody switched').toBeVisible();
});
