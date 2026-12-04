import { expect, test, type Locator, type Page } from '@playwright/test';
import { asJson } from '#test/helpers/json';
import { loadTenant, loginAs, type QaRole, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * MGR-SEAT-04 — changing a paid seat count in both directions.
 *
 * A pool is paid per seat. The product follows the M365 model (#1511 PR4):
 * adding seats is paid **today** through hosted Checkout and the count moves
 * only after the payment; removing seats keeps the higher count until the
 * renewal — no refund and no credit. The page shows a nudge above the pools
 * card when the assignments are below the paid count, and the confirmation
 * dialog states the rule in the direction that applies.
 *
 * Tenant: `__tests__/qa/profiles/MGR-SEAT-04.json` declares the `content`
 * profile on the `hub` plan with a manager (`admin` org role, so it holds
 * `org.billing.manage`) and one `member` student, plus `personalPlan: "plus"`.
 *
 *   bun scripts/qa-tenant.ts MGR-SEAT-04 --fresh
 *
 * The spec provisions one `ai_pro` pool × 3 and assigns the student through the
 * API, so the pool has 3 paid / 1 assigned and the server proposes 1.
 *
 * The suite runs the mock driver: the mocked provider keeps no renewal boundary,
 * so a decrease applies immediately here and the dialog says so („Zmniejszenie
 * obowiązuje od razu. Nie pobieramy dziś opłaty.”). Stripe schedules the same
 * decrease at the period end and the dialog then names that date („Zachowujesz
 * te miejsca do {data}.”) — that copy is pinned by
 * `__tests__/unit/app/plan-change-dialog.test.ts`, because this run has no
 * renewal date to assert. An increase completes through the mock Checkout form.
 *
 * The pending state (`pendingQuantity`) is Stripe-only for the same reason: the
 * mock applies the decrease at once, so no pool here carries a scheduled
 * reduction and this spec never asserts its notice or its table hint. That
 * branch names the licence and both counts („StudiQ AI Pro: liczba płatnych
 * miejsc spadnie z 3 do 1 od …”) and is pinned by
 * `__tests__/unit/app/seat-pools-pending-reduction.test.ts`.
 *
 * Acceptance points:
 * 1. `GET /organization/seats/pools` answers `quantity: 3`, `assigned: 1`,
 *    `rightSizeTarget: 1`, `overAssigned: false` — the target is server-side.
 * 2. The page shows the nudge „Płacisz za 3 miejsca, a przydzielono 1. Dostosuj
 *    do 1.” above the pools card; the pools table gains no control.
 * 3. The decrease dialog says „Brak opłaty dziś”, states that the reduction
 *    applies now, and never shows a credit. (Stripe instead names the date the
 *    higher count stays until — unit test above.)
 * 4. Confirming writes `total = 1` and the nudge disappears.
 * 5. An increase to 2 opens the hosted Checkout form and only then shows
 *    `total = 2`. The mock charges one full monthly price per added seat (the
 *    simulation has no proration); the amount is the one the preview returned.
 * 6. The seated member keeps `ai.chat` and the `ai_pro` quota (300 000/day).
 *
 * Mutation (proves this spec can fail): `SeatService.poolView`,
 * `rightSizeTarget: data.assigned > 0 && data.assigned < data.total ?
 * data.assigned : null` → `rightSizeTarget: null`, rebuilt and served. Point 2
 * fails on the missing nudge.
 */

const CASE = 'MGR-SEAT-04';

const POOLS_URL = '/api/v1/organization/seats/pools';
const ASSIGNMENTS_URL = '/api/v1/organization/seats/assignments';
const MOCK_WEBHOOK_URL = '/api/v1/stripe/webhook';

const SEAT_PLAN_KEY = 'ai_pro';
const SEAT_PLAN_NAME = 'StudiQ AI Pro';
const PAID_SEATS = 3;
const ASSIGNED_SEATS = 1;

/** 1 seat × 39,99 PLN: the mock preview's full-month amount for one added seat. */
const AMOUNT_DUE = '39,99';

const COPY = {
  heading: 'Licencje miejsc',
  poolsTitle: 'Pule miejsc',
  assignmentsTitle: 'Przydziały',
  nudge: 'Płacisz za 3 miejsca, a przydzielono 1. Dostosuj do 1.',
  nudgeAction: 'Dostosuj do 1',
  dialogTitle: 'Zmień liczbę płatnych miejsc',
  paidNow: 'Płatne miejsca teraz',
  newPaid: 'Nowa liczba płatnych miejsc',
  amountLabel: 'Do zapłaty dziś',
  noCharge: 'Brak opłaty dziś',
  appliesNow: 'Zmniejszenie obowiązuje od razu. Nie pobieramy dziś opłaty.',
  confirmDecrease: 'Zaplanuj zmniejszenie',
  confirmIncrease: 'Zapłać i dodaj miejsca',
  success: 'Liczba płatnych miejsc została zmieniona.',
  changeSeats: 'Zmień liczbę miejsc',
  usagePeriodColumn: 'Tokeny w tym okresie rozliczeniowym',
  usageQuotaColumn: 'Limit planu',
  checkoutTitle: 'Dokończ płatność',
  pay: /Zapłać/,
} as const;

interface Pool {
  id: string;
  planKey: string;
  total: number;
  assigned: number;
  quantity: number;
  rightSizeTarget: number | null;
  overAssigned: boolean;
  pendingQuantity: number | null;
}

interface Assignment {
  id: string;
  userId: string;
  poolId: string;
}

interface PlanInfo {
  key: string;
  priceMonthly: number;
  limits: Record<string, number>;
}

interface ApiBody<T> {
  success: boolean;
  data: T;
  error?: string;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** One request with the page's session cookies; the envelope must be a success. */
async function call<T>(
  page: Page,
  url: string,
  init: { method?: Method; data?: unknown } = {},
): Promise<T> {
  const method = init.method ?? 'GET';
  const response =
    method === 'GET'
      ? await page.request.get(url)
      : method === 'POST'
        ? await page.request.post(url, { data: init.data })
        : method === 'PATCH'
          ? await page.request.patch(url, { data: init.data })
          : await page.request.delete(url);

  const text = await response.text();
  const body = asJson<ApiBody<T>>(JSON.parse(text || '{"success":true,"data":null}'));
  expect(
    response.ok() && body.success,
    `${method} ${url} → ${response.status()} ${text.slice(0, 500)}`,
  ).toBe(true);
  return body.data;
}

function userId(tenant: QaTenant, role: QaRole): string {
  const user = tenant.users[role];
  if (!user) throw new Error(`tenant ${tenant.case} has no seeded ${role} user`);
  return user.id;
}

/** Login that waits until the dashboard has resolved `/me/entitlements`. */
async function signIn(page: Page, tenant: QaTenant, role: QaRole, landing: RegExp): Promise<void> {
  const entitlementsResolved = page.waitForResponse(
    (res) => res.url().includes('/api/v1/me/entitlements'),
    { timeout: 20_000 },
  );
  await loginAs(page, tenant, role, { locale: 'pl', waitFor: landing });
  await entitlementsResolved;
  await page.waitForLoadState('networkidle');
}

async function signOut(page: Page): Promise<void> {
  const response = await page.request.post('/api/v1/auth/logout');
  expect(response.status(), 'POST /api/v1/auth/logout').toBe(200);
}

/** This tenant's rows only: clear the assignments a previous run left behind. */
async function resetSeats(page: Page): Promise<void> {
  for (const assignment of await call<Assignment[]>(page, ASSIGNMENTS_URL)) {
    await call<undefined>(page, `${ASSIGNMENTS_URL}/${assignment.id}`, { method: 'DELETE' });
  }
}

/**
 * One `ai_pro` pool at the case's paid count, unassigned. A fresh tenant has no
 * pool, so the reset creates it. A previous run leaves 1 or 2 paid seats; the
 * count is raised through the same completion the mock form posts, because a
 * higher count is a paid change (a lower one is immediate).
 */
async function ensurePool(page: Page, tenant: QaTenant): Promise<Pool> {
  const orgId = tenant.org?.id;
  if (!orgId) throw new Error(`tenant ${tenant.case} has no organization`);

  const existing = (await call<{ pools: Pool[] }>(page, POOLS_URL)).pools.find(
    (pool) => pool.planKey === SEAT_PLAN_KEY,
  );

  if (!existing) {
    await call<Pool>(page, POOLS_URL, {
      method: 'POST',
      data: { planKey: SEAT_PLAN_KEY, quantity: PAID_SEATS },
    });
  } else if (existing.total > PAID_SEATS) {
    await call<{ status: string }>(page, `${POOLS_URL}/${existing.id}`, {
      method: 'PATCH',
      data: { total: PAID_SEATS },
    });
  } else if (existing.total < PAID_SEATS) {
    await call<undefined>(page, MOCK_WEBHOOK_URL, {
      method: 'POST',
      data: {
        type: 'checkout.session.completed',
        session_id: `qa-reset-${crypto.randomUUID()}`,
        plan_id: SEAT_PLAN_KEY,
        org_id: orgId,
        kind: 'pool_quantity',
        pool_id: existing.id,
        target_quantity: PAID_SEATS,
      },
    });
  }

  const pool = (await call<{ pools: Pool[] }>(page, POOLS_URL)).pools.find(
    (candidate) => candidate.planKey === SEAT_PLAN_KEY,
  );
  if (!pool) throw new Error(`the ${SEAT_PLAN_KEY} pool is missing after the reset`);
  return pool;
}

/** The „Pule miejsc” card, so the pool row never mixes with the assignments. */
function poolsCard(page: Page): Locator {
  return page.locator('[data-slot="card"]').filter({ hasText: COPY.poolsTitle });
}

async function readPool(page: Page): Promise<Pool> {
  const pool = (await call<{ pools: Pool[] }>(page, POOLS_URL)).pools.find(
    (candidate) => candidate.planKey === SEAT_PLAN_KEY,
  );
  if (!pool) throw new Error(`no ${SEAT_PLAN_KEY} pool`);
  return pool;
}

test.describe('@case:MGR-SEAT-04 @area:MGR @prio:P2 changing a paid seat count', () => {
  test('the page proposes the assigned count, reduces it for free and pays to add a seat', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} needs the content tenant profile`).toBe('content');
    expect(tenant.plan, `${CASE} needs its tenant org on the hub plan`).toBe('hub');
    expect(tenant.personalPlan, `${CASE} needs the personal Plus plan`).toBe('plus');
    expect(tenant.org, `${CASE} needs the seeded organization`).toBeTruthy();
    for (const role of ['manager', 'student'] as const) {
      expect(tenant.users[role], `${CASE} needs the seeded ${role}`).toBeTruthy();
    }

    await signIn(page, tenant, 'manager', /\/manage$/);
    await resetSeats(page);
    const pool = await ensurePool(page, tenant);

    // A licence pool can only rise through checkout, so the case seats one
    // member and starts from the paid count the reset produced.
    const created = await page.request.post(ASSIGNMENTS_URL, {
      data: { userId: userId(tenant, 'student'), poolId: pool.id },
    });
    expect(created.status(), `POST assignment ${await created.text()}`).toBe(201);

    // ── Step 1: the server proposes the target ───────────────────────────────
    await expect.poll(async () => (await readPool(page)).rightSizeTarget).toBe(ASSIGNED_SEATS);
    expect(await readPool(page)).toMatchObject({
      planKey: SEAT_PLAN_KEY,
      total: PAID_SEATS,
      assigned: ASSIGNED_SEATS,
      quantity: PAID_SEATS,
      overAssigned: false,
    });

    // ── Step 2: the page-level nudge, above the pools card ───────────────────
    await page.locator('a[href="/manage/seats"]').first().click();
    await expect(page).toHaveURL(/\/manage\/seats$/);
    await expect(page.getByRole('heading', { name: COPY.heading, exact: true })).toBeVisible();
    await expect(page.getByText(COPY.nudge)).toBeVisible();
    // The pools table is the read: the right-size action is not inside it.
    await expect(poolsCard(page).getByRole('button', { name: COPY.nudgeAction })).toHaveCount(0);
    // The assignment row shows the member's usage beside the tier quota.
    const assignmentsCard = page.locator('[data-slot="card"]').filter({
      hasText: COPY.assignmentsTitle,
    });
    await expect(
      assignmentsCard.getByRole('columnheader', { name: COPY.usagePeriodColumn, exact: true }),
    ).toBeVisible();
    await expect(
      assignmentsCard.getByRole('columnheader', { name: COPY.usageQuotaColumn, exact: true }),
    ).toBeVisible();
    await expect(assignmentsCard).toContainText(SEAT_PLAN_NAME);

    // ── Step 3: the decrease costs nothing and applies now in the mock ───────
    await page.getByRole('button', { name: COPY.nudgeAction }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(COPY.dialogTitle)).toBeVisible();
    await expect(dialog.getByText(COPY.paidNow)).toBeVisible();
    await expect(dialog.getByText(String(PAID_SEATS), { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText(COPY.newPaid)).toBeVisible();
    await expect(dialog.getByText(String(ASSIGNED_SEATS), { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText(COPY.amountLabel)).toBeVisible();
    // No refund and no credit: the decrease is free today.
    await expect(dialog.getByText(COPY.noCharge)).toBeVisible();
    // The simulated provider has no renewal boundary, so the copy says the
    // reduction applies now. The "stays until {date}" sentence is the Stripe
    // arm and is pinned by __tests__/unit/app/plan-change-dialog.test.ts.
    await expect(dialog.getByText(COPY.appliesNow)).toBeVisible();

    // ── Step 4: confirming writes the paid count (mock applies it now) ───────
    await dialog.getByRole('button', { name: COPY.confirmDecrease }).click();
    await expect(page.getByText(COPY.success)).toBeVisible();
    await expect(dialog).toHaveCount(0);

    await expect.poll(async () => (await readPool(page)).total).toBe(ASSIGNED_SEATS);
    expect(await readPool(page)).toMatchObject({
      total: ASSIGNED_SEATS,
      assigned: ASSIGNED_SEATS,
      rightSizeTarget: null,
    });
    await expect(page.getByText(COPY.nudge)).toHaveCount(0);
    await expect(poolsCard(page)).toContainText(SEAT_PLAN_NAME);

    // The purchased tier card keeps the paid-count change, now a no-op value.
    const tierCard = page.locator('section#licence-tiers li').filter({ hasText: SEAT_PLAN_NAME });
    await expect(tierCard.getByRole('button', { name: COPY.changeSeats })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    // ── Step 5: adding a seat is paid before the count moves ─────────────────
    await page.locator(`#seat-quantity-${SEAT_PLAN_KEY}`).fill('2');
    await tierCard.getByRole('button', { name: COPY.changeSeats }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(COPY.amountLabel)).toBeVisible();
    await expect(dialog).toContainText(AMOUNT_DUE);

    // The mock has no proration: it charges one full monthly price per added
    // seat. Pinning the preview's amount makes this fail for the pricing, not
    // for an arbitrary text match.
    const licencePlans = await call<PlanInfo[]>(page, '/api/v1/organization/seats/licence-plans');
    const seatPlan = licencePlans.find((plan) => plan.key === SEAT_PLAN_KEY);
    if (!seatPlan) throw new Error(`no ${SEAT_PLAN_KEY} licence plan`);
    const increasePreview = await call<{ amountDue: number; currency: string }>(
      page,
      `${POOLS_URL}/${pool.id}/quantity/preview`,
      { method: 'POST', data: { total: 2, locale: 'pl' } },
    );
    expect(increasePreview.amountDue).toBe(seatPlan.priceMonthly * (2 - ASSIGNED_SEATS));
    expect(increasePreview.currency).toBe('PLN');
    // The higher count is not shown yet: the payment comes first.
    expect((await readPool(page)).total).toBe(ASSIGNED_SEATS);

    await dialog.getByRole('button', { name: COPY.confirmIncrease }).click();
    await expect(page).toHaveURL(/\/checkout\?kind=pool_quantity/);
    await expect(page.getByText(COPY.checkoutTitle)).toBeVisible();
    await page.locator('#cardNumber').fill('4242 4242 4242 4242');
    await page.locator('#expiry').fill('12/30');
    await page.locator('#cvc').fill('123');
    await page.locator('#cardName').fill('QA Manager');
    await page.getByRole('button', { name: COPY.pay }).click();

    await expect(page).toHaveURL(/\/manage\/seats$/, { timeout: 30_000 });
    await expect.poll(async () => (await readPool(page)).total).toBe(2);
    expect(await readPool(page)).toMatchObject({ total: 2, assigned: ASSIGNED_SEATS });

    // ── Step 6: the seated member keeps the licence ──────────────────────────
    await signOut(page);
    await signIn(page, tenant, 'student', /\/app$/);
    const memberPlan = await call<PlanInfo>(page, '/api/v1/me/plan');
    expect(memberPlan.key, 'the seat is still the effective plan').toBe(SEAT_PLAN_KEY);
    expect(memberPlan.limits.max_ai_tokens_per_month, 'the tier quota survives the change').toBe(
      9_000_000,
    );

    expect(pageErrors, 'uncaught page errors while changing the seat count').toEqual([]);
  });
});
