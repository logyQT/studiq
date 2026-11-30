import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * BIL-09 — organization plan upgrade through the prorated difference (#1610).
 *
 * The manager moves the organization from Team (`team`, 99,00 zł/mies.) to Hub
 * (`hub`, 299,00 zł/mies.) on `/manage/billing`. The mock driver prices the
 * change from the catalogue, so the dialog asks for 200,00 zł today and the
 * Checkout form completes it through `plan_change`. The organization moves only
 * after that payment.
 *
 * Tenant: `__tests__/qa/profiles/BIL-09.json` declares the `content` profile on
 * the `team` plan (through the same `change_org_plan` RPC the billing webhook
 * uses) with its manager in an `admin` org role, so the caller holds
 * `org.billing.manage` and owns both actions:
 *
 *   bun scripts/qa-tenant.ts BIL-09 --fresh
 *
 * The change writes only this tenant's `organizations.plan` plus one `payments`
 * row for the difference. The manager owns no personal plan (ADR-0007) and the
 * change must not mint one.
 *
 * Acceptance points:
 * 1. The dialog names Team → Hub, asks 200,00 zł today, says the rest of the
 *    period is already paid so only the difference is due, and offers
 *    „Zapłać i zmień plan”.
 * 2. Confirming opens `/checkout?kind=plan_change&plan_id=hub&from=team&amount=20000`
 *    with the target organization, the summary „StudiQ Team → StudiQ Hub” and
 *    200,00 zł, and the simulated-payment warning.
 * 3. Paying records the change: the organization plan is `hub`, `/me/plan` is
 *    Hub, the payment row is 20000 minor units for `hub`, and the manager still
 *    holds no personal plan.
 *
 * Walk: 2026-11-30, commit e08563b4, served at http://localhost:3001 with
 * PAYMENT_DRIVER=mock — green (11.6 s, then 7.5 s from a fresh tenant).
 * Admitted: 5/5 fresh-tenant runs; the retry probe failed attempt 0 once and
 * the retry passed against its own tenant.
 *
 * Mutation (proves this spec can fail): `MockPaymentGateway.changePlan`, the
 * upgrade branch's `orgParam` emptied, rebuilt. Point 2 went red: „the form
 * names the billed organization” — Expected the organization id, Received null.
 *
 * A second mutation is also valid: `recordPurchase`'s `amount` →
 * `plan.priceMonthly`, rebuilt; point 3 fails on a 29900 payment row instead of
 * the 20000 difference.
 */

const CASE = 'BIL-09';

const CARD = {
  number: '4242424242424242',
  expiry: '1230',
  cvc: '123',
  name: 'QA Manager',
} as const;

const COPY = {
  currentPlan: 'Obecny plan',
  targetPlan: 'Nowy plan',
  amount: 'Do zapłaty dziś',
  team: 'StudiQ Team',
  hub: 'StudiQ Hub',
  credited: 'Pozostały okres masz już opłacony, więc płacisz tylko różnicę.',
  payAndSwitch: 'Zapłać i zmień plan',
  summary: 'Podsumowanie zamówienia',
  total: 'Razem',
  targetOrg: 'Dla',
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
  planName: string;
  amount: number;
  currency: string;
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

test.describe('@case:BIL-09 @area:BIL @prio:P1 organization plan upgrade', () => {
  test('pays the difference for Team → Hub and moves only the organization', async ({ page }) => {
    test.setTimeout(180_000);

    const tenant: QaTenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} runs on the content tenant profile`).toBe('content');
    expect(tenant.plan, `${CASE} seeds the organization on Team`).toBe('team');
    expect(tenant.org, `${CASE} needs its own organization`).toBeTruthy();
    expect(tenant.runSuffix, 'seed with --fresh: every run owns a new tenant').toBeTruthy();
    const orgId = tenant.org!.id;

    await loginAs(page, tenant, 'manager', { locale: 'pl' });
    await expect(page).toHaveURL(/\/manage$/, { timeout: 20_000 });
    expect((await readOrganization(page, orgId)).plan, 'the case starts on Team').toBe('team');
    expect((await readPlan(page)).key, '/me/plan resolves the organization plan').toBe('team');
    const paymentsBefore = await readPayments(page);

    // ── Step 1: the dialog prices the difference ────────────────────────────
    await page.goto('/manage/billing');
    await page.getByRole('button', { name: /StudiQ Hub · 299,00/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(COPY.currentPlan, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.team, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.targetPlan, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.hub, { exact: true })).toBeVisible();
    await expect(dialog.getByText(COPY.amount, { exact: true })).toBeVisible();
    await expect(dialog, 'the difference, not the full Hub price').toContainText('200,00');
    await expect(dialog.getByText(COPY.credited, { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: COPY.payAndSwitch })).toBeVisible();
    expect((await readOrganization(page, orgId)).plan, 'the preview writes nothing').toBe('team');

    // ── Step 2: the mock Checkout carries the difference ────────────────────
    await dialog.getByRole('button', { name: COPY.payAndSwitch }).click();
    await expect(page).toHaveURL(/\/checkout\?kind=plan_change&.*plan_id=hub/, {
      timeout: 20_000,
    });
    const url = new URL(page.url());
    expect(url.searchParams.get('from'), 'the form names the plan moved from').toBe('team');
    expect(url.searchParams.get('amount'), 'the form carries the difference').toBe('20000');
    expect(url.searchParams.get('org_id'), 'the form names the billed organization').toBe(orgId);

    const summary = page.locator('[data-slot="card"]').filter({ hasText: COPY.summary });
    await expect(summary).toBeVisible();
    await expect(summary, 'the summary names the target organization').toContainText(
      tenant.org!.name,
    );
    await expect(summary, 'the summary names both plans').toContainText(/StudiQ Team → StudiQ Hub/);
    await expect(summary, 'the summary shows the difference').toContainText('200,00');
    await expect(summary.getByText(COPY.total, { exact: true })).toBeVisible();
    await expect(page.getByText(COPY.secured), 'the simulated-payment warning').toBeVisible();

    await page.locator('#cardNumber').fill(CARD.number);
    await page.locator('#expiry').fill(CARD.expiry);
    await page.locator('#cvc').fill(CARD.cvc);
    await page.locator('#cardName').fill(CARD.name);
    const pay = page.getByRole('button', { name: /Zapłać 200,00/ });
    await expect(pay).toBeEnabled();

    const webhookResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/v1/stripe/webhook',
    );
    await pay.click();
    const webhook = await webhookResponse;
    expect(webhook.status(), 'POST /api/v1/stripe/webhook (organization plan change)').toBe(200);

    // ── Step 3: the organization moves after the payment ────────────────────
    await expect(page.getByText(COPY.success), 'the payment confirmation').toBeVisible();
    await expect(page, 'the success page follows the confirmation').toHaveURL(
      /\/billing\/success(\?|$)/,
      { timeout: 10_000 },
    );
    await expect(page.getByText(COPY.successPageTitle, { exact: true })).toBeVisible();
    await expect(page, 'the success page hands over to the manager panel').toHaveURL(/\/manage$/, {
      timeout: 15_000,
    });

    await expect.poll(async () => (await readOrganization(page, orgId)).plan).toBe('hub');
    expect((await readPlan(page)).key, 'the active organization plan is Hub').toBe('hub');

    const paymentsAfter = await readPayments(page);
    expect(paymentsAfter, 'the accepted change appends exactly one payment row').toHaveLength(
      paymentsBefore.length + 1,
    );
    const hubPayments = paymentsAfter.filter((payment) => payment.planKey === 'hub');
    expect(hubPayments, 'the difference is recorded once for Hub').toHaveLength(
      paymentsBefore.filter((payment) => payment.planKey === 'hub').length + 1,
    );
    expect(hubPayments[0], 'the row carries the difference, not the monthly price').toMatchObject({
      planName: COPY.hub,
      amount: 20000,
      currency: 'PLN',
    });

    // ── The personal layer did not move ─────────────────────────────────────
    const personal = await page.request.get('/api/v1/me/personal-plan');
    expect(personal.status(), 'the manager still holds no personal plan (ADR-0007)').toBe(404);
  });
});
