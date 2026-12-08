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
