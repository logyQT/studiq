import { expect, test, type Page } from '@playwright/test';

/**
 * PUB-01 — Strona główna (/): dla gościa bez sesji.
 *
 * Prerequisite: no session, Polish locale. The landing page is public and its
 * acceptance criteria are the anonymous visitor's, so the case's isolated tenant
 * (`qa/cases/PUB-01.md::PUB-01::qa-shared`, seeded with
 * `bun scripts/qa-tenant.ts PUB-01`) is never signed in: no storage state, no
 * cookie, no fixture user. The spec asserts no tenant, plan or singleton row —
 * the pricing teaser is DB-driven, so it is checked by section and link only.
 *
 * Copy is deliberately not asserted. A Polish sentence lives in
 * `apps/web/src/i18n/messages/pl.json`; repeating it here would pin the string
 * rather than the page, and would go red the moment someone edits the wording
 * while every visitor-visible behaviour still works. What is pinned instead is
 * the contract a marketing page can actually break: section identity, the
 * heading outline, link targets, the locale, and a clean console.
 */

const SECTIONS = ['#hero', '#features', '#how-it-works', '#pricing', '#get-started'] as const;

/** Public destinations the visitor must be able to reach from the landing page. */
const HEADER_TARGETS = ['/features', '/pricing', '/login', '/register'] as const;
const FOOTER_TARGETS = ['/features', '/pricing', '/contact', '/privacy', '/terms'] as const;

/**
 * Collect browser-side failures so "the page loads without errors" is asserted,
 * not assumed. Only document responses are checked: QA runs a production build,
 * so asset noise is not part of this case.
 */
function watchForErrors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedDocuments: string[] = [];

  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('response', (response) => {
    if (response.request().resourceType() === 'document' && response.status() >= 400) {
      failedDocuments.push(`${response.status()} ${response.url()}`);
    }
  });

  return {
    expectClean() {
      expect(pageErrors, 'uncaught page errors').toEqual([]);
      expect(consoleErrors, 'console errors').toEqual([]);
      expect(failedDocuments, 'failed document responses').toEqual([]);
    },
  };
}

test.describe('PUB-01 — landing page for an anonymous visitor', () => {
  test('renders every section in Polish without browser errors', async ({ page }) => {
    const errors = watchForErrors(page);

    const response = await page.goto('/');
    expect(response?.status(), 'document status').toBe(200);

    // No session, default locale: the page must be Polish.
    await expect(page.locator('html')).toHaveAttribute('lang', 'pl');

    // Section identity — each marketing block is present and deep-linkable.
    for (const selector of SECTIONS) {
      await expect(page.locator(selector), selector).toBeVisible();
    }

    // One h1, owned by the hero. A second top-level heading flattens the outline
    // for screen readers and for search engines.
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('#hero h1')).toBeVisible();

    // Every section carries a heading, so the page has a navigable outline.
    for (const selector of SECTIONS) {
      await expect(page.locator(`${selector} :is(h1,h2,h3)`).first(), selector).toBeVisible();
    }

    // A section with no visible text means an empty message or a broken
    // conditional; a heading assertion passes on either, because the heading
    // still renders. The count is pinned first so a wrapper that moves sections
    // out of <main> fails loudly instead of shrinking this loop to nothing.
    const sections = page.locator('main section');
    await expect(sections, 'marketing sections').toHaveCount(SECTIONS.length);
    for (const [index, text] of (await sections.allInnerTexts()).entries()) {
      expect(text.trim(), `${SECTIONS[index]} renders text`).not.toBe('');
    }

    // --- No raw translation keys, no "undefined"/"NaN" placeholders -------
    // PricingPage is included because the pricing teaser renders its own
    // namespace inside this page.
    const body = await page.locator('body').innerText();
    expect(body, 'raw translation keys').not.toMatch(
      /\b(?:LandingPage|PricingPage|Navbar|Footer)\.[A-Za-z_]+/,
    );
    expect(body, 'literal undefined').not.toMatch(/\bundefined\b/);
    expect(body, 'literal NaN').not.toMatch(/\bNaN\b/);

    errors.expectClean();
  });

  test('every CTA and navigation link points at a public destination', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('/');

    // The two sales CTAs must expose an accessible name: an icon-only link with
    // no label is unusable with a screen reader, and this is the one link the
    // visitor is meant to find.
    for (const selector of ['#hero a', '#get-started a']) {
      await expect(page.locator(selector).first(), `${selector} exists`).toBeVisible();
      for (const link of await page.locator(selector).all()) {
        await expect(link, `${selector} link name`).toHaveAccessibleName(/.+/);
      }
    }

    const header = page.locator('header');
    for (const href of HEADER_TARGETS) {
      await expect(header.locator(`a[href="${href}"]`).first(), href).toBeVisible();
    }

    // Primary action first: a screen reader reaches "sign up" before the tour.
    const heroLinks = page.locator('#hero a');
    await expect(heroLinks).toHaveCount(2);
    await expect(heroLinks.nth(0)).toHaveAttribute('href', '/register?intent=start-learning');
    await expect(heroLinks.nth(1)).toHaveAttribute('href', '/features');

    await expect(page.locator('#get-started a').first()).toHaveAttribute(
      'href',
      '/register?intent=start-learning',
    );
    await expect(page.locator('#pricing a[href="/pricing"]').first()).toBeVisible();

    const footer = page.locator('footer');
    for (const href of FOOTER_TARGETS) {
      await expect(footer.locator(`a[href="${href}"]`).first(), href).toBeVisible();
    }

    errors.expectClean();
  });

  /**
   * The preview is the product's own review card, so rating it advances it: the
   * rated card leaves the DOM and the next fixture mounts on its question side.
   * Swapping the fixture text in place instead would animate the incoming card's
   * answer face from the outgoing card's opacity, showing an answer before its
   * question. Nothing here reads copy, so a translation cannot break the test.
   */
  test('rating replaces the preview card instead of swapping its text', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('/');

    const card = page.locator('#features fieldset');
    await expect(card).toHaveCount(1);
    const rated = await card.elementHandle();

    await card.click();
    // 3 is „Dobrze” in every locale — the shortcut attribute is the stable handle.
    await page.locator('#features [aria-keyshortcuts="3"]').click();

    // `AnimatePresence mode="wait"` finishes the outgoing card's exit before the
    // next one mounts; either way the rated element must not survive as the card.
    await expect
      .poll(() => rated.evaluate((element) => element.isConnected), { timeout: 3000 })
      .toBe(false);
    await expect(card).toHaveCount(1);
    // The next card starts on its question side, so its ratings are inert again.
    await expect(page.locator('#features [aria-keyshortcuts="3"]')).toBeDisabled();

    errors.expectClean();
  });

  /**
   * The rating buttons advertise the session's 1–4 shortcuts, so this surface has to
   * answer them: the listener that makes them work lives in the study session, which
   * the landing does not mount. It is scoped to the preview, so the digits rate a
   * revealed card while the visitor is in the band — and leave the rest of the page
   * alone — instead of a window listener taking keys from the whole landing.
   */
  test('the advertised 1–4 keys rate a revealed preview card', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('/');

    const card = page.locator('#features fieldset');
    await expect(card).toHaveCount(1);
    const rated = await card.elementHandle();

    // Enter is the card's own reveal key; 3 is „Dobrze” in every locale, and the
    // shortcut attribute is the stable handle for the button it stands for.
    await card.press('Enter');
    await page.keyboard.press('3');

    await expect
      .poll(() => rated.evaluate((element) => element.isConnected), { timeout: 3000 })
      .toBe(false);
    await expect(card).toHaveCount(1);
    await expect(page.locator('#features [aria-keyshortcuts="3"]')).toBeDisabled();

    errors.expectClean();
  });

  /**
   * The row is the answer's hit target, not the 16px radio: the label contains the
   * control and the browser forwards a click on the row — padding included — to it.
   * Put the radio beside the row instead and the border and the padding go dead
   * while the component still renders, which no type or unit test here can see.
   *
   * The point is therefore off-centre, inside the row's own `p-3` padding and clear
   * of both the radio and the option's text, so a pass cannot come from hitting the
   * control. The answer is read back from the radio's own state, not from the row
   * that was clicked, and the footer and the rating card stay untouched: this is the
   * answer row on its own, not the rating flow.
   */
  test("clicking an option row's padding selects that answer", async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('/');

    const group = page.locator('#hero [data-slot="radio-group"]');
    await expect(group, 'the hero preview asks one multiple-choice question').toHaveCount(1);

    const row = group.locator('label').nth(1);
    const radio = group.getByRole('radio').nth(1);
    await expect(radio, 'the option starts unselected').not.toBeChecked();

    await row.scrollIntoViewIfNeeded();
    const rowBox = await row.boundingBox();
    const radioBox = await radio.boundingBox();
    const textBox = await row.locator('span').first().boundingBox();
    expect(rowBox, 'the option row has a box').not.toBeNull();
    expect(radioBox, 'the radio has a box').not.toBeNull();
    expect(textBox, 'the option text has a box').not.toBeNull();

    // 5px in from the row's border is still inside its 12px padding.
    const point = { x: rowBox!.x + rowBox!.width - 5, y: rowBox!.y + rowBox!.height - 5 };
    expect(point.x, 'the click lands right of the radio').toBeGreaterThan(
      radioBox!.x + radioBox!.width,
    );
    expect(point.y, "the click lands below the option's text").toBeGreaterThan(
      textBox!.y + textBox!.height,
    );

    await page.mouse.click(point.x, point.y);

    await expect(radio, "the row's padding selected its radio").toBeChecked();
    await expect(
      group.getByRole('radio', { checked: true }),
      'exactly one option in the group is selected',
    ).toHaveCount(1);

    errors.expectClean();
  });
});
