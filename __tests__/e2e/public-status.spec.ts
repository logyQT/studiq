import { expect, test, type Page } from '@playwright/test';
import { t } from '#test/e2e/utils';

const title = t('StatusPage.title');
const operational = t('StatusPage.operational');
const problem = t('StatusPage.problem');
const unavailable = t('StatusPage.unavailable');
const lastChecked = t('StatusPage.last_checked');

const HEALTH_URL = '**/api/v1/health';

const statusRegion = (page: Page) => page.getByRole('main').getByRole('status');

function healthBody(status: 'healthy' | 'degraded' | 'unhealthy') {
  return {
    success: true,
    data: {
      status,
      timestamp: new Date().toISOString(),
      uptime: 123,
      environment: 'test',
      services: { supabase: status === 'unhealthy' ? 'down' : 'up' },
      responseTime: 5,
    },
  };
}

/**
 * #284 — /status is public by design (no RouteRule): these tests never sign in.
 * The health endpoint is stubbed so each state is deterministic and independent
 * of the local Supabase instance.
 */
test.describe('Public status page', () => {
  test('shows a readable operational state without a session', async ({ page }) => {
    await page.route(HEALTH_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(healthBody('healthy')),
      }),
    );

    await page.goto('/status');

    await expect(page.getByRole('heading', { level: 1 })).toContainText(title);
    const status = statusRegion(page);
    await expect(status).toContainText(operational);
    await expect(page.getByText(lastChecked)).toBeVisible();
  });

  test('shows a problem state when the check reports degraded (HTTP 200)', async ({ page }) => {
    await page.route(HEALTH_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(healthBody('degraded')),
      }),
    );

    await page.goto('/status');

    const status = statusRegion(page);
    await expect(status).toContainText(problem);
    await expect(status).not.toContainText(operational);
  });

  test('shows an unavailable state when the request fails', async ({ page }) => {
    await page.route(HEALTH_URL, (route) => route.abort());

    await page.goto('/status');

    await expect(statusRegion(page)).toContainText(unavailable);
  });
});
