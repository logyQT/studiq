import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { mockAiChatEntitled, t, tWithName } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/**
 * One reachable trigger on a phone (#1802), and the three #1718 steps: the
 * keyboard reaches every action in order, Escape closes the menu, and the focus
 * returns to the trigger.
 */

/** Opens the one floating trigger by keyboard and walks its menu. */
async function expectReachableMenu(page: Page, actions: string[]) {
  const trigger = page.locator('[data-mobile-actions] button');

  await expect(trigger).toHaveCount(1);
  await expect(trigger).toHaveAccessibleName(t('A11y.mobile_actions'));

  await trigger.focus();
  await page.keyboard.press('Enter');

  const menu = page.getByRole('menu');
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveCount(actions.length);
  for (const [index, label] of actions.entries()) await expect(items.nth(index)).toHaveText(label);

  // The first action takes the focus, and each Tab reaches the next one in order.
  await expect(items.first()).toBeFocused();
  for (let index = 1; index < actions.length; index += 1) {
    await page.keyboard.press('Tab');
    await expect(items.nth(index)).toBeFocused();
  }

  // Shift+Tab and the arrow keys walk the actions when there is more than one.
  if (actions.length > 1) {
    await page.keyboard.press('Shift+Tab');
    await expect(items.nth(actions.length - 2)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items.last()).toBeFocused();
  }

  // Escape closes the menu and hands the focus back to the trigger.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
}

for (const locale of ['en', 'pl']) {
  test(`the phone action menu is one reachable trigger at 390 px (${locale})`, async ({
    page,
    context,
  }) => {
    await signIn(page, 'student');
    // The "Generate" action of the deck view shows only with the AI entitlement.
    await mockAiChatEntitled(page);
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: locale, url: new URL(page.url()).origin },
    ]);
    const deck = await page.request.post('/api/v1/flashcards/decks', {
      data: { name: 'Mobile actions' },
    });
    expect(deck.ok(), await deck.text()).toBe(true);
    const { id } = (await json<{ data: { id: string } }>(deck)).data;
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto('/app/flashcards');
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expectReachableMenu(page, [t('AppFlashcardDecksPage.select_cards')]);
    // The deck create action is the floating button, not a menu entry.
    await expect(
      page.getByRole('button', { name: t('AppFlashcardDecksPage.new_deck') }),
    ).toBeVisible();
    // Import moved from the mobile row menu to the page-title menu.
    const titleMenu = page.getByRole('button', {
      name: tWithName('A11y.collection_actions_for', t('AppFlashcardDecksPage.title')),
    });
    await expect(titleMenu).toBeVisible();
    await titleMenu.click();
    await expect(page.getByRole('menuitem', { name: t('Common.common_import') })).toBeVisible();
    await page.keyboard.press('Escape');

    // The deck detail adds a card in one tap, and its header menu carries the
    // generator below `sm` (the toolbar button owns it on desktop).
    await page.goto(`/app/flashcards/${id}`);
    await expect(
      page.getByRole('button', { name: t('AppFlashcardDeckViewPage.new_flashcard') }),
    ).toBeVisible();
    await page.getByRole('button', { name: t('A11y.more_actions_deck') }).click();
    await expect(
      page.getByRole('menuitem', { name: t('AppFlashcardDeckViewPage.generate') }),
    ).toBeVisible();
  });
}
