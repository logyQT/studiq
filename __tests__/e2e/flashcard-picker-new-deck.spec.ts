import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';

/** A new deck made from the move picker is selected and takes the card (#1991). */

async function openMovePicker(page: Page) {
  await signIn(page, 'teacher');
  await page.goto('/edu/flashcards');
  const deck = page.locator('.group:visible').filter({ hasText: 'Deck A' }).first();
  await expect(deck).toBeVisible({ timeout: 10_000 });
  await deck.getByRole('button', { name: t('EduFlashcardDecksPage.manage_deck') }).click();
  await page.waitForURL(/\/flashcards\/[0-9a-f-]{36}$/);
  await page
    .locator('.group:visible')
    .filter({ hasText: 'Card 1-1 front' })
    .first()
    .locator('button:visible')
    .filter({ has: page.locator('svg.lucide-ellipsis-vertical') })
    .first()
    .click();
  await page.getByRole('menuitem', { name: t('EduDeckViewPage.menu_move') }).click();
  return page.getByRole('dialog', { name: t('EduDeckViewPage.move_title') });
}

for (const [device, width] of [
  ['desktop', 1280],
  ['phone', 375],
] as const) {
  test(`creates a deck from the move picker on a ${device} and moves the card to it`, async ({
    page,
  }) => {
    const picker = await openMovePicker(page);
    // Resized with the picker open: the form picks the drawer or the dialog when it opens.
    await page.setViewportSize({ width, height: 800 });
    const newDeck = t('EduFlashcardDecksPage.new_deck');
    await picker.getByRole('button', { name: newDeck }).click();

    const form = page.getByRole('dialog', { name: t('EduFlashcardDecksPage.new_deck_title') });
    const create = form.getByRole('button', { name: t('Common.common_create') });
    await create.click();
    await expect(form.getByRole('alert')).toHaveText(t('EduFlashcardDecksPage.name_required'));

    const name = `Picker ${device} ${Date.now()}`;
    await form.getByLabel(t('EduFlashcardDecksPage.name_label')).fill(name);
    // A lost request keeps the form and the typed name.
    await page.route('**/api/v1/flashcards/decks', (route) => route.abort());
    await create.click();
    await expect(form.getByRole('alert')).toContainText(t('Errors.NETWORK_ERROR'));
    await expect(form.getByLabel(t('EduFlashcardDecksPage.name_label'))).toHaveValue(name);
    await page.unroute('**/api/v1/flashcards/decks');

    await create.click();
    await expect(form).toBeHidden();
    await expect(picker.getByRole('button', { name })).toBeVisible();
    await picker.getByRole('button', { name: t('EduDeckViewPage.move_button') }).click();
    await expect(page.getByText(t('EduDeckViewPage.flashcard_moved'))).toBeVisible();
    await expect(page.getByText('Card 1-1 front').filter({ visible: true })).toHaveCount(0);
  });
}
