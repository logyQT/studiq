import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { json } from '#test/helpers/json';

/**
 * Hover is a desktop affordance (#1879).
 *
 * Two things must hold together, and each test needs the other to mean
 * anything: a tap on a touch screen must not leave a hover style behind, and a
 * control that appears only on hover must stay visible where nothing can hover.
 *
 * The touch cases run in a `hasTouch` context, which reports `hover: none` and
 * `pointer: coarse`; every case asserts that pair before it measures anything,
 * so a browser that silently kept hovering cannot pass. The desktop cases assert
 * the opposite pair and then prove the rule does fire, so a stylesheet with no
 * hover rule at all cannot pass the touch case by accident.
 *
 * `Emulation.setEmulatedMedia` does not switch `hover`/`pointer` in this
 * Chromium (the values come back unchanged), so the lever is
 * `Emulation.setTouchEmulationEnabled`, the same one Playwright's `hasTouch`
 * uses.
 */

const background = (element: Element) => getComputedStyle(element).backgroundColor;

async function media(page: Page) {
  return page.evaluate(() => ({
    noHover: matchMedia('(hover: none)').matches,
    canHover: matchMedia('(hover: hover)').matches,
    coarse: matchMedia('(pointer: coarse)').matches,
    fine: matchMedia('(pointer: fine)').matches,
  }));
}

/** The box a reveal wrapper draws: at opacity 0 it paints nothing, whatever its size. */
function revealBox(trigger: ReturnType<Page['getByRole']>) {
  return trigger.locator('xpath=..');
}

/** A deck with one card, so the list and the deck view both render a menu to check. */
async function createDeck(page: Page): Promise<string> {
  const deck = await page.request.post('/api/v1/flashcards/decks', { data: { name: 'Hover' } });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;
  const card = await page.request.post('/api/v1/flashcards', {
    data: { deckId: id, front: 'hover front', back: 'hover back' },
  });
  expect(card.ok(), await card.text()).toBe(true);
  return id;
}

test.describe('touch (375 px)', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test('a tap on a sidebar row leaves no hover background', async ({ page }) => {
    await signIn(page, 'student');
    await page.goto('/app');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    expect(await media(page), 'the context reports a non-hovering coarse pointer').toEqual({
      noHover: true,
      canHover: false,
      coarse: true,
      fine: false,
    });

    await page.locator('[data-sidebar="trigger"]').tap();
    const sheet = page.locator('[data-slot="sidebar"][data-mobile="true"]');
    await expect(sheet).toBeVisible();

    const row = sheet.locator('a[data-nav-id]:not([data-active="true"])').first();
    await expect(row).toBeVisible();
    const rest = await row.evaluate(background);

    // The tap is the phone's own input event. Cancelling the click keeps the
    // route (and the row) in place so the style can be read afterwards.
    await row.evaluate((element) =>
      element.addEventListener('click', (event) => event.preventDefault(), {
        capture: true,
        once: true,
      }),
    );
    await row.tap();

    // `:active` is the press, and it is meant to tint; wait for it to end.
    await expect
      .poll(() => row.evaluate((element) => element.matches(':active')), {
        message: 'the press ends',
      })
      .toBe(false);
    expect(await row.evaluate(background), 'the tap left no hover tint behind').toBe(rest);
  });

  test('a deck card menu stays visible where nothing can hover', async ({ page }) => {
    await signIn(page, 'student');
    // 768 px shows the grid card, whose menu is the hover-only corner.
    await page.setViewportSize({ width: 768, height: 1024 });
    await createDeck(page);
    await page.goto('/app/flashcards');
    expect((await media(page)).noHover, 'the context cannot hover').toBe(true);

    const trigger = page.getByRole('button', { name: /^More actions:/ }).first();
    await expect(revealBox(trigger)).toBeVisible();
    await expect(revealBox(trigger), 'the menu is not hidden from a finger').toHaveCSS(
      'opacity',
      '1',
    );

    // Visible is not enough: the tap must reach the menu it names.
    await trigger.click();
    await expect(page.getByRole('menu')).toBeVisible();
  });

  test('a flashcard menu stays visible where nothing can hover', async ({ page }) => {
    await signIn(page, 'student');
    await page.setViewportSize({ width: 768, height: 1024 });
    const deckId = await createDeck(page);
    await page.goto(`/app/flashcards/${deckId}`);

    const trigger = page.getByRole('button', { name: /^More flashcard actions$/ }).first();
    await expect(revealBox(trigger)).toBeVisible();
    await expect(revealBox(trigger)).toHaveCSS('opacity', '1');
  });
});

test.describe('pointer (1280 px)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('hovering the same sidebar row does change its background', async ({ page }) => {
    await signIn(page, 'student');
    await page.goto('/app');
    expect(await media(page), 'the context reports a hovering fine pointer').toEqual({
      noHover: false,
      canHover: true,
      coarse: false,
      fine: true,
    });

    const row = page
      .locator('[data-slot="sidebar"] a[data-nav-id]:not([data-active="true"])')
      .first();
    const rest = await row.evaluate(background);
    await row.hover();
    await expect.poll(() => row.evaluate(background)).not.toBe(rest);
  });

  test('a deck card menu is revealed by hover, not shown at rest', async ({ page }) => {
    await signIn(page, 'student');
    await createDeck(page);
    await page.goto('/app/flashcards');

    const trigger = page.getByRole('button', { name: /^More actions:/ }).first();
    await expect(revealBox(trigger)).toHaveCSS('opacity', '0');

    await trigger.hover();
    await expect(revealBox(trigger)).toHaveCSS('opacity', '1');
  });
});
