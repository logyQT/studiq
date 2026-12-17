import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/** The warning about unsaved ratings stays until a save succeeds (#1910). */

const PRACTICE_BATCH = '**/api/v1/flashcards/batch/practice';

async function createDeck(page: Page) {
  const deck = await page.request.post('/api/v1/flashcards/decks', { data: { name: 'Unsaved' } });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;
  for (let index = 1; index <= 3; index++) {
    const card = await page.request.post('/api/v1/flashcards', {
      data: { deckId: id, front: `unsaved front ${index}`, back: `unsaved back ${index}` },
    });
    expect(card.ok(), await card.text()).toBe(true);
  }
  return id;
}

async function rate(page: Page) {
  const front = page.getByText(/unsaved front \d+/).first();
  await expect(front).toBeVisible();
  const back = (await front.innerText()).trim().replace('front', 'back');
  await page.keyboard.press('Space');
  await expect(page.getByText(back, { exact: true })).toBeVisible();
  await page.keyboard.press('3');
  await expect(page.getByText(back, { exact: true })).toBeHidden();
}

test('the unsaved warning outlives a toast, returns after a close and goes on success', async ({
  page,
}) => {
  // The last step waits for the 30 s retry.
  test.slow();
  await signIn(page, 'student');
  const deckId = await createDeck(page);
  await page.route(PRACTICE_BATCH, (route) => route.abort());
  await page.goto(`/app/study/session/new?deckId=${deckId}`);
  const warning = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: t('AppFlashcardSessionPage.missed_save_failed') });

  // The second rating sends the first one, and the request fails.
  await rate(page);
  await rate(page);
  await expect(warning).toBeVisible();
  // Longer than the 4 s of an ordinary toast.
  await page.waitForTimeout(6000);
  await expect(warning).toBeVisible();

  await warning.getByRole('button', { name: /close/i }).click();
  await expect(warning).toHaveCount(0);

  // The last answer ends the session; its save fails too.
  await rate(page);
  await expect(warning).toBeVisible();

  await page.unroute(PRACTICE_BATCH);
  // The 30 s retry sends everything, the last rating included.
  const saved = page.waitForResponse(PRACTICE_BATCH, { timeout: 35_000 });
  await saved;
  await expect(warning).toHaveCount(0);
});
