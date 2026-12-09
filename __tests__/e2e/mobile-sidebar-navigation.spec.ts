import type { Page } from '@playwright/test';
import { expect, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';

/**
 * The phone sidebar is a sheet (#1878). Tapping a destination inside it
 * navigates, and the sheet must be gone before the destination answers the next
 * tap — otherwise the page renders behind the scrim. It must also survive an
 * open that changes nothing, or the trigger would open and close in one frame.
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
  // what proves the destination is interactive in one tap.
  await page.getByRole('button', { name: t('AppFlashcardDecksPage.new_deck') }).tap();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('the sheet survives an open that changes nothing, and one after a closed navigation', async ({
  page,
  loginAs,
}) => {
  await loginAs('student');
  await openSheet(page);

  // A beat past the open animation: an effect that closed on every run has
  // dismissed the sheet here, before any destination was tapped.
  await page.waitForTimeout(500);
  await expect(sheet(page)).toBeVisible();

  // Navigate with the sheet closed, then open it again. The recorded pathname
  // must follow that navigation, or the next open looks like a change and is
  // dismissed in the same frame it appears.
  await sheet(page).locator('[data-nav-id="app.topics"]').tap();
  await expect(page).toHaveURL(/\/app\/topics$/);
  await expect(sheet(page)).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/app$/);

  await openSheet(page);
  await page.waitForTimeout(500);
  await expect(sheet(page)).toBeVisible();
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
