import type { Locator, Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/** The card dialog is usable on a phone: whole footer buttons (#1682), one column (#1705). */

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

/** The editor column and the preview column, measured against the grid that holds them. */
async function measureColumns(dialog: Locator) {
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const editor = dialog.locator('div.sticky').locator('..');
  const grid = editor.locator('..');
  const [gridBox, editorBox, previewBox] = await Promise.all(
    [grid, editor, editor.locator('+ div')].map((part) => part.boundingBox()),
  );
  if (!gridBox || !editorBox || !previewBox) throw new Error('a column is not rendered');
  expect(await grid.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  return { grid: gridBox, editor: editorBox, preview: previewBox };
}

async function expectOneColumn(dialog: Locator) {
  const { grid, editor, preview } = await measureColumns(dialog);
  expect(Math.round(editor.width)).toBe(Math.round(grid.width));
  expect(Math.round(preview.width)).toBe(Math.round(grid.width));
  expect(preview.y).toBeGreaterThanOrEqual(editor.y + editor.height);
}

for (const locale of ['en', 'pl']) {
  test(`create and edit footers fit at 375 px (${locale})`, async ({ page, context }) => {
    await signIn(page, 'student');
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: locale, url: new URL(page.url()).origin },
    ]);
    await openDeck(page);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    // Fonts differ between systems: the longest label fits by under 1 px here and was 5 px too wide
    // where #1682 was found. Wider text makes the footer prove that it does not depend on that.
    await page.addStyleTag({ content: '[role="dialog"] button { letter-spacing: 1px; }' });
    const dialog = page.getByRole('dialog');

    // Opened at the desktop size: on a phone the trigger is an unnamed floating button.
    await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.new_flashcard') }).click();
    await page.setViewportSize({ width: 375, height: 800 });
    await expectButtonsInside(dialog, 3);
    await expectOneColumn(dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page
      .getByRole('button', { name: t('A11y.more_actions_flashcard') })
      .last()
      .click();
    await page.getByRole('menuitem', { name: t('AppFlashcardDeckViewPage.menu_edit') }).click();
    await expectButtonsInside(dialog, 2);
    await expectOneColumn(dialog);
  });
}

test('at 768 px the dialog has two columns and the create footer is one row', async ({ page }) => {
  await signIn(page, 'student');
  await page.setViewportSize({ width: 768, height: 900 });
  await openDeck(page);
  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.new_flashcard') }).click();

  const tops = await expectButtonsInside(page.getByRole('dialog'), 3);
  expect(new Set(tops).size).toBe(1);
  const { editor, preview } = await measureColumns(page.getByRole('dialog'));
  expect(preview.x).toBeGreaterThanOrEqual(editor.x + editor.width);
});
