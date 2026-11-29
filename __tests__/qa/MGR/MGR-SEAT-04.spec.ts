import { expect, test, type Locator, type Page } from '@playwright/test';
import { asJson } from '#test/helpers/json';
import { loadTenant, loginAs, type QaRole, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * MGR-SEAT-04 — right-sizing a paid seat count.
 *
 * A pool is paid per seat, so an organization that assigned fewer seats than it
 * pays for is paying for empty places. The paid count is changed from the
 * purchased tier card: its quantity field stays editable and **Kup miejsca**
 * becomes **Zmień liczbę miejsc** (`org.billing.manage`). The page shows a nudge
 * above the pools card when the assignments are below the paid count, and the
 * confirmation dialog presents a decrease as a credit on the next invoice.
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
 * Acceptance points:
 * 1. `GET /organization/seats/pools` answers `quantity: 3`, `assigned: 1`,
 *    `rightSizeTarget: 1`, `overAssigned: false` — the target is server-side.
 * 2. The page shows the nudge „Płacisz za 3 miejsca, a przydzielono 1. Dostosuj
 *    do 1.” above the pools card; the pools table gains no control.
 * 3. The dialog prices the decrease from the provider preview and names the
 *    amount a credit, never a negative charge.
 * 4. Confirming writes `total = 1` and the nudge disappears.
 * 5. The seated member keeps `ai.chat` and the `ai_pro` quota (300 000/day).
 *
 * Mutation (proves this spec can fail): `SeatService.poolView`,
 * `rightSizeTarget: data.assigned > 0 && data.assigned < data.total ?
 * data.assigned : null` → `rightSizeTarget: null`, rebuilt and served. Point 2
 * fails on the missing nudge. Result: PENDING — this branch is reviewed before
 * its first build, so the coordinator runs the mutation with the QA shard.
 */

const CASE = 'MGR-SEAT-04';

const POOLS_URL = '/api/v1/organization/seats/pools';
const ASSIGNMENTS_URL = '/api/v1/organization/seats/assignments';

const SEAT_PLAN_KEY = 'ai_pro';
const SEAT_PLAN_NAME = 'StudiQ AI Pro';
const PAID_SEATS = 3;
const ASSIGNED_SEATS = 1;

/** 2 seats × 39,99 PLN, the credit the mock preview returns for the decrease. */
const CREDIT = '79,98';

const COPY = {
  heading: 'Licencje miejsc',
  poolsTitle: 'Pule miejsc',
  assignmentsTitle: 'Przydziały',
  nudge: 'Płacisz za 3 miejsca, a przydzielono 1. Dostosuj do 1.',
  nudgeAction: 'Dostosuj do 1',
  dialogTitle: 'Zmień liczbę płatnych miejsc',
  paidNow: 'Płatne miejsca teraz',
  newPaid: 'Nowa liczba płatnych miejsc',
  creditLabel: 'Uznanie na następnej fakturze',
  confirm: 'Potwierdź zmianę',
  success: 'Liczba płatnych miejsc została zmieniona.',
  changeSeats: 'Zmień liczbę miejsc',
  usageMonthColumn: 'Tokeny w tym miesiącu',
  usageQuotaColumn: 'Limit planu',
} as const;

interface Pool {
  id: string;
  planKey: string;
  total: number;
  assigned: number;
  quantity: number;
  rightSizeTarget: number | null;
  overAssigned: boolean;
}

interface Assignment {
  id: string;
  userId: string;
  poolId: string;
}

interface PlanInfo {
  key: string;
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

/** One `ai_pro` pool at the case's paid count, unassigned. */
async function ensurePool(page: Page): Promise<Pool> {
  const existing = (await call<Pool[]>(page, POOLS_URL)).find(
    (pool) => pool.planKey === SEAT_PLAN_KEY,
  );
  if (existing) {
    await call<{ status: string }>(page, `${POOLS_URL}/${existing.id}`, {
      method: 'PATCH',
      data: { total: PAID_SEATS },
    });
  } else {
    await call<Pool>(page, POOLS_URL, {
      method: 'POST',
      data: { planKey: SEAT_PLAN_KEY, quantity: PAID_SEATS },
    });
  }
  const pool = (await call<Pool[]>(page, POOLS_URL)).find(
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
  const pool = (await call<Pool[]>(page, POOLS_URL)).find(
    (candidate) => candidate.planKey === SEAT_PLAN_KEY,
  );
  if (!pool) throw new Error(`no ${SEAT_PLAN_KEY} pool`);
  return pool;
}

test.describe('@case:MGR-SEAT-04 @area:MGR @prio:P2 right-sizing a paid seat count', () => {
  test('the page proposes the assigned count, prices the decrease as a credit and writes the new paid count', async ({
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
    const pool = await ensurePool(page);

    // A licence pool can only rise through checkout, so the case seats one
    // member and never buys: the pool is the paid count the case right-sizes.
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
      assignmentsCard.getByRole('columnheader', { name: COPY.usageMonthColumn, exact: true }),
    ).toBeVisible();
    await expect(
      assignmentsCard.getByRole('columnheader', { name: COPY.usageQuotaColumn, exact: true }),
    ).toBeVisible();
    await expect(assignmentsCard).toContainText(SEAT_PLAN_NAME);

    // ── Step 3: the dialog names a credit, not a negative charge ─────────────
    await page.getByRole('button', { name: COPY.nudgeAction }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(COPY.dialogTitle)).toBeVisible();
    await expect(dialog.getByText(COPY.paidNow)).toBeVisible();
    await expect(dialog.getByText(String(PAID_SEATS), { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText(COPY.newPaid)).toBeVisible();
    await expect(dialog.getByText(String(ASSIGNED_SEATS), { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText(COPY.creditLabel)).toBeVisible();
    await expect(dialog).toContainText(CREDIT);
    await expect(dialog).not.toContainText(`-${CREDIT}`);

    // ── Step 4: confirming writes the paid count ─────────────────────────────
    await dialog.getByRole('button', { name: COPY.confirm }).click();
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

    // ── Step 5: the seated member keeps the licence ──────────────────────────
    await signOut(page);
    await signIn(page, tenant, 'student', /\/app$/);
    const memberPlan = await call<PlanInfo>(page, '/api/v1/me/plan');
    expect(memberPlan.key, 'the seat is still the effective plan').toBe(SEAT_PLAN_KEY);
    expect(memberPlan.limits.max_ai_tokens_per_day, 'the tier quota survives the decrease').toBe(
      300_000,
    );

    expect(pageErrors, 'uncaught page errors while right-sizing').toEqual([]);
  });
});
