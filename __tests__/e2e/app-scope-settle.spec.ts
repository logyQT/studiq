import type { Page } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { expect, test, type Tenant } from '#test/e2e/fixtures/tenant';
import { requireE2eAppUrl } from '#test/helpers/e2e-app-url';
import { json } from '#test/helpers/json';

/**
 * #1710 — `/app` must not read content before the active scope is known.
 *
 * Repro: a member owns a personal bank, belongs to an org, and the session has
 * no `active_org_id` and no `active_scope` cookie (a second device). The member
 * opens the personal bank's deep link. Without the scope gate the bank screen
 * reads at once, `['orgs']` settles, and the first-org auto-selection changes
 * the server scope in place — no navigation, so the mounted page keeps the
 * personal rows under the org.
 *
 * The assertions are the ones the fix must satisfy together:
 *
 * - the deep link stays (the auto-selection must not navigate, #458);
 * - the org cookie appears (the switch ran);
 * - exactly one `GET /questions/banks/<id>` runs, after the switch, and it is
 *   the org-scope answer `404` — a read taken before the switch would be a
 *   second response, or a `200` that renders the personal bank;
 * - the not-found copy renders and the bank name does not.
 *
 * Mutation (manual, because the runner starts no app of its own): unwire
 * `ScopeGate` from `AppShell`'s `/app` branch, rebuild, and re-run this spec. The
 * spec fails on the request sequence (a personal `200` before the switch) and on
 * the visible bank name. Restored: green.
 */
const CASE_TIMEOUT_MS = 90_000;

interface BankRow {
  id: string;
  name: string;
}

interface ResponseStep {
  kind: 'switch' | 'bank-read';
  status: number;
}

/** Sign in through the API, then keep the session cookies but add no scope hint. */
async function signInWithoutScope(page: Page, tenant: Tenant): Promise<void> {
  const user = tenant.users.student;
  const response = await page.request.post('/api/v1/auth/login', {
    data: { email: user.email, password: user.password },
    maxRetries: 2,
  });
  expect(response.ok(), await response.text()).toBe(true);

  // The app writes `active_org_id` only on a switch, so a fresh context has
  // none; this pins the locale only and deliberately leaves both scope cookies
  // absent, which is the repro's precondition.
  const host = new URL(requireE2eAppUrl(test.info().project.use.baseURL)).hostname;
  await page.context().addCookies([{ name: 'NEXT_LOCALE', value: 'en', domain: host, path: '/' }]);
}

/** A personal bank: no active org on this request, so `organization_id` is null. */
async function createPersonalBank(page: Page, name: string): Promise<BankRow> {
  const response = await page.request.post('/api/v1/questions/banks', { data: { name } });
  expect(response.status(), await response.text()).toBe(201);
  const body = await json<{ data: BankRow }>(response);
  expect(body.data.name).toBe(name);
  return body.data;
}

function activeOrgCookie(page: Page): Promise<string | undefined> {
  return page
    .context()
    .cookies()
    .then((cookies) => cookies.find((cookie) => cookie.name === 'active_org_id')?.value);
}

test('a personal bank URL opened before the first-org selection never keeps its rows (#1710)', async ({
  page,
  tenant,
}) => {
  test.setTimeout(CASE_TIMEOUT_MS);

  await signInWithoutScope(page, tenant);
  const bank = await createPersonalBank(
    page,
    `QA1710 Personal ${Date.now()}-${Math.floor(Math.random() * 10_000)}`,
  );

  const steps: ResponseStep[] = [];
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path === '/api/v1/me/orgs/switch') {
      steps.push({ kind: 'switch', status: response.status() });
      return;
    }
    if (path === `/api/v1/questions/banks/${bank.id}` && response.request().method() === 'GET') {
      steps.push({ kind: 'bank-read', status: response.status() });
    }
  });

  await page.goto(`/app/questions/${bank.id}`);

  await expect(page.getByRole('heading', { name: t('EntityNotFound.bank_not_found') })).toBeVisible(
    { timeout: 15_000 },
  );
  await expect(page.getByText(bank.name, { exact: true })).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe(`/app/questions/${bank.id}`);

  await expect.poll(() => activeOrgCookie(page)).toBe(tenant.org.id);

  await expect.poll(() => steps.filter((step) => step.kind === 'bank-read').length).toBe(1);
  const firstRead = steps.findIndex((step) => step.kind === 'bank-read');
  // The page may not read before the scope settles: every step ahead of the one
  // read is the switch (several `useOrgs` mounts can post it; that burst is
  // pre-existing and tracked separately).
  expect(firstRead).toBeGreaterThan(0);
  expect(steps.slice(0, firstRead).every((step) => step.kind === 'switch')).toBe(true);
  expect(steps[firstRead]?.status).toBe(404);
});
