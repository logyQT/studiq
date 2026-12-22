import type { Page } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';

const deckUrl = /\/flashcards\/[0-9a-f-]{36}$/;
const manageDeck = t('EduFlashcardDecksPage.manage_deck');
const firstCard = 'Card 1-1 front';

async function openDeck(page: Page, base: '/edu/flashcards' | '/app/flashcards') {
  await page.goto(base);

  const card = page.locator('.group:visible').filter({ hasText: 'Deck A' }).first();
  await card.getByRole('button', { name: manageDeck }).click();
  await page.waitForURL(deckUrl);
}

function cardNamed(page: Page, text: string) {
  return page.locator('.group:visible').filter({ hasText: text }).first();
}

async function enterSelectionMode(
  page: Page,
  base: '/edu/flashcards' | '/app/flashcards',
  cardText = firstCard,
) {
  await openDeck(page, base);

  // Scope the menu to the card under test — "first card" is not stable when the
  // list is sorted by creation date.
  const card = cardNamed(page, cardText);
  await card.hover();
  await card
    .locator('button:visible')
    .filter({ has: page.locator('svg.lucide-ellipsis-vertical') })
    .first()
    .click();
  await page.getByRole('menuitem', { name: t('EduDeckViewPage.select_cards') }).click();
  await expect(page.getByRole('checkbox').filter({ visible: true }).first()).toBeVisible();
}

test.describe('Flashcard Selection Mode', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'teacher');
  });

  test('toggle individual flashcard selection', async ({ page }) => {
    await enterSelectionMode(page, '/edu/flashcards');

    const checkbox = page.getByRole('checkbox').filter({ visible: true }).first();
    await expect(checkbox).not.toBeChecked();

    await checkbox.click();
    await expect(checkbox).toBeChecked();

    await checkbox.click();
    await expect(checkbox).not.toBeChecked();
  });

  test('bulk delete flashcards removes them', async ({ page }) => {
    await enterSelectionMode(page, '/edu/flashcards');

    await page.getByRole('checkbox').filter({ visible: true }).first().click();

    const deleteButton = page
      .locator('button:visible')
      .filter({ has: page.locator('svg.lucide-trash-2') })
      .first();
    await deleteButton.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // The dialog also has an X ("Close") button; scope the confirm to the dialog.
    await dialog.getByRole('button', { name: t('Common.common_delete') }).click();
    await expect(page.getByText(firstCard)).toHaveCount(0);
  });
});
