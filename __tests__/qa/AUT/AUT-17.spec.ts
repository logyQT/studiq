import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, type QaRole } from '#test/qa/fixtures/tenant';

/**
 * AUT-17 — a teacher on the routes of other roles.
 *
 * Contract (ADR-0015 §7.1 + §14.1): the area URLs are auth-only. A signed-in
 * teacher opening `/app`, `/app/flashcards`, `/manage` or `/manage/roles` gets
 * that page — no redirect, no 404 — and the caller's own reads decide what is
 * shown. `/setup` is the one first-run route: the already-onboarded teacher gets
 * its confirmation, and the deleted onboarding subroutes answer `404` instead of
 * a persona redirect.
 *
 * The legacy account (`teacher1@dev.local`, password `pass`) is replaced by the
 * case's own `content` tenant, seeded with a fresh run suffix before every
 * independent run:
 *
 *   bun scripts/qa-tenant.ts AUT-17 --profile content --fresh
 *
 * `content` is what the case needs: one organization whose educator has already
 * onboarded, which is exactly the state the `/setup` parenthetical describes.
 * Every identity is derived from `tenantKey('qa/cases/AUT-17.md',
 * 'AUT-17#<run>', 'qa-shared')` + `tenantId`, and the spec reads only
 * `qa/.tenants/AUT-17.json` — no global admin setting, feature flag, plan row,
 * platform stat, singleton row or another worker's tenant is read or written.
 *
 * Adjacent regressions kept deliberately small, on the same surface:
 *   - the manager direction (`/app`, `/app/flashcards`, `/edu`) loads too, so a
 *     rule that redirected *everyone* would not leave the teacher case green;
 *   - an anonymous visitor gets `307 /login?next=…` for the same paths, which
 *     proves the area pages are still behind auth, not public.
 *
 * Polish copy is asserted because the case quotes the Polish UI; the fixture pins
 * `NEXT_LOCALE=pl` so a locale cookie from another case cannot change it.
 */

const CASE = 'AUT-17';

/** The dashboard each account type owns, with the breadcrumb marker it renders. */
const DASHBOARDS: Record<'teacher' | 'manager', { path: string; marker: string }> = {
  teacher: { path: '/edu', marker: 'Panel Nauczyciela' },
  manager: { path: '/manage', marker: 'Zarządzanie Uczelnią' },
};

/** The area routes of step 1: they load, they do not redirect. */
const AREA_ROUTES = ['/app', '/app/flashcards', '/manage', '/manage/roles'] as const;

/** The deleted manager onboarding route; it must return 404, not a persona redirect. */
const REMOVED_MANAGER_ROUTE = '/setup/org';

/** Sidebar entries that would prove another role's panel is on screen. */
const FOREIGN_NAV = {
  teacher: ['/app/study/learn', '/manage/members', '/manage/roles'],
  manager: ['/edu/flashcards', '/edu/assignments', '/app/study/learn'],
} as const;

const UI = {
  /** `/setup` confirmation for an already-onboarded teacher. */
  setupTitle: 'Gotowe. Miłej pracy.',
  loginTitle: 'Witaj ponownie',
} as const;

/** Sign in through the product API and keep the session in this page's context. */
async function signIn(page: Page, role: keyof typeof DASHBOARDS): Promise<void> {
  const tenant = loadTenant(CASE);
  const dashboard = DASHBOARDS[role];
  expect(dashboard, `${CASE} has no dashboard for role ${role}`).toBeTruthy();
  expect(tenant.users[role], `tenant ${CASE} has no seeded ${role}`).toBeTruthy();

  await loginAs(page, tenant, role, {
    locale: 'pl',
    waitFor: new RegExp(`${dashboard.path}$`),
  });

  await expect(page).toHaveURL(new RegExp(`${dashboard.path}$`), { timeout: 20_000 });
  await expect(
    page.locator('[data-slot="breadcrumb-page"]', { hasText: dashboard.marker }),
    `${role} starts on its own dashboard`,
  ).toBeVisible();
}

/**
 * The session really belongs to this tenant's user of this account type.
 *
 * `account_type` is asserted as **fixture identity** — the seeded account is the
 * one this case says it is — never as an authorization input; the landing and
 * the area routes read permissions, not the persona.
 */
async function expectTenantSession(page: Page, role: QaRole): Promise<void> {
  const tenant = loadTenant(CASE);
  const me = await page.request.get('/api/v1/auth/me');
  expect(me.ok(), 'GET /api/v1/auth/me').toBe(true);
  const body = await json<{
    data?: { user?: { email?: string; app_metadata?: { account_type?: string } } };
  }>(me);
  expect(body.data?.user?.email, 'the session belongs to the tenant user').toBe(
    tenant.users[role]?.email,
  );
  expect(body.data?.user?.app_metadata?.account_type, 'account type of the session').toBe(
    role === 'teacher' ? 'educator' : 'manager',
  );
}

/** An area route serves its page to this caller and keeps the URL. */
async function expectAreaLoads(page: Page, path: string): Promise<void> {
  const response = await page.request.get(path, { maxRedirects: 0 });
  expect(response.status(), `GET ${path} must render, not redirect`).toBe(200);

  await page.goto(path);
  await expect(page, `GET ${path} keeps its URL`).toHaveURL(new RegExp(`${path}$`));
  await expect(page.locator('[data-slot="sidebar"]')).toHaveCount(1);
}

/**
 * Assert the removed manager onboarding route is gone for the teacher while the
 * teacher's own dashboard stays clean of another role's panel.
 */
async function expectRemovedRouteGone(page: Page, role: keyof typeof DASHBOARDS): Promise<void> {
  const response = await page.request.get(REMOVED_MANAGER_ROUTE, { maxRedirects: 0 });
  expect(response.status(), `GET ${REMOVED_MANAGER_ROUTE} must answer 404`).toBe(404);

  const document = await page.goto(REMOVED_MANAGER_ROUTE);
  expect(document?.status(), `${REMOVED_MANAGER_ROUTE} document status`).toBe(404);

  await page.goto(DASHBOARDS[role].path);
  await expect(page).toHaveURL(new RegExp(`${DASHBOARDS[role].path}$`));
  await expect(
    page.locator('[data-slot="breadcrumb-page"]', { hasText: DASHBOARDS[role].marker }),
    `the ${role} dashboard is still displayed`,
  ).toBeVisible();

  // No other role's navigation may leak into the panel.
  for (const href of FOREIGN_NAV[role]) {
    await expect(page.locator(`a[href="${href}"]`), `a ${role} must not see ${href}`).toHaveCount(
      0,
    );
  }
  await expect(page.locator('[data-slot="sidebar"]')).toHaveCount(1);
}

test.describe('AUT-17 — a teacher on the routes of other roles', () => {
  test('every area route loads for the teacher and the removed setup subroute answers 404', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} runs on the content tenant profile`).toBe('content');
    expect(tenant.org, 'the content tenant owns its organization').not.toBeNull();
    expect(
      tenant.runSuffix,
      'seed with --fresh: every independent run owns a new tenant',
    ).toBeTruthy();

    await signIn(page, 'teacher');
    await expectTenantSession(page, 'teacher');

    // Step 1: the area URLs are navigation — the page loads for anyone signed in.
    for (const path of AREA_ROUTES) {
      await expectAreaLoads(page, path);
    }

    // The deleted subroute is gone; the teacher's own area still resolves from
    // the active org's permissions.
    await expectRemovedRouteGone(page, 'teacher');

    // ...and the teacher can still open its own dashboard afterwards.
    await page.goto('/edu');
    await expect(page).toHaveURL(/\/edu$/);
    await expect(
      page.locator('[data-slot="breadcrumb-page"]', { hasText: DASHBOARDS.teacher.marker }),
    ).toBeVisible();
  });

  test('/setup is allowed for the teacher and shows the confirmation when an org already exists', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tenant = loadTenant(CASE);
    expect(tenant.org, 'the content tenant owns its organization').not.toBeNull();

    await signIn(page, 'teacher');
    await expectTenantSession(page, 'teacher');

    // `/setup` is auth-only, so the proxy answers 200 instead of a redirect.
    const setup = await page.request.get('/setup', { maxRedirects: 0 });
    expect(setup.status(), 'GET /setup is allowed for an educator').toBe(200);

    const orgs = await page.request.get('/api/v1/me/orgs');
    expect(orgs.ok(), 'GET /api/v1/me/orgs').toBe(true);
    const orgList = await json<{ data?: { orgs?: Array<{ id: string; name: string }> } }>(orgs);
    expect(orgList.data?.orgs, 'the teacher belongs to an organization').toHaveLength(1);
    expect(orgList.data?.orgs?.[0]?.id).toBe(tenant.org!.id);
    expect(orgList.data?.orgs?.[0]?.name).toBe(tenant.org!.name);

    // The parenthetical of the case: an already-onboarded teacher sees the
    // confirmation, never the first-run action step.
    await page.goto('/setup');
    await expect(page).toHaveURL(/\/setup$/, { timeout: 20_000 });
    await expect(
      page.getByRole('heading', { level: 1, name: UI.setupTitle }),
      'the first-run action step is not shown to a teacher who already has an organization',
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Przygotuj swoją przestrzeń.' })).toHaveCount(0);
  });
});

test.describe('AUT-17 — adjacent regression paths', () => {
  test('the same area routes load for a manager, whose own dashboard is /manage', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signIn(page, 'manager');
    await expectTenantSession(page, 'manager');

    for (const path of ['/app', '/app/flashcards', '/edu'] as const) {
      await expectAreaLoads(page, path);
    }
  });

  test('an anonymous visitor is sent to /login, not to a dashboard', async ({ page }) => {
    test.setTimeout(120_000);

    for (const path of [...AREA_ROUTES, '/setup'] as const) {
      const response = await page.request.get(path, { maxRedirects: 0 });
      expect(response.status(), `GET ${path} without a session`).toBe(307);
      expect(response.headers().location, `Location of anonymous GET ${path}`).toBe(
        `/login?next=${encodeURIComponent(path)}`,
      );
    }

    // The browser follows the same redirect to the real login form.
    await page.goto('/manage');
    await expect(page).toHaveURL(/\/login\?next=%2Fmanage$/, { timeout: 20_000 });
    await expect(page.getByText(UI.loginTitle, { exact: true })).toBeVisible();
  });
});
