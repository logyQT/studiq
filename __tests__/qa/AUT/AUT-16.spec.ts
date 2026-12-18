import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, tenantUser } from '#test/qa/fixtures/tenant';

/**
 * AUT-16 — a student on the routes of other roles.
 *
 * Contract (ADR-0015 §7.1 + §14.1): a link is navigation, the API is the
 * boundary. The three area URLs are **auth-only**, so opening one is not a
 * redirect and not a 404 — the page loads and the caller's own reads decide. What
 * stays closed for a Member is the panel *data*: the roster read is empty or 403
 * (D25) and `/teacher/assignments` is 403 (no `assignment.read` on the Member
 * role). The org-scoped "no access in this org / switch org" card is the second
 * half of the phase and is pinned by its own case.
 *
 * `/setup` is auth-only (an untyped account must reach it), so a student gets
 * the page. The removed onboarding subroutes are deleted: a signed-in caller now
 * gets Next's `404`, never a persona redirect to `/dashboard`.
 *
 * The case was written against the legacy manual seed (`student1@dev.local`), but
 * it only needs *a* student session: the account comes from the case's own tenant
 * (`qa/cases/AUT-16.md`):
 *
 *   bun scripts/qa-tenant.ts AUT-16 --profile content --fresh
 *
 * Every assertion is a read inside that tenant, so no other worker's tenant and
 * no global row (admin settings, feature flags, plans, singletons) is touched.
 */

const CASE = 'AUT-16';
const APP_URL = process.env.QA_APP_URL ?? 'http://localhost:3010';
const STUDENT_HOME = '/app';

/** Step 1's area routes: the page loads, the data does not. */
const AREA_ROUTES = ['/edu', '/edu/assignments', '/manage', '/manage/members'] as const;

/** The deleted `/setup` subroutes answer a real 404; `/app/join` hits the app panel's 404 catch-all. */
const REMOVED_SETUP_ROUTES = ['/setup/org', '/setup/join', '/setup/classroom'] as const;
const REMOVED_APP_ROUTE = '/app/join';

/** The `Location` a redirect answered with, as the request that follows it. */
function redirectLocation(response: APIResponse): string {
  const location = response.headers().location;
  if (!location) throw new Error(`${CASE} redirect carries no Location header`);
  return location;
}

/** Path a redirect points at, resolved against the app origin. */
function redirectTarget(response: APIResponse): string {
  return new URL(redirectLocation(response), APP_URL).pathname;
}

/** The sidebar is the shell every area page renders; it is what "loaded" means. */
function sidebar(page: Page) {
  return page.locator('[data-slot="sidebar"]');
}

test('a student keeps the URL on every area route and only its own data is served', async ({
  page,
}) => {
  test.setTimeout(120_000);

  const tenant = loadTenant(CASE);
  const student = tenantUser(tenant, 'student');

  await loginAs(page, tenant, 'student');
  expect(new URL(page.url()).pathname, 'the student starts on their own dashboard').toBe(
    STUDENT_HOME,
  );

  const me = await page.request.get('/api/v1/auth/me');
  expect(me.status(), 'GET /api/v1/auth/me').toBe(200);
  expect((await json<{ data?: { user?: { email?: string } | null } }>(me)).data?.user?.email).toBe(
    student.email,
  );

  // Every document response of this test, so a page that answered with a
  // redirect would stand out from the 200 document the contract promises.
  const documents: { path: string; status: number }[] = [];
  page.on('response', (response) => {
    if (response.request().resourceType() !== 'document') return;
    documents.push({ path: new URL(response.url()).pathname, status: response.status() });
  });

  for (const route of AREA_ROUTES) {
    // 1. The route is auth-only: a page, not a redirect (§14.1's bookmarked URL).
    const gate = await page.request.get(route, { maxRedirects: 0 });
    expect(gate.status(), `${route} must load for a member, not redirect`).toBe(200);

    // 2. The RSC fetch the client router makes is not answered by an auth or
    //    persona redirect either. Next canonicalises a bare RSC request with a
    //    `307` to the same path (`?_rsc`, its cache-buster), so what must hold
    //    here is that this framework hop is the *only* one — never `/login` or
    //    `/setup` — and that the canonical URL answers with the page.
    const routerRequest = await page.request.get(`${route}?_rsc=qa-aut-16`, {
      headers: { RSC: '1' },
      maxRedirects: 0,
    });
    const routerStatus = routerRequest.status();
    expect(
      [200, 307],
      `${route} (RSC) must answer the page or Next's canonical RSC redirect, got ${routerStatus}`,
    ).toContain(routerStatus);
    if (routerStatus === 307) {
      expect(redirectTarget(routerRequest), `${route} (RSC) must stay on this route`).toBe(route);
      const canonical = await page.request.get(redirectLocation(routerRequest), {
        headers: { RSC: '1' },
        maxRedirects: 0,
      });
      expect(canonical.status(), `${route} (RSC) canonical URL must answer with the page`).toBe(
        200,
      );
    }

    // 3. The browser keeps the URL and renders the dashboard shell.
    await page.goto(route);
    expect(new URL(page.url()).pathname, `${route} must keep its URL`).toBe(route);
    await expect(sidebar(page), `the shell rendered for ${route}`).toHaveCount(1);

    const hops = documents.filter((entry) => entry.path === route).map((entry) => entry.status);
    expect(hops.length, `${route} must be requested as a document`).toBeGreaterThan(0);
    expect(
      hops.every((status) => status === 200),
      `${route} document must be served, got ${JSON.stringify(hops)}`,
    ).toBe(true);
  }

  // The panel data is gated, not only the pages. The assignment list has no deny
  // shape other than the error: a Member role carries no assignment.read, so it
  // stays 403 (2b-6: the key, not the persona, decides).
  const assignments = await page.request.get('/api/v1/teacher/assignments');
  expect(assignments.status(), 'GET /api/v1/teacher/assignments as a student').toBe(403);
  expect(await assignments.json()).toMatchObject({ success: false, error: 'FORBIDDEN' });

  // The stats read is a content key the Member role holds at `own` (2b-6), so
  // the teacher-stats route answers 200 with the caller's OWN content only —
  // never the teacher's aggregates. 403 stays accepted as an alternative.
  const stats = await page.request.get('/api/v1/stats/teacher');
  expect([403, 200], 'GET /api/v1/stats/teacher as a student').toContain(stats.status());
  if (stats.status() === 403) {
    expect(await stats.json()).toMatchObject({ success: false, error: 'FORBIDDEN' });
  } else {
    const statsBody = await json<{ success: boolean; data?: { totalQuestions?: number } }>(stats);
    expect(statsBody).toMatchObject({ success: true });
    expect(
      statsBody.data?.totalQuestions,
      'own-scope stats: the member owns no questions, so no teacher aggregate can leak',
    ).toBe(0);
    expect(
      JSON.stringify(statsBody),
      'the member stats carry no teacher content (own-scope read)',
    ).not.toContain('teacher');
  }

  // D25: the roster read is a capability a plain Member role lacks, and its
  // deny shape is an empty list. `403` stays accepted as the documented
  // alternative, but a `200` must carry no row — so any member row fails here.
  const members = await page.request.get('/api/v1/organization/members');
  const membersBody = await json<{ success: boolean; data?: unknown[]; error?: string }>(members);
  expect(
    [200, 403],
    `GET /api/v1/organization/members as a student → ${JSON.stringify(membersBody)}`,
  ).toContain(members.status());
  if (members.status() === 403) {
    expect(membersBody).toMatchObject({ success: false, error: 'FORBIDDEN' });
  } else {
    expect(membersBody).toEqual({ success: true, data: [] });
  }
  const membersRaw = JSON.stringify(membersBody);
  expect(membersRaw, 'the roster deny leaks no e-mail').not.toContain('@');
  expect(membersRaw, 'the roster deny leaks the student').not.toContain(student.email);
});

test('a student gets /setup while the removed routes no longer render their pages', async ({
  page,
}) => {
  test.setTimeout(90_000);

  const tenant = loadTenant(CASE);
  await loginAs(page, tenant, 'student', { locale: 'pl' });

  // `/setup` is auth-only and this student already has an organization, so the
  // shell renders the confirmation rather than the first-run action step.
  const setup = await page.request.get('/setup', { maxRedirects: 0 });
  expect(setup.status(), 'GET /setup must load for a member').toBe(200);
  await page.goto('/setup');
  expect(new URL(page.url()).pathname).toBe('/setup');
  await expect(page.getByRole('heading', { level: 1, name: 'Gotowe. Miłej pracy.' })).toBeVisible();

  for (const route of REMOVED_SETUP_ROUTES) {
    // The deleted subroutes keep no page: the signed-in caller gets a real 404,
    // and the proxy no longer redirects them through a persona exception.
    const gate = await page.request.get(route, { maxRedirects: 0 });
    expect(gate.status(), `${route} must answer 404`).toBe(404);

    const document = await page.goto(route);
    expect(document?.status(), `${route} document status`).toBe(404);
  }

  // `/app/join` keeps no join page: the `/app` catch-all owns the path and
  // renders the panel's own 404 view inside the student shell with HTTP 200
  // (PUB-08).
  const appRemoved = await page.request.get(REMOVED_APP_ROUTE, { maxRedirects: 0 });
  expect(appRemoved.status(), `${REMOVED_APP_ROUTE} renders the panel 404 view with HTTP 200`).toBe(
    200,
  );
  const appDocument = await page.goto(REMOVED_APP_ROUTE);
  expect(appDocument?.status(), `${REMOVED_APP_ROUTE} document status`).toBe(200);
  await expect(page).toHaveURL(new RegExp(`${REMOVED_APP_ROUTE}$`));
  await expect(page.locator('main h1')).toHaveText('404');
  await expect(page.locator('main h2')).toHaveText('No to niezłe combo...');
  await expect(page.locator('#token')).toHaveCount(0);
  await expect(page.locator('#setup-invite-code')).toHaveCount(0);
});

test('the auth-only rule still serves a teacher the teacher routes', async ({ page }) => {
  test.setTimeout(90_000);

  const tenant = loadTenant(CASE);
  const teacher = tenantUser(tenant, 'teacher');

  await loginAs(page, tenant, 'teacher');

  const gate = await page.request.get('/edu/assignments', { maxRedirects: 0 });
  expect(gate.status(), 'GET /edu/assignments as the teacher').toBe(200);

  await page.goto('/edu/assignments');
  expect(new URL(page.url()).pathname).toBe('/edu/assignments');
  await expect(page.locator('a[href="/edu/questions"]').first()).toBeVisible();

  const me = await page.request.get('/api/v1/auth/me');
  expect((await json<{ data?: { user?: { email?: string } | null } }>(me)).data?.user?.email).toBe(
    teacher.email,
  );
});

test('the auth-only rule still serves a manager the manager routes', async ({ page }) => {
  test.setTimeout(90_000);

  const tenant = loadTenant(CASE);
  const teacher = tenantUser(tenant, 'teacher');

  await loginAs(page, tenant, 'manager');

  const gate = await page.request.get('/manage/members', { maxRedirects: 0 });
  expect(gate.status(), 'GET /manage/members as the manager').toBe(200);

  await page.goto('/manage/members');
  expect(new URL(page.url()).pathname).toBe('/manage/members');
  await expect(page.locator('a[href="/manage/roles"]').first()).toBeVisible();
  // The manager sees this tenant's own members, not another worker's.
  await expect(page.getByText(teacher.email).first()).toBeVisible();
});
