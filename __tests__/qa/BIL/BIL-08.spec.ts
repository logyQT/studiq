import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * BIL-08 — individual plan downgrade, applied by the simulation (#1610).
 *
 * A student on Pro (`pro`, 39,99 zł/mies.) moves to Plus (`plus`, 19,99 zł/mies.)
 * from `/app/billing`. A real provider keeps Pro to `current_period_end` and
 * charges nothing today; the simulated provider keeps no renewal boundary, so it
 * applies the lower plan at once. The dialog must say so and label the change a
 * simulation instead of naming a renewal date.
 *
 * Tenant: `__tests__/qa/profiles/BIL-08.json` declares the `content` profile with
 * `personalPlan: "pro"` — the student owns Pro, the organization gives the case
 * a second layer to prove untouched, and the manager (org role `admin`) reads
 * that layer:
 *
 *   bun scripts/qa-tenant.ts BIL-08 --fresh
 *
 * Acceptance points:
 * 1. The dialog names Pro → Plus, shows „Brak opłaty dziś”, and says
 *    „Plan zmienia się od razu. To symulacja płatności.” — never the dated
 *    „Zachowujesz plan … do …” rule that belongs to the real path.
 * 2. Confirming moves the personal plan to Plus immediately, with no Checkout
 *    form and no payment row.
 * 3. The organization stays on `launch`; the manager still holds no personal plan.
 *
 * Walk: 2026-11-30, commit e08563b4, served at http://localhost:3001 with
 * PAYMENT_DRIVER=mock — green (5.4 s, then 2.7 s from a fresh tenant).
 * Admitted: 5/5 fresh-tenant runs; the retry probe failed attempt 0 once and
 * the retry passed against its own tenant.
 *
 * Mutation (proves this spec can fail): `MockPaymentGateway.changePlan`,
 * the downgrade branch's `plan_id: input.targetPlanKey` → `input.currentPlanKey`,
 * rebuilt. Point 2 went red: Expected "plus", Received "pro".
 */

const CASE = 'BIL-08';

const COPY = {
  currentPlan: 'Obecny plan',
  targetPlan: 'Nowy plan',
  amount: 'Do zapłaty dziś',
  noCharge: 'Brak opłaty dziś',
  pro: 'StudiQ Pro',
  plus: 'StudiQ Plus',
  appliesNow: 'Plan zmienia się od razu. To symulacja płatności.',
  confirm: 'Potwierdź zmianę',
  applied: 'Plan został zmieniony.',
} as const;

interface PlanResponse {
  key: string;
  name: string;
}

interface PaymentItem {
  planKey: string;
}

interface OrganizationDetail {
  id: string;
  plan: string;
}

async function personalPlan(page: Page): Promise<PlanResponse> {
  const response = await page.request.get('/api/v1/me/personal-plan');
  expect(response.status(), 'GET /api/v1/me/personal-plan').toBe(200);
  return (await json<{ data: PlanResponse }>(response)).data;
}

async function readPayments(page: Page): Promise<PaymentItem[]> {
  const response = await page.request.get('/api/v1/me/payments');
  expect(response.status(), 'GET /api/v1/me/payments').toBe(200);
  return (await json<{ data: PaymentItem[] }>(response)).data;
}

async function readOrganization(page: Page, orgId: string): Promise<OrganizationDetail> {
  const response = await page.request.get(`/api/v1/organization/${orgId}`);
  expect(response.status(), `GET /api/v1/organization/${orgId}`).toBe(200);
  return (await json<{ data: OrganizationDetail }>(response)).data;
}

async function signOut(page: Page): Promise<void> {
  const response = await page.request.post('/api/v1/auth/logout');
  expect(response.status(), 'POST /api/v1/auth/logout').toBe(200);
}

test.describe('@case:BIL-08 @area:BIL @prio:P2 individual plan downgrade', () => {
  test('drops Pro to Plus for free and says the simulation applies it now', async ({ page }) => {
    test.setTimeout(180_000);

    const tenant: QaTenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} runs on the content tenant profile`).toBe('content');
    expect(tenant.personalPlan, `${CASE} seeds the student on Pro`).toBe('pro');
    expect(tenant.org, `${CASE} needs an organization layer to leave untouched`).toBeTruthy();
    expect(tenant.runSuffix, 'seed with --fresh: every run owns a new tenant').toBeTruthy();
    const orgId = tenant.org!.id;

    await loginAs(page, tenant, 'student', { locale: 'pl' });
    await expect(page).toHaveURL(/\/app$/, { timeout: 20_000 });
    expect((await personalPlan(page)).key, 'the case starts on Pro').toBe('pro');
    const paymentsBefore = await readPayments(page);

    // ── Step 1: the dialog states the simulated, free downgrade ─────────────
    await page.goto('/app/billing');
    await page.getByRole('button', { name: /StudiQ Plus · 19,99/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(COPY.currentPlan, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.pro, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.targetPlan, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.plus, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.amount, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.noCharge, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.appliesNow, { exact: true })).toBeVisible();
    // The dated rule is the real path's: the simulation must not claim a renewal.
    await expect(dialog).not.toContainText('Zachowujesz plan');

    // ── Step 2: confirming applies the plan, with no Checkout ───────────────
    await dialog.getByRole('button', { name: COPY.confirm }).click();
    await expect(page.getByText(COPY.applied)).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(page).not.toHaveURL(/\/checkout/);

    await expect.poll(async () => (await personalPlan(page)).key).toBe('plus');
    expect((await personalPlan(page)).name, 'the card names Plus').toBe(COPY.plus);

    // A downgrade is no purchase: no new payment row for the target plan.
    const paymentsAfter = await readPayments(page);
    expect(paymentsAfter, 'the downgrade appends no payment row').toHaveLength(
      paymentsBefore.length,
    );

    // ── The organization layer did not move ─────────────────────────────────
    await signOut(page);
    await loginAs(page, tenant, 'manager', { locale: 'pl', waitFor: /\/manage$/ });
    const orgAfter = await readOrganization(page, orgId);
    expect(orgAfter.plan, 'the personal downgrade never moves the organization plan').toBe(
      'launch',
    );
    const managerPlan = await page.request.get('/api/v1/me/personal-plan');
    expect(managerPlan.status(), 'the manager still holds no personal plan (ADR-0007)').toBe(404);
  });
});
