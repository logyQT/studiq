import { expect, test } from '#test/e2e/fixtures/tenant';

/** The plan page shows the usage of each limit, and a new deck moves the count (#1331). */
test('the deck count moves after a create, without a reload', async ({ page, loginAs }) => {
  await loginAs('student');
  await page.goto('/app/billing');

  const decks = page.getByTestId('usage-max_decks');
  await expect(decks).toContainText(/\d+ \/ \d+/);
  const used = Number((await decks.innerText()).split('/')[0]);

  // A client-side visit to another page and back: the document is never loaded again.
  await page.evaluate(() => Reflect.set(window, 'e2eUsageCardSameDocument', true));
  await page.locator('a[href="/app/flashcards"]').first().click();
  await expect(page).toHaveURL(/\/app\/flashcards$/);
  const response = await page.request.post('/api/v1/flashcards/decks', {
    data: { name: 'Zużycie limitu' },
  });
  expect(response.status()).toBe(201);
  await page.goBack();

  await expect(decks).toContainText(`${used + 1} /`);

  // A document load resets this marker; a client-side round trip keeps it.
  expect(await page.evaluate(() => Reflect.has(window, 'e2eUsageCardSameDocument'))).toBe(true);
});
