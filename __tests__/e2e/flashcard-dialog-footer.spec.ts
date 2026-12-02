import type { Locator, Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/** The footer of the card dialog keeps every button whole on a phone (#1682). */

async function openDeck(page: Page) {
  const deck = await page.request.post('/api/v1/flashcards/decks', {
    data: { name: 'Dialog footer' },
  });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;
  const card = await page.request.post('/api/v1/flashcards', {
    data: { deckId: id, front: 'footer front', back: 'footer back' },
  });
  expect(card.ok(), await card.text()).toBe(true);
  await page.goto(`/app/flashcards/${id}`);
}

/**
 * Every button of the footer lies inside the column that clips it, and no label is wider than its
 * button. Returns the tops of the buttons.
 */
async function expectButtonsInside(dialog: Locator, count: number) {
  // The dialog zooms in: measure only after it has settled.
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const buttons = dialog.locator('output ~ button, div.sticky > button');
  await expect(buttons).toHaveCount(count);
  const column = await dialog.locator('div.sticky').locator('..').boundingBox();
  if (!column) throw new Error('no editor column');
  const tops: number[] = [];
  for (const button of await buttons.all()) {
    const box = await button.boundingBox();
    if (!box) throw new Error('a footer button is not rendered');
    expect(box.x).toBeGreaterThanOrEqual(column.x);
    expect(box.x + box.width).toBeLessThanOrEqual(column.x + column.width);
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    tops.push(Math.round(box.y));
  }
  return tops;
}

for (const locale of ['en', 'pl']) {
  test(`create and edit footers fit at 375 px (${locale})`, async ({ page, context }) => {
    await signIn(page, 'student');
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: locale, url: new URL(page.url()).origin },
    ]);
    await openDeck(page);
    // Fonts differ between systems: the longest label fits by under 1 px here and was 5 px too wide
    // where #1682 was found. Wider text makes the footer prove that it does not depend on that.
    await page.addStyleTag({ content: 'button { letter-spacing: 1px; }' });
    const dialog = page.getByRole('dialog');

    // Opened at the desktop size: on a phone the trigger is an unnamed floating button.
    await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.new_flashcard') }).click();
    await page.setViewportSize({ width: 375, height: 800 });
    await expectButtonsInside(dialog, 3);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page
      .getByRole('button', { name: t('A11y.more_actions_flashcard') })
      .last()
      .click();
    await page.getByRole('menuitem', { name: t('AppFlashcardDeckViewPage.menu_edit') }).click();
    await expectButtonsInside(dialog, 2);
  });
}

test('the create footer stays on one row at 768 px', async ({ page }) => {
  await signIn(page, 'student');
  await page.setViewportSize({ width: 768, height: 900 });
  await openDeck(page);
  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.new_flashcard') }).click();

  const tops = await expectButtonsInside(page.getByRole('dialog'), 3);
  expect(new Set(tops).size).toBe(1);
});
