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

/**
 * The card's footnote states the student's daily new-card cap. The Polish
 * message is `ReviewForecast.new_cards`, whose plural form changes with the
 * count. `0` pauses new cards, so the line must not appear at all.
 */
const newCardsFootnote = (count: number) =>
  new RegExp(
    `Plus up to ${count} new cards? per day|Oraz maksymalnie ${count} (nowa fiszka|nowe fiszki|nowych fiszek) dziennie`,
  );

/** Any count: the shape of the line, used to assert that it is gone. */
const NEW_CARDS_ANY =
  /Plus up to \d+ new|Oraz maksymalnie \d+ (nowa fiszka|nowe fiszki|nowych fiszek)/;

test('states the daily new-card cap in both locales, and hides it at zero', async ({
  page,
  context,
  loginAs,
}) => {
  await loginAs('student');
  const card = page.getByTestId('review-forecast');
  await page.goto('/app/stats/activity');
  // A seeded student starts at the 20-a-day default.
  await expect(card.getByText(newCardsFootnote(20))).toBeVisible();

  const origin = new URL(page.url()).origin;
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'pl', url: origin }]);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
  await expect(card.getByText(newCardsFootnote(20))).toBeVisible();

  const saved = await page.request.put('/api/v1/flashcards/practice/settings', {
    data: { newCardsPerDay: 0 },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  // Wait for the settings read to land, then for the frame that renders it: an
  // absence check passes the moment the line is not yet mounted, so it must
  // start only after the value is in the DOM's hands.
  const settingsLanded = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/v1/flashcards/practice/settings') && r.request().method() === 'GET',
  );
  await page.reload();
  await settingsLanded;
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  await expect(card.getByText(NEW_CARDS_ANY)).toHaveCount(0);
});
