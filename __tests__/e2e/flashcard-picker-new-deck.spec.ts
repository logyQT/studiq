import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/** A new deck made from the move picker is selected and takes the card (#1991). */

async function openDeck(page: Page, name: string) {
  await page.goto('/edu/flashcards');
  const deck = page.locator('.group:visible').filter({ hasText: name }).first();
  await expect(deck).toBeVisible({ timeout: 10_000 });
  await deck.getByRole('button', { name: t('EduFlashcardDecksPage.manage_deck') }).click();
  await page.waitForURL(/\/flashcards\/[0-9a-f-]{36}$/);
}

async function openCardMenu(page: Page) {
  await page
    .locator('.group:visible')
    .filter({ hasText: 'Card 1-1 front' })
    .first()
    .locator('button:visible')
    .filter({ has: page.locator('svg.lucide-ellipsis-vertical') })
    .first()
    .click();
}

async function openMovePicker(page: Page) {
  await signIn(page, 'teacher');
  await openDeck(page, 'Deck A');
  await openCardMenu(page);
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

test('moves a selection of cards to a deck created from the bulk picker', async ({ page }) => {
  await signIn(page, 'teacher');
  await openDeck(page, 'Deck A');
  await openCardMenu(page);
  await page.getByRole('menuitem', { name: t('EduDeckViewPage.select_cards') }).click();
  await page.getByRole('button', { name: t('EduDeckViewPage.select_all') }).click();
  const moved = await page.getByRole('checkbox', { checked: true }).count();
  expect(moved).toBeGreaterThan(1);
  await page.getByRole('button', { name: t('EduDeckViewPage.move'), exact: true }).click();

  const picker = page.getByRole('dialog', { name: t('EduDeckViewPage.bulk_move') });
  await picker.getByRole('button', { name: t('EduFlashcardDecksPage.new_deck') }).click();
  const form = page.getByRole('dialog', { name: t('EduFlashcardDecksPage.new_deck_title') });
  const name = `Bulk target ${Date.now()}`;
  await form.getByLabel(t('EduFlashcardDecksPage.name_label')).fill(name);
  await form.getByRole('button', { name: t('Common.common_create') }).click();
  await expect(form).toBeHidden();
  await picker.getByRole('button', { name: t('EduDeckViewPage.bulk_move') }).click();

  await expect(page.getByText(t('EduDeckViewPage.no_flashcards'))).toBeVisible();
  await openDeck(page, name);
  await expect(page.getByText(/^Card 1-\d+ front$/).filter({ visible: true })).toHaveCount(moved);
});

test('offers no "New deck" action without deck.create', async ({ page }) => {
  // The answer of the permission route without the key, as a role that lacks it gets it.
  await page.route('**/api/v1/me/permissions', async (route) => {
    const response = await route.fetch();
    const body = await json<{ data: { permissions: Record<string, unknown> } }>(response);
    delete body.data.permissions['deck.create'];
    await route.fulfill({ response, json: body });
  });
  const picker = await openMovePicker(page);

  await expect(picker.getByRole('button', { name: 'Deck B' })).toBeVisible();
  await expect(
    picker.getByRole('button', { name: t('EduFlashcardDecksPage.new_deck') }),
  ).toHaveCount(0);
});

/** The request reaches the server, and the answer never comes back. */
async function loseAnswer(page: Page, url: string | RegExp) {
  await page.route(url, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    await route.fetch();
    await route.abort();
  });
}

test('does not create a second deck or copy after a lost answer', async ({ page }) => {
  await signIn(page, 'teacher');
  await openDeck(page, 'Deck A');
  await openCardMenu(page);
  await page.getByRole('menuitem', { name: t('EduDeckViewPage.menu_copy') }).click();
  const picker = page.getByRole('dialog', { name: t('EduDeckViewPage.copy_title') });
  await picker.getByRole('button', { name: t('EduFlashcardDecksPage.new_deck') }).click();
  const form = page.getByRole('dialog', { name: t('EduFlashcardDecksPage.new_deck_title') });
  const name = `Lost answer ${Date.now()}`;
  await form.getByLabel(t('EduFlashcardDecksPage.name_label')).fill(name);
  const create = form.getByRole('button', { name: t('Common.common_create') });

  await loseAnswer(page, '**/api/v1/flashcards/decks');
  await create.click();
  await expect(form.getByRole('alert')).toContainText(t('Errors.NETWORK_ERROR'));
  await page.unroute('**/api/v1/flashcards/decks');
  await create.click();
  await expect(page.getByText(t('EduFlashcardDecksPage.deck_already_created'))).toBeVisible();
  await expect(picker.getByRole('button', { name })).toHaveCount(1);

  const copy = picker.getByRole('button', { name: t('EduDeckViewPage.copy_button') });
  await loseAnswer(page, /\/api\/v1\/flashcards\/[0-9a-f-]{36}\/copy$/);
  await copy.click();
  await expect(page.getByText(t('Errors.NETWORK_ERROR'))).toBeVisible();
  await page.unroute(/\/api\/v1\/flashcards\/[0-9a-f-]{36}\/copy$/);
  await copy.click();
  await expect(page.getByText(t('EduDeckViewPage.already_copied'))).toBeVisible();

  await openDeck(page, name);
  await expect(page.getByText('Card 1-1 front').filter({ visible: true })).toHaveCount(1);
});

test('says that the session ended, and reads the decks before the next create', async ({
  page,
}) => {
  const picker = await openMovePicker(page);
  await picker.getByRole('button', { name: t('EduFlashcardDecksPage.new_deck') }).click();
  const form = page.getByRole('dialog', { name: t('EduFlashcardDecksPage.new_deck_title') });
  const name = `Signed out ${Date.now()}`;
  await form.getByLabel(t('EduFlashcardDecksPage.name_label')).fill(name);
  const create = form.getByRole('button', { name: t('Common.common_create') });

  await page.route('**/api/v1/flashcards/decks', (route) =>
    route.fulfill({ status: 401, json: { success: false, error: 'UNAUTHORIZED' } }),
  );
  await create.click();
  await expect(form.getByRole('alert')).toContainText(t('Errors.ERROR_SESSION_EXPIRED'));
  await expect(form.getByLabel(t('EduFlashcardDecksPage.name_label'))).toHaveValue(name);
  await page.unroute('**/api/v1/flashcards/decks');

  const sent: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (request.method() === 'POST' && url.endsWith('/api/v1/flashcards/decks'))
      sent.push('create');
    if (request.method() === 'GET' && url.endsWith('/api/v1/flashcards/decks?limit=200')) {
      sent.push('read');
    }
  });
  await create.click();
  await expect(form).toBeHidden();
  await expect(picker.getByRole('button', { name })).toHaveCount(1);
  expect(sent.slice(0, 2)).toEqual(['read', 'create']);
});

test('drops a target deck that is gone, then copies the selection to another', async ({ page }) => {
  await signIn(page, 'teacher');
  await openDeck(page, 'Deck A');
  await openCardMenu(page);
  await page.getByRole('menuitem', { name: t('EduDeckViewPage.select_cards') }).click();
  await page.getByRole('button', { name: t('EduDeckViewPage.select_all') }).click();
  await page
    .getByRole('button', { name: t('EduDeckViewPage.bulk_copy') })
    .first()
    .click();
  const picker = page.getByRole('dialog', { name: t('EduDeckViewPage.bulk_copy') });
  await picker.getByRole('button', { name: t('EduFlashcardDecksPage.new_deck') }).click();
  const form = page.getByRole('dialog', { name: t('EduFlashcardDecksPage.new_deck_title') });
  const name = `Gone ${Date.now()}`;
  await form.getByLabel(t('EduFlashcardDecksPage.name_label')).fill(name);
  const created = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/decks'),
  );
  await form.getByRole('button', { name: t('Common.common_create') }).click();
  const { data } = await json<{ data: { id: string } }>(await created);
  await expect(form).toBeHidden();

  // Another tab deletes the deck while the picker is open.
  expect((await page.request.delete(`/api/v1/flashcards/decks/${data.id}`)).ok()).toBe(true);
  const copy = picker.getByRole('button', { name: t('EduDeckViewPage.bulk_copy') });
  await copy.click();
  await expect(page.getByText(t('EduDeckViewPage.target_deck_gone'))).toBeVisible();
  await expect(picker.getByRole('button', { name })).toHaveCount(0);
  await expect(copy).toBeDisabled();

  await picker.getByRole('button', { name: 'Deck B' }).click();
  await copy.click();
  await expect(picker).toBeHidden();
});

test('sends another name as a new deck, also after the picker was closed', async ({ page }) => {
  const picker = await openMovePicker(page);
  const newDeck = picker.getByRole('button', { name: t('EduFlashcardDecksPage.new_deck') });
  const form = page.getByRole('dialog', { name: t('EduFlashcardDecksPage.new_deck_title') });
  const field = form.getByLabel(t('EduFlashcardDecksPage.name_label'));
  const create = form.getByRole('button', { name: t('Common.common_create') });
  const lost = `Lost ${Date.now()}`;

  await newDeck.click();
  await field.fill(lost);
  await loseAnswer(page, '**/api/v1/flashcards/decks');
  await create.click();
  await expect(form.getByRole('alert')).toContainText(t('Errors.NETWORK_ERROR'));
  await page.unroute('**/api/v1/flashcards/decks');

  await field.fill(`${lost} other`);
  await create.click();
  await expect(form).toBeHidden();
  await expect(picker.getByRole('button', { name: `${lost} other` })).toBeVisible();

  // The first name is still remembered after the picker closed.
  await picker.getByRole('button', { name: t('Common.common_cancel') }).click();
  await openCardMenu(page);
  await page.getByRole('menuitem', { name: t('EduDeckViewPage.menu_move') }).click();
  await newDeck.click();
  await field.fill(lost);
  await create.click();
  await expect(page.getByText(t('EduFlashcardDecksPage.deck_already_created'))).toBeVisible();
});

test('says that the decks could not be read, and still shows a deck made then', async ({
  page,
}) => {
  await page.route('**/api/v1/flashcards/decks?limit=200', (route) =>
    route.fulfill({ status: 500, json: { success: false, error: 'INTERNAL_SERVER' } }),
  );
  const picker = await openMovePicker(page);

  await expect(picker.getByRole('alert')).toContainText(
    t('EduFlashcardDecksPage.decks_load_failed'),
  );
  await picker.getByRole('button', { name: t('EduFlashcardDecksPage.new_deck') }).click();
  const form = page.getByRole('dialog', { name: t('EduFlashcardDecksPage.new_deck_title') });
  const name = `No list ${Date.now()}`;
  await form.getByLabel(t('EduFlashcardDecksPage.name_label')).fill(name);
  await form.getByRole('button', { name: t('Common.common_create') }).click();
  await expect(picker.getByRole('button', { name })).toBeVisible();
});

test('does not copy a selection twice after a lost answer', async ({ page }) => {
  await signIn(page, 'teacher');
  await openDeck(page, 'Deck A');
  await openCardMenu(page);
  await page.getByRole('menuitem', { name: t('EduDeckViewPage.select_cards') }).click();
  await page.getByRole('button', { name: t('EduDeckViewPage.select_all') }).click();
  const copied = await page.getByRole('checkbox', { checked: true }).count();
  await page
    .getByRole('button', { name: t('EduDeckViewPage.bulk_copy') })
    .first()
    .click();
  const picker = page.getByRole('dialog', { name: t('EduDeckViewPage.bulk_copy') });
  await picker.getByRole('button', { name: t('EduFlashcardDecksPage.new_deck') }).click();
  const form = page.getByRole('dialog', { name: t('EduFlashcardDecksPage.new_deck_title') });
  const name = `Bulk once ${Date.now()}`;
  await form.getByLabel(t('EduFlashcardDecksPage.name_label')).fill(name);
  await form.getByRole('button', { name: t('Common.common_create') }).click();
  await expect(form).toBeHidden();

  const copy = picker.getByRole('button', { name: t('EduDeckViewPage.bulk_copy') });
  await loseAnswer(page, /\/api\/v1\/flashcards\/batch/);
  await copy.click();
  await expect(page.getByText(t('Errors.NETWORK_ERROR'))).toBeVisible();
  await page.unroute(/\/api\/v1\/flashcards\/batch/);
  await copy.click();
  await expect(page.getByText(t('EduDeckViewPage.already_copied'))).toBeVisible();

  await openDeck(page, name);
  await expect(page.getByText(/^Card 1-\d+ front$/).filter({ visible: true })).toHaveCount(copied);
});
