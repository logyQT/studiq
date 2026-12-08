import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { mockAiChatEntitled, t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/** A screen reader can name each button of the floating speed dial (#1704). */

/** Opens the dial by its name, finds each action by its name, and closes it with Escape. */
async function expectNamedDial(page: Page, actions: Array<string | RegExp>) {
  const dial = page.locator('[data-speed-dial]');
  const main = dial.getByRole('button', { name: t('A11y.speed_dial') });
  await expect(main).toHaveAttribute('aria-expanded', 'false');

  await main.click();
  await expect(main).toHaveAttribute('aria-expanded', 'true');
  for (const name of actions) {
    await expect(dial.getByRole('button', { name })).toBeVisible();
  }
  await expect(dial.getByRole('button')).toHaveCount(actions.length + 1);

  await page.keyboard.press('Escape');
  await expect(main).toHaveAttribute('aria-expanded', 'false');
  await expect(dial.getByRole('button')).toHaveCount(1);
}

for (const locale of ['en', 'pl']) {
  test(`the speed dial names its buttons at 375 px (${locale})`, async ({ page, context }) => {
    await signIn(page, 'student');
    // The "Generate" action of the deck view shows only with the AI entitlement.
    await mockAiChatEntitled(page);
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: locale, url: new URL(page.url()).origin },
    ]);
    const deck = await page.request.post('/api/v1/flashcards/decks', {
      data: { name: 'Speed dial' },
    });
    expect(deck.ok(), await deck.text()).toBe(true);
    const { id } = (await json<{ data: { id: string } }>(deck)).data;
    await page.setViewportSize({ width: 375, height: 800 });

    await page.goto('/app/flashcards');
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expectNamedDial(page, [
      t('AppFlashcardDecksPage.new_deck'),
      t('Common.common_import'),
      t('AppFlashcardDecksPage.select_cards'),
    ]);

    await page.goto(`/app/flashcards/${id}`);
    await expectNamedDial(page, [
      t('AppFlashcardDeckViewPage.new_flashcard'),
      t('AppFlashcardDeckViewPage.generate'),
    ]);
  });
}
