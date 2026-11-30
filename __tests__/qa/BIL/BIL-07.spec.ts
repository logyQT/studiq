import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * BIL-07 — individual plan upgrade through the prorated difference (#1610).
 *
 * A student on Plus (`plus`, 19,99 zł/mies.) moves to Pro (`pro`, 39,99 zł/mies.)
 * from `/app/billing`. The mock driver prices the change from the catalogue, so
 * the dialog asks for 20,00 zł today and the Checkout form completes the change
 * through the `plan_change` command. The plan moves only after that payment.
 *
 * Tenant: `__tests__/qa/profiles/BIL-07.json` declares the `content` profile with
 * `personalPlan: "plus"` — the organization gives the case a second layer to
 * prove untouched, the student under test owns the personal Plus plan, and the
 * manager (org role `admin`) is the reader of that layer:
 *
 *   bun scripts/qa-tenant.ts BIL-07 --fresh
 *
 * The student is an org `member` without a seat, so `/me/personal-plan` is the
 * plan the card reads and `/app/billing` acts on (`scope=personal`). The change
 * writes only this tenant's `profiles.personal_plan_key` for the student plus
 * one `payments` row for the difference; the organization plan (`launch`) and
 * the manager's absent personal plan do not move.
 *
 * Acceptance points:
 * 1. The dialog names Plus → Pro, asks 20,00 zł today, says the rest of the
 *    period is already paid so only the difference is due, and offers
 *    „Zapłać i zmień plan”.
 * 2. Confirming opens `/checkout?kind=plan_change&plan_id=pro&from=plus&amount=2000`
 *    with the simulated-payment warning and a summary „StudiQ Plus → StudiQ Pro”
 *    for 20,00 zł.
 * 3. Paying records the change: `/me/personal-plan` is `pro`, the payment row is
 *    2000 minor units for `pro`, and the organization stays on `launch`.
 *
 * Walk: 2026-11-30, commit e08563b4, served at http://localhost:3001 with
 * PAYMENT_DRIVER=mock — green (10.3 s, then 8.8 s from a fresh tenant).
 * Admitted: 5/5 fresh-tenant runs; the retry probe failed attempt 0 once and
 * the retry passed against its own tenant.
 *
 * Mutation (proves this spec can fail): `MockPaymentGateway.previewChange`,
 * `amountDue: Math.max(0, input.targetAmount - input.currentAmount)` →
 * `amountDue: input.targetAmount`, rebuilt. Point 1 went red:
 * „the difference, not the full Pro price” — Expected "20,00",
 * Received "…Do zapłaty dziś39,99 zł…".
 */

const CASE = 'BIL-07';

const CARD = {
  number: '4242424242424242',
  expiry: '1230',
  cvc: '123',
  name: 'Test Student',
} as const;

const COPY = {
  currentPlan: 'Obecny plan',
  targetPlan: 'Nowy plan',
  amount: 'Do zapłaty dziś',
  plus: 'StudiQ Plus',
  pro: 'StudiQ Pro',
  credited: 'Pozostały okres masz już opłacony, więc płacisz tylko różnicę.',
  payAndSwitch: 'Zapłać i zmień plan',
  summary: 'Podsumowanie zamówienia',
  total: 'Razem',
  secured: /Zabezpieczone przez StudiQ Pay.*brak rzeczywistych opłat w trybie deweloperskim/,
  success: /Płatność udana! Przekierowywanie/,
  successPageTitle: 'Zakup udany!',
} as const;

interface PlanResponse {
  key: string;
  name: string;
}

interface PaymentItem {
  planKey: string;
  amount: number;
  currency: string;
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

test.describe('@case:BIL-07 @area:BIL @prio:P1 individual plan upgrade', () => {
  test('pays the difference for Plus → Pro and moves only the personal plan', async ({ page }) => {
    test.setTimeout(180_000);

    const tenant: QaTenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} runs on the content tenant profile`).toBe('content');
    expect(tenant.personalPlan, `${CASE} seeds the student on Plus`).toBe('plus');
    expect(tenant.org, `${CASE} needs an organization layer to leave untouched`).toBeTruthy();
    expect(tenant.runSuffix, 'seed with --fresh: every run owns a new tenant').toBeTruthy();
    const orgId = tenant.org!.id;

    await loginAs(page, tenant, 'student', { locale: 'pl' });
    await expect(page).toHaveURL(/\/app$/, { timeout: 20_000 });
    expect((await personalPlan(page)).key, 'the case starts on Plus').toBe('plus');

    // ── Step 1: the dialog prices the difference ────────────────────────────
    await page.goto('/app/billing');
    await page.getByRole('button', { name: /StudiQ Pro · 39,99/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(COPY.currentPlan, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.plus, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.targetPlan, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.pro, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.amount, { exact: true })).toBeVisible();
    await expect(dialog, 'the difference, not the full Pro price').toContainText('20,00');
    await expect(dialog.getByText(COPY.credited, { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: COPY.payAndSwitch })).toBeVisible();
    // Opening the preview wrote nothing.
    expect((await personalPlan(page)).key, 'the preview leaves the plan on Plus').toBe('plus');

    // ── Step 2: the mock Checkout carries the difference ────────────────────
    await dialog.getByRole('button', { name: COPY.payAndSwitch }).click();
    await expect(page).toHaveURL(/\/checkout\?kind=plan_change&.*plan_id=pro/, {
      timeout: 20_000,
    });
    const url = new URL(page.url());
    expect(url.searchParams.get('from'), 'the form names the plan moved from').toBe('plus');
    expect(url.searchParams.get('amount'), 'the form carries the difference').toBe('2000');

    const summary = page.locator('[data-slot="card"]').filter({ hasText: COPY.summary });
    await expect(summary).toBeVisible();
    await expect(summary, 'the summary names both plans').toContainText(/StudiQ Plus → StudiQ Pro/);
    await expect(summary, 'the summary shows the difference').toContainText('20,00');
    await expect(summary.getByText(COPY.total, { exact: true })).toBeVisible();
    await expect(page.getByText(COPY.secured), 'the simulated-payment warning').toBeVisible();

    await page.locator('#cardNumber').fill(CARD.number);
    await page.locator('#expiry').fill(CARD.expiry);
    await page.locator('#cvc').fill(CARD.cvc);
    await page.locator('#cardName').fill(CARD.name);
    const pay = page.getByRole('button', { name: /Zapłać 20,00/ });
    await expect(pay).toBeEnabled();

    const webhookResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/v1/stripe/webhook',
    );
    await pay.click();
    const webhook = await webhookResponse;
    expect(webhook.status(), 'POST /api/v1/stripe/webhook (plan change)').toBe(200);

    // ── Step 3: the plan moves after the payment ────────────────────────────
    await expect(page.getByText(COPY.success), 'the payment confirmation').toBeVisible();
    await expect(page, 'the success page follows the confirmation').toHaveURL(
      /\/billing\/success(\?|$)/,
      { timeout: 10_000 },
    );
    await expect(page.getByText(COPY.successPageTitle, { exact: true })).toBeVisible();
    await expect(page, 'the success page hands over to the student panel').toHaveURL(/\/app$/, {
      timeout: 15_000,
    });

    await expect.poll(async () => (await personalPlan(page)).key).toBe('pro');
    expect((await personalPlan(page)).name, 'the card names Pro').toBe(COPY.pro);

    const payments = await readPayments(page);
    const proPayments = payments.filter((payment) => payment.planKey === 'pro');
    expect(proPayments, 'the difference is recorded once').toHaveLength(1);
    expect(proPayments[0], 'the row carries the difference and the currency').toMatchObject({
      planKey: 'pro',
      amount: 2000,
      currency: 'PLN',
    });

    // ── The organization layer did not move ─────────────────────────────────
    await signOut(page);
    await loginAs(page, tenant, 'manager', { locale: 'pl', waitFor: /\/manage$/ });
    const orgAfter = await readOrganization(page, orgId);
    expect(orgAfter.plan, 'the personal upgrade never moves the organization plan').toBe('launch');
    const managerPlan = await page.request.get('/api/v1/me/personal-plan');
    expect(managerPlan.status(), 'the manager still holds no personal plan (ADR-0007)').toBe(404);
  });
});
