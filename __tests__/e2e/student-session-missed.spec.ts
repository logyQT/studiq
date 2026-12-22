import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/**
 * The summary of a review session lists the missed cards and crams only those (#1350). A cram
 * must not move the schedule that the review wrote.
 */

async function createDeck(page: Page, count: number) {
  const deck = await page.request.post('/api/v1/flashcards/decks', {
    data: { name: 'Missed cards' },
  });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;
  for (let index = 1; index <= count; index++) {
    const card = await page.request.post('/api/v1/flashcards', {
      data: { deckId: id, front: `missed front ${index}`, back: `missed back ${index}` },
    });
    expect(card.ok(), await card.text()).toBe(true);
  }
  return id;
}

/** Flips the card on screen, rates it with the key, and answers its front. */
async function rate(page: Page, key: string) {
  const front = page.getByText(/missed front \d/).first();
  await expect(front).toBeVisible();
  const text = (await front.innerText()).trim();
  await page.keyboard.press('Space');
  await expect(page.getByText(text.replace('front', 'back'))).toBeVisible();
  await page.keyboard.press(key);
  await expect(page.getByText(text.replace('front', 'back'))).toBeHidden();
  return text;
}

async function schedule(page: Page, deckId: string) {
  const cards: Array<{ id: string; reviewState: unknown }> = [];
  let cursor: string | null = null;
  for (;;) {
    const query = new URLSearchParams({ deckIds: deckId, limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const response = await page.request.get(
      `/api/v1/flashcards/practice/prepare?${query.toString()}`,
    );
    const body = (
      await json<{
        data: {
          items: Array<{ id: string; reviewState: unknown }>;
          nextCursor: string | null;
          hasMore: boolean;
        };
      }>(response)
    ).data;
    cards.push(...body.items);
    if (!body.hasMore || body.nextCursor === null) break;
    cursor = body.nextCursor;
  }
  return cards.toSorted((a, b) => a.id.localeCompare(b.id)).map((c) => [c.id, c.reviewState]);
}

test('the summary lists the two missed cards and crams only those', async ({ page }) => {
  // Every send of the ratings fails until the test allows it.
  const batchUrl = '**/api/v1/flashcards/batch/practice';
  await page.route(batchUrl, (route) => route.fulfill({ status: 500, json: { success: false } }));
  await signIn(page, 'student');
  const deckId = await createDeck(page, 5);
  await page.goto(`/app/study/session/new?deckId=${deckId}`);

  const missed = [await rate(page, '1'), await rate(page, '1')];
  for (let index = 0; index < 3; index++) await rate(page, '3');

  const summary = page.getByRole('dialog');
  await summary.getByText('Missed (2)').or(summary.getByText('Błędne (2)')).click();
  await expect(summary.getByRole('listitem')).toHaveCount(2);
  for (const front of missed) await expect(summary.getByText(front)).toBeVisible();

  // The cram must wait for the review ratings: a cram request writes none of them.
  const unsaved = await schedule(page, deckId);
  const cram = summary.getByRole('button', { name: /Cram these 2 now|Wkuj teraz 2 karty/ });
  await cram.click();
  await expect(page.getByText(t('AppFlashcardSessionPage.missed_save_failed'))).toBeVisible();
  await expect(cram).toBeVisible();

  await page.unroute(batchUrl);
  await cram.click();
  await expect(summary).toBeHidden();
  await expect.poll(async () => await schedule(page, deckId)).not.toEqual(unsaved);
  const before = await schedule(page, deckId);

  const crammed = [await rate(page, '3'), await rate(page, '3')];
  expect(crammed.toSorted()).toEqual(missed.toSorted());
  await expect(
    summary.getByText(t('AppFlashcardSessionPage.session_complete_title')),
  ).toBeVisible();
  expect(await schedule(page, deckId)).toEqual(before);
  await expect(
    summary.getByRole('button', { name: t('AppFlashcardSessionPage.back_review') }),
  ).toBeVisible();
});
