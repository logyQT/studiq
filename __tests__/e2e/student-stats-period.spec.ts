import { expect, test } from '@playwright/test';
import { signIn } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';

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

const days = (count: number) => new RegExp(`${count} days|${count} dni`, 'i');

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
  });
}
