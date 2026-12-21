import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { asJson, json } from '#test/helpers/json';

/** The last rating can be undone until the next one, and never reaches the server (#1319). */

async function createDeck(page: Page, cards = 3) {
  const deck = await page.request.post('/api/v1/flashcards/decks', { data: { name: 'Undo' } });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;
  for (let index = 1; index <= cards; index++) {
    const card = await page.request.post('/api/v1/flashcards', {
      data: { deckId: id, front: `undo front ${index}`, back: `undo back ${index}` },
    });
    expect(card.ok(), await card.text()).toBe(true);
  }
  return id;
}

/** The cards of the deck that have a stored review. */
async function reviewed(page: Page, deckId: string) {
  const cards: Array<{ front: string; reviewState: unknown }> = [];
  let cursor: string | null = null;
  for (;;) {
    const query = new URLSearchParams({ deckIds: deckId, limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const response = await page.request.get(
      `/api/v1/flashcards/practice/prepare?${query.toString()}`,
    );
    const body = await json<{
      data: {
        items: Array<{ front: string; reviewState: unknown }>;
        nextCursor: string | null;
        hasMore: boolean;
      };
    }>(response);
    cards.push(...body.data.items);
    if (!body.data.hasMore || body.data.nextCursor === null) break;
    cursor = body.data.nextCursor;
  }
  return cards.filter((card) => card.reviewState).map((card) => card.front);
}

async function rate(page: Page, key: string) {
  const front = page.getByText(/undo front \d+/).first();
  await expect(front).toBeVisible();
  const text = (await front.innerText()).trim();
  await page.keyboard.press('Space');
  await expect(page.getByText(text.replace('front', 'back'), { exact: true })).toBeVisible();
  await page.keyboard.press(key);
  await expect(page.getByText(text.replace('front', 'back'), { exact: true })).toBeHidden();
  return text;
}

test('undo brings the card back and only the second rating is stored', async ({ page }) => {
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

test('offers no undo after the last card of a batch', async ({ page }) => {
  // A whole batch of 20 ratings does not fit in the default budget on a CI runner.
  test.slow();
  await signIn(page, 'student');
  // The default daily limit of new cards is one batch; the session must have a second one.
  const settings = await page.request.put('/api/v1/flashcards/practice/settings', {
    data: { newCardsPerDay: 50 },
  });
  expect(settings.ok(), await settings.text()).toBe(true);
  const deckId = await createDeck(page, 21);
  await page.goto(`/app/study/session/new?deckId=${deckId}`);
  const undo = page.getByRole('button', { name: t('AppFlashcardSessionPage.undo') });
  const counter = (total: number) =>
    page.getByText(new RegExp(`^${total}/${total} (correct|poprawnych)$`));

  for (let done = 1; done <= 19; done++) {
    await rate(page, '3');
    await expect(counter(done)).toBeVisible();
  }
  await expect(undo.first()).toBeVisible();

  await rate(page, '3');
  await expect(counter(20)).toBeVisible();
  await expect(undo).toHaveCount(0);
});
