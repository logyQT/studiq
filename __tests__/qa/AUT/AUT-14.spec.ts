import { expect, test } from '@playwright/test';
import { loadTenant, loginAs } from '#test/qa/fixtures/tenant';

/**
 * AUT-14 — Wylogowanie.
 *
 * Case: a signed-in student opens the user menu at the bottom of the sidebar, chooses
 * „Wyloguj się”, and lands on `/login`. Pressing the browser's Back button must not
 * bring the protected panel back without a new login: the panel redirects to `/login`.
 *
 * Tenant: `content` (no profile file), seeded through `env:run`:
 *   `bun run env:run -- bun scripts/qa-tenant.ts AUT-14 --fresh --attempts 1 --repeats 1`
 *
 * Walk (2026-12-12, qa/AUT-14): „Wyloguj się” in the sidebar footer posts
 * `/api/v1/auth/logout` and loads `/login` as a new document. The Back button then
 * re-requests `/app`, and the proxy redirects to `/login?next=%2Fapp`; this browser
 * does not restore the panel from the back/forward cache.
 *
 * Mutation (proves this spec can fail): the `/app` rule in `routes.config.ts` set to
 * `requireAuth: false`. The spec failed on `Back leads to the login page, not the panel`
 * with `Received string: "http://localhost:3006/app"`. Restored, five independent runs
 * with a fresh tenant passed, and a retry probe (`QA_RETRY_PROBE=1`, `--retries=1`)
 * reported one flaky, so a retry reads its own attempt file.
 */

const CASE = 'AUT-14';

const COPY = {
  logout: 'Wyloguj się',
} as const;

/** The user menu trigger at the bottom of the sidebar — it exists only inside the app shell. */
const USER_MENU = '[data-sidebar="footer"] button';

test.describe('@case:AUT-14 @area:AUT @prio:P1 a logout ends the session the back button returns to', () => {
  test('after logging out, Back does not restore the panel', async ({ page }) => {
    const tenant = loadTenant(CASE);
    await loginAs(page, tenant, 'student', { locale: 'pl' });

    await page.goto('/app');
    await expect(page.locator(USER_MENU), 'the panel renders its sidebar').toBeVisible();
    const panel = new URL(page.url()).pathname;

    await page.locator(USER_MENU).click();
    await page.getByRole('menuitem', { name: COPY.logout, exact: true }).click();
    await expect(page, 'logging out lands on the login page').toHaveURL(/\/login(\?|$)/, {
      timeout: 20_000,
    });

    await page.goBack();
    await expect(page, 'Back leads to the login page, not the panel').toHaveURL(/\/login(\?|$)/, {
      timeout: 20_000,
    });
    await expect(page.locator(USER_MENU), 'the protected panel is not restored').toHaveCount(0);

    // The session itself is gone, not just the browser's history: a fresh read of the
    // panel with the same cookies is redirected too.
    const reopened = await page.request.get(panel);
    expect(new URL(reopened.url()).pathname, 'a direct read of the panel redirects').toBe('/login');
  });
});
