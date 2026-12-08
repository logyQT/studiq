import type { Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { expect, test } from '#test/e2e/fixtures/tenant';

/**
 * A cold `/app` load selects the first org **once** (#1850).
 *
 * The tenant profile is the default `bare` graph: one student who is a member of
 * one organization. The login here is deliberately not the fixture's `signIn`,
 * which seeds an `active_org_id` cookie before the first navigation — that cookie
 * is what makes a load warm. Without it the scope is `unset`, and `useOrgs`
 * selects the first membership.
 *
 * `useOrgs` has 43 call sites, so the assertion is about the number of observers,
 * not about the switch working: a per-instance latch made every mounted instance
 * post the same switch, and the unguarded run printed 19.
 */

interface OrgsAnswer {
  orgs: { id: string; isActive: boolean }[];
}

/** The active membership the server reports for this context's cookies. */
async function activeOrgIds(page: Page): Promise<string[]> {
  const response = await page.request.get('/api/v1/me/orgs');
  expect(response.status(), 'GET /api/v1/me/orgs').toBe(200);
  const body = await json<{ success: boolean; data: OrgsAnswer }>(response);
  expect(body.success, 'GET /api/v1/me/orgs success').toBe(true);
  return body.data.orgs.filter((org) => org.isActive).map((org) => org.id);
}

test('a cold /app load posts the first-org switch once', async ({ page, tenant }) => {
  const student = tenant.users.student;
  const login = await page.request.post('/api/v1/auth/login', {
    data: { email: student.email, password: student.password },
    maxRetries: 2,
  });
  expect(login.status(), `login ${student.email}`).toBe(200);

  const switches: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === 'POST' && pathname === '/api/v1/me/orgs/switch') {
      switches.push(pathname);
    }
  });

  await page.goto('/app');

  // Settle on server state: the cookie the switch writes is what `/me/orgs`
  // reads back, so one active membership means the selection landed.
  await expect.poll(() => activeOrgIds(page)).toEqual([tenant.org.id]);
  // A trailing request would still be in flight after the cookie lands. Poll the
  // count for a quiet interval instead of `networkidle`, which can hang on a
  // page that keeps a request open (NFR-05): the poll retries until two reads
  // 200 ms apart agree, so a burst that is still arriving keeps it retrying
  // instead of reaching the assertion mid-flight.
  await expect
    .poll(
      async () => {
        const seen = switches.length;
        await page.waitForTimeout(200);
        return switches.length === seen ? seen : -1;
      },
      { timeout: 10_000, message: 'POST /api/v1/me/orgs/switch stops arriving' },
    )
    .toBeGreaterThanOrEqual(0);

  console.log(`${switches.length} POST /api/v1/me/orgs/switch on a cold /app load`);
  expect(switches, 'POST /api/v1/me/orgs/switch on a cold /app load').toHaveLength(1);
});
