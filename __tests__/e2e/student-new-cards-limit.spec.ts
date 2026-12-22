import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/**
 * The student sets the new cards per day in the daily settings card (#1352).
 * Each test has its own seeded student. The `bare` profile gives that student no
 * cards, so a test that needs new cards creates them through the API.
 */

const SETTINGS_URL = '/api/v1/flashcards/practice/settings';
const NEW_URL = '/api/v1/flashcards/practice/new?limit=100';
/** "Easy": the card leaves the learning steps, so it does not come back as a due review. */
const EASY = 4;

interface Settings {
  newCardsPerDay: number;
  newCardsIntroduced: number;
  remainingNewCards: number;
  dailyReviewGoal: number;
}

/** "3 new cards a day", also in Polish, where the noun changes with the number. */
const perDay = (count: number) =>
  new RegExp(`${count} new cards? a day|${count} (nowa fiszka|nowe fiszki|nowych fiszek) dziennie`);
const introduced = (done: number, total: number) =>
  new RegExp(
    `${done} of ${total} new cards introduced today|${done} z ${total} nowych kart dzisiaj`,
  );

function settingsCard(page: Page) {
  return page
    .locator('[data-slot="card"]')
    .filter({ hasText: t('StudyGoal.title') })
    .first();
}

async function readSettings(page: Page): Promise<Settings> {
  const response = await page.request.get(SETTINGS_URL);
  expect(response.ok()).toBe(true);
  return (await json<{ data: Settings }>(response)).data;
}

/** A deck of `count` new cards, made by the student through the API. */
async function createCards(page: Page, count: number) {
  const deck = await page.request.post('/api/v1/flashcards/decks', {
    data: { name: 'New cards limit' },
  });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;
  for (let index = 1; index <= count; index++) {
    const card = await page.request.post('/api/v1/flashcards', {
      data: { deckId: id, front: `limit front ${index}`, back: `limit back ${index}` },
    });
    expect(card.ok(), await card.text()).toBe(true);
  }
}

/** Opens the editor of the card, and fills the new cards field with `value`. */
async function editNewCards(page: Page, value: string) {
  const card = settingsCard(page);
  await card.getByRole('button', { name: t('StudyGoal.change') }).click();
  await card.getByLabel(t('StudyGoal.new_cards_label')).fill(value);
  return card;
}

async function saveNewCards(page: Page, value: string) {
  const card = await editNewCards(page, value);
  await card.getByRole('button', { name: t('StudyGoal.save') }).click();
  await expect(card.getByLabel(t('StudyGoal.new_cards_label'))).toBeHidden();
}

test.describe('new cards per day', () => {
  test('the student sets 3, studies them, and raises the limit to 5', async ({ page }) => {
    await signIn(page, 'student');
    await createCards(page, 6);
    await page.goto('/app/study/learn');
    await expect(settingsCard(page).getByText(perDay(20))).toBeVisible();

    await saveNewCards(page, '3');
    await expect(settingsCard(page).getByText(perDay(3))).toBeVisible();
    await expect(page.getByText(introduced(0, 3))).toBeVisible();
    expect(await readSettings(page)).toMatchObject({ newCardsPerDay: 3, remainingNewCards: 3 });

    // Introduce the three cards the session would offer.
    const offered = await page.request.get(NEW_URL);
    const cards = (await json<{ data: Array<{ id: string }> }>(offered)).data;
    expect(cards).toHaveLength(3);
    const practice = await page.request.post('/api/v1/flashcards/batch/practice', {
      data: {
        mode: 'review',
        items: cards.map((card) => ({
          flashcardId: card.id,
          wasCorrect: true,
          confidenceLevel: EASY,
        })),
      },
    });
    expect(practice.ok(), await practice.text()).toBe(true);

    await page.reload();
    await expect(page.getByText(t('AppFlashcardStudyPage.all_caught_up'))).toBeVisible();
    await expect(
      page.getByRole('button', { name: t('AppFlashcardStudyPage.start_learning') }),
    ).toHaveCount(0);

    await saveNewCards(page, '5');

    await expect(page.getByText(introduced(3, 5))).toBeVisible();
    await expect(
      page.getByRole('button', { name: t('AppFlashcardStudyPage.start_learning') }),
    ).toBeVisible();
    expect(await readSettings(page)).toMatchObject({
      newCardsPerDay: 5,
      newCardsIntroduced: 3,
      remainingNewCards: 2,
    });
  });

  test('a limit of 0 pauses new cards and the screen says so', async ({ page }) => {
    await signIn(page, 'student');
    await createCards(page, 4);
    await page.goto('/app/study/learn');
    await expect(
      page.getByRole('button', { name: t('AppFlashcardStudyPage.start_learning') }),
    ).toBeVisible();

    const card = await editNewCards(page, '7');
    await card.getByRole('button', { name: t('StudyGoal.new_cards_pause') }).click();
    await expect(card.getByLabel(t('StudyGoal.new_cards_label'))).toHaveValue('0');
    await card.getByRole('button', { name: t('StudyGoal.save') }).click();

    await expect(card.getByText(t('StudyGoal.new_cards_paused_line'))).toBeVisible();
    await expect(page.getByText(t('AppFlashcardStudyPage.all_caught_up'))).toBeVisible();
    await expect(page.getByText(t('AppFlashcardStudyPage.new_cards_paused'))).toBeVisible();
    await expect(
      page.getByRole('button', { name: t('AppFlashcardStudyPage.start_learning') }),
    ).toHaveCount(0);
    expect(await readSettings(page)).toMatchObject({ newCardsPerDay: 0, remainingNewCards: 0 });
  });
});
