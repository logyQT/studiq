import type { Locator, Page } from '@playwright/test';
import { expect, test } from '#test/e2e/fixtures/tenant';

/**
 * The installed-app status bar (#1259).
 *
 * iOS draws the status bar as a translucent system material over the page, and
 * `viewport-fit: cover` lets the page paint underneath it. The shell header has
 * to be an opaque, positioned layer there, because an in-flow header makes the
 * material sample the paper grain behind it. A browser in CI reports no inset at
 * all, so both sides are measured: the design value with no inset, then the inset
 * once it is substituted. CI runs Chromium and Firefox; the defect lives in
 * WebKit, which is opt-in (`E2E_INCLUDE_WEBKIT=1`).
 */
const SAFE_TOP = 59;
const CONTROL_ROW_HEIGHT = 56;

async function substituteSafeTop(page: Page): Promise<void> {
  await page.addStyleTag({ content: `:root{--safe-top:${SAFE_TOP}px}` });
}

async function boxTop(locator: Locator, subject: string): Promise<number> {
  await expect(locator, subject).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${subject} is rendered`).not.toBeNull();
  return box!.y;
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

  const band = await header.evaluate((element) => {
    const styles = getComputedStyle(element);
    return {
      position: styles.position,
      zIndex: styles.zIndex,
      background: styles.backgroundColor,
    };
  });
  // The blur clears only when the band is its own stacked layer: an in-flow
  // header makes the material sample the grain behind it instead. Both parts are
  // asserted, because either one alone leaves the mechanism unpinned.
  expect(band.position, 'the band must be a layer, not flow paint').not.toBe('static');
  expect(band.zIndex, 'the band must stack above the page content').not.toBe('auto');
  // Opaque, not a tint: a translucent band would pass a "not transparent" check
  // and still let the grain through to the material.
  expect(band.background, 'the band must be opaque, not a tint').not.toMatch(
    /rgba\(|transparent|\//,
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
