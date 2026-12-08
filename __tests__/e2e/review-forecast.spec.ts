import type { Page } from '@playwright/test';
import { expect, test } from '#test/e2e/fixtures/tenant';
import { json } from '#test/helpers/json';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** The "Coming up" card shows what is due on each day, and shrinks after a review (#1325). */

const DAY = 86_400_000;

async function createCard(page: Page, deckId: string, front: string) {
  const response = await page.request.post('/api/v1/flashcards', {
    data: { deckId, front, back: `${front} back` },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await json<{ data: { id: string } }>(response)).data.id;
}

/** The numbers of the first six days, from the list behind the chart. */
async function dueByDay(page: Page) {
  const rows = page.getByTestId('review-forecast').locator('li[data-date]');
  await expect(rows).toHaveCount(7);
  const texts = await rows.allTextContents();
  return texts.slice(0, 6).map((text) => Number(text.split(': ').at(-1)));
}

test('shows due cards per day and drops today after the review', async ({
  page,
  tenant,
  loginAs,
}) => {
  await loginAs('student');
  const deck = await page.request.post('/api/v1/flashcards/decks', { data: { name: 'Forecast' } });
  const { id: deckId } = (await json<{ data: { id: string } }>(deck)).data;
  const states = [];
  for (const days of [0, 1, 5]) {
    states.push({
      user_id: tenant.users.student.id,
      flashcard_id: await createCard(page, deckId, `forecast ${days}`),
      next_review_at: new Date(Date.now() + days * DAY).toISOString(),
    });
  }
  const seeded = await createTypedServiceClient().from('flashcard_review_state').insert(states);
  expect(seeded.error).toBeNull();

  await page.goto('/app/stats/activity');
  expect(await dueByDay(page)).toEqual([1, 1, 0, 0, 0, 1]);

  await page.goto(`/app/study/session/review?deckId=${deckId}`);
  await expect(page.getByText('forecast 0', { exact: true })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.getByText('forecast 0 back')).toBeVisible();
  const saved = page.waitForResponse('**/api/v1/flashcards/batch/practice');
  await page.keyboard.press('3');
  await saved;

  await page.goto('/app/stats/activity');
  await expect.poll(async () => (await dueByDay(page))[0]).toBe(0);
});
