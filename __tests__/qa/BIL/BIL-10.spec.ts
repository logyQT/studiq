import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * BIL-10 — organization plan downgrade, applied by the simulation (#1610).
 *
 * The manager moves the organization from Hub (`hub`, 299,00 zł/mies.) to Team
 * (`team`, 99,00 zł/mies.) on `/manage/billing`. A real provider keeps Hub to
 * `current_period_end` and charges nothing today; the simulated provider keeps
 * no renewal boundary, so it applies Team at once. The dialog must say so and
 * label the change a simulation instead of naming a renewal date.
 *
 * Tenant: `__tests__/qa/profiles/BIL-10.json` declares the `content` profile on
 * the `hub` plan with its manager in an `admin` org role, so the caller holds
 * `org.billing.manage`:
 *
 *   bun scripts/qa-tenant.ts BIL-10 --fresh
 *
 * Acceptance points:
 * 1. The dialog names Hub → Team, shows „Brak opłaty dziś”, and says
 *    „Plan zmienia się od razu. To symulacja płatności.” — never the dated
 *    „Zachowujesz plan … do …” rule that belongs to the real path.
 * 2. Confirming moves the organization to Team immediately, with no Checkout
 *    form and no payment row.
 * 3. The manager still holds no personal plan.
 *
 * Walk: 2026-11-30, commit e08563b4, served at http://localhost:3001 with
 * PAYMENT_DRIVER=mock — green (5.2 s, then 2.3 s from a fresh tenant).
 * Admitted: 5/5 fresh-tenant runs; the retry probe failed attempt 0 once and
 * the retry passed against its own tenant.
 *
 * Mutation (proves this spec can fail): `MockPaymentGateway.changePlan`,
 * the downgrade branch's `plan_id: input.targetPlanKey` → `input.currentPlanKey`,
 * rebuilt. Point 2 went red: Expected "team", Received "hub".
 */

const CASE = 'BIL-10';

const COPY = {
  currentPlan: 'Obecny plan',
  targetPlan: 'Nowy plan',
  amount: 'Do zapłaty dziś',
  noCharge: 'Brak opłaty dziś',
  hub: 'StudiQ Hub',
  team: 'StudiQ Team',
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
  name: string;
  plan: string;
}

async function readPlan(page: Page): Promise<PlanResponse> {
  const response = await page.request.get('/api/v1/me/plan');
  expect(response.status(), 'GET /api/v1/me/plan').toBe(200);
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

test.describe('@case:BIL-10 @area:BIL @prio:P2 organization plan downgrade', () => {
  test('drops Hub to Team for free and says the simulation applies it now', async ({ page }) => {
    test.setTimeout(180_000);

    const tenant: QaTenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} runs on the content tenant profile`).toBe('content');
    expect(tenant.plan, `${CASE} seeds the organization on Hub`).toBe('hub');
    expect(tenant.org, `${CASE} needs its own organization`).toBeTruthy();
    expect(tenant.runSuffix, 'seed with --fresh: every run owns a new tenant').toBeTruthy();
    const orgId = tenant.org!.id;

    await loginAs(page, tenant, 'manager', { locale: 'pl' });
    await expect(page).toHaveURL(/\/manage$/, { timeout: 20_000 });
    expect((await readOrganization(page, orgId)).plan, 'the case starts on Hub').toBe('hub');
    expect((await readPlan(page)).key, '/me/plan resolves the organization plan').toBe('hub');
    const paymentsBefore = await readPayments(page);

    // ── Step 1: the dialog states the simulated, free downgrade ─────────────
    await page.goto('/manage/billing');
    await page.getByRole('button', { name: /StudiQ Team · 99,00/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(COPY.currentPlan, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.hub, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.targetPlan, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.team, { exact: true })).toBeVisible();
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

    await expect.poll(async () => (await readOrganization(page, orgId)).plan).toBe('team');
    expect((await readPlan(page)).key, 'the active organization plan is Team').toBe('team');

    // A downgrade is no purchase: no new payment row for the target plan.
    const paymentsAfter = await readPayments(page);
    expect(paymentsAfter, 'the downgrade appends no payment row').toHaveLength(
      paymentsBefore.length,
    );

    // ── The personal layer did not move ─────────────────────────────────────
    const personal = await page.request.get('/api/v1/me/personal-plan');
    expect(personal.status(), 'the manager still holds no personal plan (ADR-0007)').toBe(404);
  });
});
