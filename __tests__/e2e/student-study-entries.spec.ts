import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';
import { createTypedServiceClient } from '#test/integration/test-utils';

/**
 * #1915: the learn page hid the new-card entry while any card was due. The two
 * server feeds are independent, so both entries render together and the student
 * chooses; the empty state is unchanged.
 */

const NEW_CARDS = 20;
const DUE_CARDS = 3;
const SETTINGS_URL = '/api/v1/flashcards/practice/settings';
/** "Again" schedules a learning step; the spec then ages only its own rows. */
const AGAIN = 1;

interface Settings {
  remainingNewCards: number;
  newCardsPerDay: number;
  newCardsIntroduced: number;
}

function studyCard(page: Page, titleKey: string) {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText(t(`AppFlashcardStudyPage.${titleKey}`)) })
    .first();
}

/** A deck of `count` new cards, made by the student through the API. */
async function createCards(page: Page, count: number): Promise<string[]> {
  const deck = await page.request.post('/api/v1/flashcards/decks', {
    data: { name: 'Study entries' },
  });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;

  const cards: string[] = [];
  for (let index = 1; index <= count; index++) {
    const card = await page.request.post('/api/v1/flashcards', {
      data: { deckId: id, front: `entry front ${index}`, back: `entry back ${index}` },
    });
    expect(card.ok(), await card.text()).toBe(true);
    cards.push((await json<{ data: { id: string } }>(card)).data.id);
  }
  return cards;
}

async function readSettings(page: Page): Promise<Settings> {
  const response = await page.request.get(SETTINGS_URL);
  expect(response.ok(), await response.text()).toBe(true);
  return (await json<{ data: Settings }>(response)).data;
}

async function setNewCardsPerDay(page: Page, value: number): Promise<void> {
  const response = await page.request.put(SETTINGS_URL, { data: { newCardsPerDay: value } });
  expect(response.ok(), await response.text()).toBe(true);
}

test.describe('the learn page offers each study feed on its own', () => {
  test('shows both entries when a review is due and new cards are left, and the empty state at zero', async ({
    page,
    tenant,
  }) => {
    await signIn(page, 'student');

    // 0 due, 0 new: the empty state and its "paused" line (criterion 4).
    await page.goto('/app/study/learn');
    await expect(page.getByText(t('AppFlashcardStudyPage.all_caught_up'))).toBeVisible();
    await expect(
      page.getByRole('button', { name: t('AppFlashcardStudyPage.start_review') }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: t('AppFlashcardStudyPage.start_learning') }),
    ).toHaveCount(0);

    await setNewCardsPerDay(page, 0);
    await page.reload();
    await expect(page.getByText(t('AppFlashcardStudyPage.all_caught_up'))).toBeVisible();
    await expect(page.getByText(t('AppFlashcardStudyPage.new_cards_paused'))).toBeVisible();

    // 0 due, 20 new: the learn entry alone (criterion 2).
    await setNewCardsPerDay(page, 20);
    const cards = await createCards(page, NEW_CARDS);
    await page.goto('/app/study/learn');
    await expect(studyCard(page, 'learn_title')).toBeVisible();
    await expect(
      page.getByRole('button', { name: t('AppFlashcardStudyPage.start_learning') }),
    ).toBeVisible();
    await expect(studyCard(page, 'review_title')).toHaveCount(0);

    // 3 due and 20 new: both entries (criterion 1).
    for (const cardId of cards.slice(0, DUE_CARDS)) {
      const practice = await page.request.post(`/api/v1/flashcards/${cardId}/practice`, {
        data: { wasCorrect: false, confidenceLevel: AGAIN, mode: 'review' },
      });
      expect(practice.ok(), await practice.text()).toBe(true);
    }
    // The API schedules a failed card one minute out and the product has no
    // "make due" action, so age only the rows this test just created.
    const aged = await createTypedServiceClient()
      .from('flashcard_review_state')
      .update({ next_review_at: new Date(Date.now() - 60_000).toISOString() })
      .eq('user_id', tenant.users.student.id)
      .in('flashcard_id', cards.slice(0, DUE_CARDS))
      .select('flashcard_id');
    expect(aged.error, `age review state: ${aged.error?.message ?? ''}`).toBeNull();
    expect(aged.data ?? [], 'aged review-state rows').toHaveLength(DUE_CARDS);

    await page.reload();
    const reviewCard = studyCard(page, 'review_title');
    const learnCard = studyCard(page, 'learn_title');
    await expect(reviewCard).toBeVisible();
    await expect(learnCard).toBeVisible();
    await expect(reviewCard.getByText(String(DUE_CARDS), { exact: true })).toBeVisible();
    const settings = await readSettings(page);
    await expect(
      learnCard.getByText(String(settings.remainingNewCards), { exact: true }),
    ).toBeVisible();

    const reviewButton = reviewCard.getByRole('button', {
      name: t('AppFlashcardStudyPage.start_review'),
    });
    const learnButton = learnCard.getByRole('button', {
      name: t('AppFlashcardStudyPage.start_learning'),
    });
    await expect(reviewButton).toBeVisible();
    await expect(learnButton).toBeVisible();

    // One filled primary: review has no border, learn is the outline control.
    await expect(reviewButton).toHaveCSS('border-top-width', '0px');
    await expect(learnButton).toHaveCSS('border-top-width', '1px');

    // Both actions are reachable by keyboard, and Tab moves from one to the other.
    await reviewButton.focus();
    await expect(reviewButton).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(learnButton).toBeFocused();

    await reviewButton.click();
    await expect(page).toHaveURL(/\/app\/study\/session\/review/);
    await page.goBack();
    await expect(learnButton).toBeVisible();
    await learnButton.click();
    await expect(page).toHaveURL(/\/app\/study\/session\/new/);
  });
});
