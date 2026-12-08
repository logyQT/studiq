import type { Locator, Page } from '@playwright/test';
import { expect, test } from '#test/e2e/fixtures/tenant';

/**
 * The installed-app status bar (#1259).
 *
 * iOS draws the status bar as a translucent system material over the page, and
 * `viewport-fit: cover` lets the page paint underneath it. Two things keep the
 * band legible: the surface at y=0 is opaque and flat, and no copy sits inside
 * the band. A browser in CI reports no inset at all, so both sides are measured —
 * the design value with no inset, then the inset once it is substituted. These
 * tests pin what the app does with the value, not what the device reports.
 */
const SAFE_TOP = 59;
const CONTROL_ROW_HEIGHT = 56;

/**
 * Each breakpoint of the auth pages' padding ladder and the top edge it gives
 * with no inset (`p-content-safe-top`, plus `lg:p-12` on `/register`).
 */
const LOGIN_WIDTHS = [
  { width: 375, designTop: 16 },
  { width: 700, designTop: 24 },
  { width: 900, designTop: 32 },
  { width: 1280, designTop: 32 },
] as const;

const REGISTER_WIDTHS = [
  { width: 375, designTop: 16 },
  { width: 700, designTop: 24 },
  { width: 900, designTop: 32 },
  { width: 1280, designTop: 48 },
] as const;

async function substituteSafeTop(page: Page): Promise<void> {
  await page.addStyleTag({ content: `:root{--safe-top:${SAFE_TOP}px}` });
}

async function boxTop(locator: Locator, subject: string): Promise<number> {
  await expect(locator, subject).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${subject} is rendered`).not.toBeNull();
  return box!.y;
}

async function paddingTop(locator: Locator): Promise<string> {
  return locator.evaluate((element) => getComputedStyle(element).paddingTop);
}

test('the shell header paints the status band and keeps its controls below it', async ({
  page,
  loginAs,
}) => {
  await loginAs('student');
  await page.goto('/app');

  const header = page.locator('header').first();
  await expect(header).toBeVisible();

  // Without an inset the row keeps its 56px and the band adds nothing above it.
  const row = header.locator('> div').first();
  const plainBox = await header.boundingBox();
  expect(plainBox, 'the shell header is rendered').not.toBeNull();
  const plainRowBox = await row.boundingBox();
  expect(plainRowBox, 'the control row is rendered').not.toBeNull();
  expect(plainRowBox!.height, 'the control row keeps its height').toBe(CONTROL_ROW_HEIGHT);

  await substituteSafeTop(page);

  const background = await header.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(background, 'the band needs a surface that covers what it sits on').not.toBe(
    'rgba(0, 0, 0, 0)',
  );
  expect(background, 'the band needs a surface that covers what it sits on').not.toBe(
    'transparent',
  );

  // The header is the surface at y=0 and spans the inset plus the row; the row
  // inside it is what has to clear the band.
  const headerBox = await header.boundingBox();
  expect(headerBox, 'the shell header is rendered').not.toBeNull();
  expect(headerBox!.y, 'the band is painted from the top of the page').toBe(0);
  expect(headerBox!.height, 'the inset adds the band above the row').toBe(
    plainBox!.height + SAFE_TOP,
  );

  expect(
    await boxTop(row, 'the control row'),
    'the row starts at the inset',
  ).toBeGreaterThanOrEqual(SAFE_TOP);

  const control = row.getByRole('button').first();
  expect(
    await boxTop(control, 'the first header control'),
    'the first control is out of the band',
  ).toBeGreaterThanOrEqual(SAFE_TOP);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('the sidebar sheet keeps its first row below the status band', async ({ page, loginAs }) => {
    await loginAs('student');
    await page.goto('/app');

    await page.locator('[data-slot="sidebar-trigger"]').first().click();

    const sheet = page.locator('[data-slot="sidebar"][data-mobile="true"]');
    await expect(sheet).toBeVisible();
    const sheetHeader = sheet.locator('[data-slot="sidebar-header"]');
    // The sheet slides in horizontally; measure the row once it has settled.
    await sheet.evaluate((element) =>
      Promise.allSettled(
        element.getAnimations({ subtree: true }).map((animation) => animation.finished),
      ),
    );
    expect(
      await boxTop(sheetHeader, 'the sheet header'),
      'no inset, the sheet starts at the top of the page',
    ).toBe(0);

    await substituteSafeTop(page);
    expect(
      await boxTop(sheetHeader, 'the sheet header'),
      'the sheet header is out of the band',
    ).toBeGreaterThanOrEqual(SAFE_TOP);
  });
});

test('the login page keeps its first line below the status band', async ({ page }) => {
  await page.goto('/login');
  const wordmark = page.getByRole('link', { name: 'StudiQ' }).first();
  await expect(wordmark).toBeVisible();

  for (const { width, designTop } of LOGIN_WIDTHS) {
    await page.setViewportSize({ width, height: 812 });
    expect(
      await boxTop(wordmark, 'the login wordmark'),
      `the login wordmark keeps the design padding at ${width}px`,
    ).toBe(designTop);
  }

  await substituteSafeTop(page);

  for (const { width } of LOGIN_WIDTHS) {
    await page.setViewportSize({ width, height: 812 });
    expect(
      await boxTop(wordmark, 'the login wordmark'),
      `the login wordmark at ${width}px sits in the band`,
    ).toBeGreaterThanOrEqual(SAFE_TOP);
  }
});

test('the register page keeps its first line below the status band', async ({ page }) => {
  await page.goto('/register');
  const wordmark = page.getByRole('link', { name: 'StudiQ' }).first();
  const paperColumn = page.locator('main > *').nth(1);
  await expect(wordmark).toBeVisible();

  for (const { width, designTop } of REGISTER_WIDTHS) {
    await page.setViewportSize({ width, height: 812 });
    expect(
      await boxTop(wordmark, 'the register wordmark'),
      `the register wordmark keeps the design padding at ${width}px`,
    ).toBe(designTop);
  }

  await substituteSafeTop(page);

  for (const { width } of REGISTER_WIDTHS) {
    await page.setViewportSize({ width, height: 812 });
    expect(
      await boxTop(wordmark, 'the register wordmark'),
      `the register wordmark at ${width}px sits in the band`,
    ).toBeGreaterThanOrEqual(SAFE_TOP);
  }

  // The form column's own copy is centred, so its top edge cannot be measured
  // through its content: the reserved padding is the evidence that it clears the
  // band too.
  await page.setViewportSize({ width: 1280, height: 812 });
  expect(await paddingTop(paperColumn), 'the form column reserves the inset').toBe(`${SAFE_TOP}px`);
});
