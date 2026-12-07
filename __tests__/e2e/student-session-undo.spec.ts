import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { asJson, json } from '#test/helpers/json';

/** The last rating can be undone until the next one, and never reaches the server (#1319). */

async function createDeck(page: Page) {
  const deck = await page.request.post('/api/v1/flashcards/decks', { data: { name: 'Undo' } });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;
  for (let index = 1; index <= 3; index++) {
    const card = await page.request.post('/api/v1/flashcards', {
      data: { deckId: id, front: `undo front ${index}`, back: `undo back ${index}` },
    });
    expect(card.ok(), await card.text()).toBe(true);
  }
  return id;
}

/** The cards of the deck that have a stored review. */
async function reviewed(page: Page, deckId: string) {
  const response = await page.request.get(`/api/v1/flashcards/practice/prepare?deckIds=${deckId}`);
  const body = await json<{ data: Array<{ front: string; reviewState: unknown }> }>(response);
  return body.data.filter((card) => card.reviewState).map((card) => card.front);
}

async function rate(page: Page, key: string) {
  const front = page.getByText(/undo front \d/).first();
  await expect(front).toBeVisible();
  const text = (await front.innerText()).trim();
  await page.keyboard.press('Space');
  await expect(page.getByText(text.replace('front', 'back'))).toBeVisible();
  await page.keyboard.press(key);
  await expect(page.getByText(text.replace('front', 'back'))).toBeHidden();
  return text;
}

test('undo brings the card back and only the second rating is sent', async ({ page }) => {
  const sent: number[] = [];
  page.on('request', (request) => {
    if (!request.url().endsWith('/api/v1/flashcards/batch/practice')) return;
    const posted: unknown = request.postDataJSON();
    const body = asJson<{ items: { confidenceLevel: number }[] }>(posted);
    sent.push(...body.items.map((item) => item.confidenceLevel));
  });
  await signIn(page, 'student');
  const deckId = await createDeck(page);
  await page.goto(`/app/study/session/new?deckId=${deckId}`);
  const undo = page.getByRole('button', { name: t('AppFlashcardSessionPage.undo') }).first();

  const first = await rate(page, '1');
  await expect(undo).toBeVisible();
  await page.keyboard.press('z');
  await expect(page.getByText(first)).toBeVisible();
  await expect(undo).toBeHidden();
  expect(sent).toEqual([]);

  expect(await rate(page, '3')).toBe(first);
  // The browser does not report a keepalive request of a page that unloads: read the result.
  expect(await reviewed(page, deckId)).toEqual([]);
  await page.reload();
  await expect.poll(() => reviewed(page, deckId)).toEqual([first]);
});
