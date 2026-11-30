import { expect, test, type Page, type Response as PageResponse } from '@playwright/test';
import { signIn } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/**
 * The retention curve and the topic mastery cards used to be fixed at 30 days with no control
 * (#657: "respects the selected period" failed for two of the three insight charts). Each card
 * now has its own period selector, outside the entitlement gate, so the period can be chosen
 * whether or not the plan carries the data.
 */

const CARDS = [
  { path: '/app/stats/content', group: 'StudentInsights.retention_range_label' },
  { path: '/app/stats/results', group: 'StudentInsights.mastery_range_label' },
] as const;

const INSIGHTS_PATH = '/api/v1/stats/student/insights';

const days = (count: number) => new RegExp(`${count} days|${count} dni`, 'i');

/** Matches the insights response for `count` days. */
const insightsFor =
  (count: number) =>
  (response: PageResponse): boolean => {
    const url = new URL(response.url());
    return url.pathname === INSIGHTS_PATH && url.searchParams.get('days') === String(count);
  };

/**
 * The seeded student's plan carries no `stats.insights`, so the card's query is disabled and a
 * click only changes the description. Add the entitlement to the real answer, and answer the
 * insights read itself, so the period each click asks the API for is observable.
 */
async function unlockInsights(page: Page): Promise<void> {
  await page.route('**/api/v1/me/entitlements', async (route) => {
    const response = await route.fetch();
    const body = await json<{ data: { entitlements: string[] } }>(response);
    await route.fulfill({
      response,
      json: {
        ...body,
        data: { ...body.data, entitlements: [...body.data.entitlements, 'stats.insights'] },
      },
    });
  });
  await page.route(/\/api\/v1\/stats\/student\/insights\?days=\d+/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: {} }),
    }),
  );
}

for (const { path, group } of CARDS) {
  test.describe(path, () => {
    test('the card has its own period selector and the description follows it', async ({
      page,
    }) => {
      await signIn(page, 'student');
      await page.goto(path);

      const range = page.getByRole('group', { name: t(group) });
      await expect(range).toBeVisible();

      const thirty = range.getByRole('button', { name: days(30) });
      const ninety = range.getByRole('button', { name: days(90) });
      await expect(thirty).toHaveAttribute('aria-pressed', 'true');
      await expect(ninety).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByText(days(30)).first()).toBeVisible();

      await ninety.click();

      await expect(ninety).toHaveAttribute('aria-pressed', 'true');
      await expect(thirty).toHaveAttribute('aria-pressed', 'false');
      // The card's description names the period it shows.
      await expect(page.getByText(/\((last|ostatnie) 90 (days|dni)\)/i)).toBeVisible();
    });

    test('the selector re-requests the insights for the chosen period', async ({ page }) => {
      await unlockInsights(page);
      await signIn(page, 'student');
      await page.goto(path);

      const range = page.getByRole('group', { name: t(group) });

      // Without the bound, a URL without the period would wait out the whole test budget.
      const ninety = page.waitForResponse(insightsFor(90), { timeout: 5_000 });
      await range.getByRole('button', { name: days(90) }).click();
      expect(new URL((await ninety).url()).searchParams.get('days')).toBe('90');

      const seven = page.waitForResponse(insightsFor(7), { timeout: 5_000 });
      await range.getByRole('button', { name: days(7) }).click();
      expect(new URL((await seven).url()).searchParams.get('days')).toBe('7');
    });
  });
}
