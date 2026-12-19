import { expect, test } from '#test/e2e/fixtures/tenant';
import { json } from '#test/helpers/json';

/** The top-bar search finds a deck by the start of its name and opens it (#1327). */
test('a deck is listed under Decks and Enter opens it', async ({ page, loginAs }) => {
  await loginAs('student');
  const response = await page.request.post('/api/v1/flashcards/decks', {
    data: { name: 'Osteologia czaszki' },
  });
  const { id } = (await json<{ data: { id: string } }>(response)).data;

  await page.goto('/app');
  await expect(async () => {
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.keyboard.type('osteo');

  const deck = page.getByRole('option', { name: /Osteologia czaszki/ });
  await expect(deck).toBeVisible();
  await expect(page.getByRole('dialog').getByText(/^(Decks|Talie)$/)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/app/flashcards/${id}`));
});

test('a topic is listed under Topics and Enter opens its cards', async ({ page, loginAs }) => {
  await loginAs('student');
  const response = await page.request.post('/api/v1/topics', {
    data: { name: 'Mitochondrium' },
  });
  const { id } = (await json<{ data: { id: string } }>(response)).data;
  const deckResponse = await page.request.post('/api/v1/flashcards/decks', {
    data: { name: 'Mitochondrium cards' },
  });
  const { id: deckId } = (await json<{ data: { id: string } }>(deckResponse)).data;
  const cardResponse = await page.request.post('/api/v1/flashcards', {
    data: {
      deckId,
      front: 'Mitochondrial matrix',
      back: 'ATP production',
      topicIds: [id],
    },
  });
  expect(cardResponse.ok(), await cardResponse.text()).toBe(true);

  await page.goto('/app');
  await expect(async () => {
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.keyboard.type('mitoch');

  await expect(page.getByRole('option', { name: /Mitochondrium/ })).toBeVisible();
  await expect(page.getByRole('dialog').getByText(/^(Topics|Tematy)$/)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/app/topics\\?topic=${id}`));
  const cards = page.getByRole('dialog');
  await expect(cards.getByRole('heading', { name: 'Mitochondrium' })).toBeVisible();
  await expect(cards.getByText('Mitochondrial matrix')).toBeVisible();

  // Closing the cards drops the topic from the address, so they stay closed.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/app\/topics$/);
});
