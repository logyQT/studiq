import { expect, test } from '#test/e2e/fixtures/tenant';

/**
 * A phone must not zoom the product.
 *
 * The study and quiz screens are fixed full-height rows, so a zoomed page clips
 * their bottom controls and pushes dialog actions off screen. Two gates block
 * it, and both are asserted on the served document rather than on the source
 * object:
 *
 * - the `viewport` meta tag (`maximum-scale=1`, `user-scalable=no`);
 * - `touch-action: pan-x pan-y` on `html` and `body`, because iOS Safari
 *   ignores `user-scalable=no` since iOS 10.
 *
 * iOS still zooms a focused text field whose font is below 16px, whatever the
 * meta tag says, so the second test pins the search field at that size.
 */
test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

test('the served document blocks pinch and double-tap zoom', async ({ page }) => {
  await page.goto('/');

  const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
  expect(viewport, 'the document names its zoom limits').toBeTruthy();
  expect(viewport).toContain('maximum-scale=1');
  expect(viewport).toContain('user-scalable=no');

  const touchAction = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).touchAction,
    body: getComputedStyle(document.body).touchAction,
  }));
  expect(touchAction.html, 'the document root refuses pinch zoom').toBe('pan-x pan-y');
  expect(touchAction.body, 'the body refuses pinch zoom').toBe('pan-x pan-y');
});

test('a text field a phone can focus keeps the 16px iOS does not zoom', async ({
  page,
  loginAs,
}) => {
  await loginAs('student');
  await page.goto('/app');
  await page.keyboard.press('ControlOrMeta+k');

  const input = page.locator('[data-slot="command-input"]');
  await expect(input, 'the search dialog renders its field').toBeVisible();

  const fontSize = await input.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).fontSize),
  );
  expect(
    fontSize,
    `the focused field renders at ${fontSize}px; iOS zooms the page below 16px`,
  ).toBeGreaterThanOrEqual(16);
});
