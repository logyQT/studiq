import type { Page } from '@playwright/test';
import { lastRouteStorageKey } from '@/lib/last-route';
import { expect, test } from '#test/e2e/fixtures/tenant';

/**
 * Resume on launch (#1867): an installed app reopens the last stable route, and
 * a browser launch keeps today's area root. The stored entry is seeded before
 * the document so the landing reads it on its first effect, and
 * `navigator.standalone` stands in for the installed display mode Chromium does
 * not report.
 */

interface SeedRoute {
  userId: string;
  orgId: string;
  path: string;
  installed: boolean;
}

async function seedLastRoute(page: Page, seed: SeedRoute) {
  await page.addInitScript(
    ({ key, raw, installed }: { key: string; raw: string; installed: boolean }) => {
      try {
        window.localStorage.setItem(key, raw);
      } catch {
        // An opaque frame has no storage; the real document does.
      }
      if (installed) {
        Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
      }
    },
    {
      key: lastRouteStorageKey(seed.userId),
      raw: JSON.stringify({ path: seed.path, orgId: seed.orgId, at: Date.now() }),
      installed: seed.installed,
    },
  );
}

// The landing chain (document → /dashboard → /me/orgs + /me/permissions → area)
// outlives the shared 4 s assertion budget, as `openDashboard` documents.
const ARRIVAL = { timeout: 15_000 };

test.describe('resume on launch (#1867)', () => {
  test('an installed launch resumes the stored route', async ({ page, tenant, loginAs }) => {
    await loginAs('student');
    await seedLastRoute(page, {
      userId: tenant.users.student.id,
      orgId: tenant.org.id,
      path: `/app/flashcards/${tenant.ids.deck}`,
      installed: true,
    });

    await page.goto('/dashboard');
    await expect(page).toHaveURL(new RegExp(`/app/flashcards/${tenant.ids.deck}$`), ARRIVAL);
    // A URL alone cannot tell the deck from a not-found render at the same path.
    await expect(page.getByRole('heading', { name: '404' })).toHaveCount(0);
  });

  test('a browser launch keeps the resolved area root', async ({ page, tenant, loginAs }) => {
    await loginAs('student');
    await seedLastRoute(page, {
      userId: tenant.users.student.id,
      orgId: tenant.org.id,
      path: `/app/flashcards/${tenant.ids.deck}`,
      installed: false,
    });

    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/app$/, ARRIVAL);
  });

  test('an installed launch from the marketing page resumes the stored route', async ({
    page,
    tenant,
    loginAs,
  }) => {
    await loginAs('student');
    await seedLastRoute(page, {
      userId: tenant.users.student.id,
      orgId: tenant.org.id,
      path: `/app/flashcards/${tenant.ids.deck}`,
      installed: true,
    });

    await page.goto('/');
    await expect(page).toHaveURL(new RegExp(`/app/flashcards/${tenant.ids.deck}$`), ARRIVAL);
  });
});

test('a route that renders not-found is never stored', async ({ page, tenant, loginAs }) => {
  await loginAs('student');
  await page.addInitScript(
    ({ key }: { key: string }) => {
      try {
        window.localStorage.removeItem(key);
      } catch {
        // An opaque frame has no storage; the real document does.
      }
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    },
    { key: lastRouteStorageKey(tenant.users.student.id) },
  );

  await page.goto('/app/does-not-exist');
  await expect(page.getByRole('heading', { name: '404' })).toBeVisible(ARRIVAL);

  // Past the recorder's 300 ms settle, so a write would have happened.
  await page.waitForTimeout(600);

  const stored = await page.evaluate(
    (key: string) => window.localStorage.getItem(key),
    lastRouteStorageKey(tenant.users.student.id),
  );
  expect(stored, 'a catch-all route must never become the resumed route').toBeNull();
});

test('the launch shows the wordmark while the landing resolves', async ({ page, loginAs }) => {
  await loginAs('student');
  // Hold the landing open: the splash only paints while the area is unresolved.
  await page.route(/\/api\/v1\/me\/orgs/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.continue();
  });

  await page.goto('/dashboard');
  const splash = page.locator('output').filter({ hasText: 'StudiQ' });
  await expect(splash).toBeVisible();
  await expect(splash).toContainText('StudiQ');
  expect(
    await splash.evaluate((element) => getComputedStyle(element).animationName),
    'the wordmark runs the splash fade',
  ).toBe('splash-fade');
});
