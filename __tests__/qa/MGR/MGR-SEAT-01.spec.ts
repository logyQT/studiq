import { expect, type Locator, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, test, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * MGR-SEAT-01 — Zakup miejsc (symulacja) (`/manage/seats`).
 *
 * The case's own `content` tenant, seeded with a fresh run suffix before every
 * independent run:
 *
 *   bun scripts/qa-tenant.ts MGR-SEAT-01 --fresh
 *
 * gives `qa-mgr-seat-01-<suffix>` (`tenantKey('qa/cases/MGR-SEAT-01.md',
 * 'MGR-SEAT-01#<suffix>', 'qa-shared')` + `tenantId`) with a manager as org
 * admin. Seat pools are read and written only for that organization (every
 * endpoint scopes itself from `active_org_id`, which the fixture seeds), so the
 * test never touches another tenant's seats, a global plan, a feature flag or a
 * singleton row.
 *
 * Seats are organization-funded AI licences since #1511: a pool is a licence on
 * one AI tier (`ai_lite`/`ai_pro`/`ai_max`), each plan `scope='personal'`, sold
 * on the `seat_pool` channel and carrying only `seatEligible` keys. `/manage/seats`
 * shows the three tiers and a per-card quantity with **Kup miejsca**
 * (`org.billing.manage`). PR3 connects that control to the pool checkout: the
 * mock driver returns `/checkout?kind=pool&…`, the form posts the pool
 * completion, and the page reconciles back to `/manage/seats`.
 *
 * The case buys **Lite × 3 through the mock checkout form**. A fresh org has no
 * pools — `plan_seat_allocations` and its trigger seeding were dropped in
 * `20260915000003_drop_plan_seat_allocations.sql` — so the pool the case reads
 * back is exactly the one this test bought. A tier with an active purchase swaps
 * its buy control for the paid-count change (#1511 PR4), which the case also
 * asserts.
 *
 * Asserted behaviour (the case's expected result):
 * - The page renders the three licence tiers with their prices, the „Pule
 *   miejsc” and „Przydziały” tables, „Przydziel miejsce” and „Kup miejsca”.
 * - Buying three Lite seats opens the mock checkout with the tier price, the
 *   seat count and the total (3 × 19,99 = 59,97), and completing it returns to
 *   `/manage/seats` with the pool row reading 3 purchased / 0 assigned / 3
 *   available under the friendly licence name.
 * - The bought tier keeps its quantity editable and offers „Zmień liczbę
 *   miejsc” (the paid-count change) instead of „Kup miejsca”.
 * - The API still enforces the same floor: quantity 0 or -1 is a 422, not a
 *   pool.
 */

const CASE = 'MGR-SEAT-01';

const SEATS_PATH = '/manage/seats';
const POOLS_API = '/api/v1/organization/seats/pools';

/**
 * The licence tier the test buys. The page resolves the tier's friendly name
 * from `GET /api/v1/organization/seats/licence-plans`, so a pool row shows
 * `StudiQ AI Lite`, not the key.
 */
const PLAN_KEY = 'ai_lite';
const PLAN_NAME = 'StudiQ AI Lite';
const QUANTITY = 3;

/** 3 × 19,99 PLN, formatted the way the page renders it. */
const TOTAL = '59,97';

const COPY = {
  heading: 'Licencje miejsc',
  tiersLabel: 'Licencje AI na miejsca',
  poolsTitle: 'Pule miejsc',
  assignmentsTitle: 'Przydziały',
  assignSeat: 'Przydziel miejsce',
  buySeats: 'Kup miejsca',
  quantity: 'Liczba miejsc',
  changeSeats: 'Zmień liczbę miejsc',
  changeSeatsCurrent: 'To jest obecna liczba miejsc.',
  checkoutTitle: 'Dokończ płatność',
  summaryTitle: 'Podsumowanie zamówienia',
  cardNumber: 'Numer karty',
  expiry: 'MM/RR',
  cvc: 'CVC',
  cardName: 'Imię i nazwisko na karcie',
  success: /Płatność udana/,
  purchaseSuccess: 'Miejsca kupione.',
} as const;

/** The simulated card the case uses (a Stripe test number, never charged). */
const CARD = {
  number: '4242424242424242',
  expiry: '1230',
  cvc: '123',
  name: 'Test Manager',
} as const;

interface Pool {
  id: string;
  planKey: string;
  total: number;
  assigned: number;
}

async function listPools(page: Page): Promise<Pool[]> {
  const res = await page.request.get(POOLS_API);
  expect(res.status(), `GET ${POOLS_API}`).toBe(200);
  const body = await json<{ success: boolean; data: { pools: Pool[] } }>(res);
  expect(body.success).toBe(true);
  return body.data.pools;
}

/** The „Pule miejsc” card, so pool rows never mix with the assignments table. */
function poolsCard(page: Page): Locator {
  return page.locator('[data-slot="card"]').filter({ hasText: COPY.poolsTitle });
}

function poolRows(page: Page): Locator {
  return poolsCard(page).locator('table tbody tr');
}

/** Asserts the visible plan/total/assigned/available cells of one pool row. */
async function expectPoolRow(
  row: Locator,
  expected: { total: number; assigned: number; available: number },
): Promise<void> {
  await expect(row.locator('td').nth(1)).toHaveText(String(expected.total));
  await expect(row.locator('td').nth(2)).toHaveText(String(expected.assigned));
  await expect(row.locator('td').nth(3)).toHaveText(String(expected.available));
}

test('the manager buys three Lite seats through the mock checkout form', async ({ page }) => {
  const tenant: QaTenant = loadTenant(CASE);
  expect(tenant.profile, `${CASE} runs on the content tenant profile`).toBe('content');
  const org = tenant.org;
  const manager = tenant.users.manager;
  if (!org || !manager) {
    throw new Error(
      `MGR-SEAT-01 fixture incomplete: run \`bun scripts/qa-tenant.ts ${CASE} --fresh\``,
    );
  }

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  // --- Prerequisite: the tenant's manager, signed in, on the seats page -----
  await loginAs(page, tenant, 'manager', { locale: 'pl', waitFor: /\/manage/ });
  await page.goto(SEATS_PATH);
  await expect(page).toHaveURL(new RegExp(`${SEATS_PATH}$`), { timeout: 20_000 });
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
  await expect(page.getByRole('heading', { name: COPY.heading, exact: true })).toBeVisible();
  // The tiers block has no heading of its own: its accessible name is the section label.
  await expect(page.getByRole('region', { name: COPY.tiersLabel, exact: true })).toBeVisible();
  await expect(page.getByText(COPY.poolsTitle, { exact: true })).toBeVisible();
  await expect(page.getByText(COPY.assignmentsTitle, { exact: true })).toBeVisible();

  const liteCard = page.locator('section#licence-tiers li').filter({ hasText: PLAN_NAME });
  for (const [name, price] of [
    ['StudiQ AI Lite', /19,99/],
    ['StudiQ AI Pro', /39,99/],
    ['StudiQ AI Max', /79,99/],
  ] as const) {
    const card = page.locator('section#licence-tiers li').filter({ hasText: name });
    await expect(card, `the ${name} tier card`).toHaveCount(1);
    await expect(card).toContainText(price);
  }
  await expect(liteCard.getByRole('button', { name: COPY.buySeats })).toBeEnabled();
  await expect(page.getByRole('button', { name: COPY.assignSeat })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The read path the page renders answers, and a fresh org has no pool yet.
  expect(await listPools(page)).toEqual([]);
  await expect(poolRows(page)).toHaveCount(0);

  // --- Step 1: buy three Lite seats through the mock checkout form ----------
  await liteCard.getByLabel(COPY.quantity).fill(String(QUANTITY));
  await expect(liteCard).toContainText(TOTAL);
  await liteCard.getByRole('button', { name: COPY.buySeats }).click();

  await expect(page).toHaveURL(/\/checkout\?.*kind=pool/, { timeout: 20_000 });
  // The mock checkout title is a `CardTitle` (`data-slot="card-title"`), not a
  // heading; the exact text still proves the pool checkout form rendered.
  await expect(
    page.locator('[data-slot="card-title"]').filter({ hasText: COPY.checkoutTitle }),
  ).toHaveText(COPY.checkoutTitle);
  // The tier and the total render in the order summary; the payment card's
  // description carries the tier name too, so scope the text to that card.
  const summaryCard = page.locator('[data-slot="card"]').filter({ hasText: COPY.summaryTitle });
  await expect(summaryCard).toContainText(PLAN_NAME);
  await expect(summaryCard).toContainText(TOTAL);

  await page.getByLabel(COPY.cardNumber).fill(CARD.number);
  await page.getByLabel(COPY.expiry).fill(CARD.expiry);
  await page.getByLabel(COPY.cvc).fill(CARD.cvc);
  await page.getByLabel(COPY.cardName).fill(CARD.name);
  await page.getByRole('button', { name: /Zapłać/ }).click();

  await expect(page.getByText(COPY.success)).toBeVisible({ timeout: 10_000 });
  // The mock form returns with `purchased=pool`, and the page reconciles it at
  // once and replaces the URL, so the durable proof is the reconcile toast.
  await expect(page.getByText(COPY.purchaseSuccess)).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`${SEATS_PATH}$`), { timeout: 20_000 });

  // Expected result: the pool row is 3 purchased / 0 assigned / 3 available.
  await expect(page.getByRole('heading', { name: COPY.heading, exact: true })).toBeVisible();
  await expect(poolRows(page)).toHaveCount(1);
  await expect(poolRows(page).first().locator('td').nth(0)).toHaveText(PLAN_NAME);
  await expectPoolRow(poolRows(page).first(), {
    total: QUANTITY,
    assigned: 0,
    available: QUANTITY,
  });

  const pools = await listPools(page);
  expect(pools).toHaveLength(1);
  expect(pools[0]).toMatchObject({ planKey: PLAN_KEY, total: QUANTITY, assigned: 0 });

  // A bought tier keeps its quantity editable and swaps the buy action for the
  // paid-count change (#1511 PR4, operator decision 1). At the current count the
  // control is visible but `aria-disabled` — Playwright reports it as disabled —
  // and it names the current count; a different count makes it actionable.
  const changeButton = liteCard.getByRole('button', { name: COPY.changeSeats });
  await expect(changeButton).toBeVisible();
  await expect(changeButton).toHaveAttribute('aria-disabled', 'true');
  await changeButton.hover();
  await expect(page.getByRole('tooltip')).toHaveText(COPY.changeSeatsCurrent);
  await expect(liteCard.getByLabel(COPY.quantity)).toHaveValue(String(QUANTITY));
  await liteCard.getByLabel(COPY.quantity).fill(String(QUANTITY + 1));
  await expect(changeButton).toBeEnabled();
  await expect(changeButton).not.toHaveAttribute('aria-disabled', 'true');
  await liteCard.getByLabel(COPY.quantity).fill(String(QUANTITY));

  // --- Step 2: quantities 0 and negative are refused ------------------------
  for (const invalidQuantity of [0, -2]) {
    const res = await page.request.post(POOLS_API, {
      data: { planKey: PLAN_KEY, quantity: invalidQuantity },
    });
    expect(res.status(), `POST ${POOLS_API} with quantity ${invalidQuantity}`).toBe(422);
    const body = await json<{ success: boolean; error: string }>(res);
    expect(body).toMatchObject({ success: false, error: 'UNPROCESSABLE_ENTITY' });
  }

  const untouched = await listPools(page);
  expect(untouched).toHaveLength(1);
  expect(untouched[0]).toMatchObject({ planKey: PLAN_KEY, total: QUANTITY, assigned: 0 });

  expect(pageErrors, 'uncaught page errors').toEqual([]);
});
