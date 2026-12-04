import { expect, test, type Page } from '@playwright/test';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createQaSupabase } from '#test/helpers/db-admin';
import { asJson } from '#test/helpers/json';
import {
  loadTenant,
  loginAs,
  tenantUser,
  type QaRole,
  type QaTenant,
} from '#test/qa/fixtures/tenant';

/**
 * MGR-AI-01 — a seat licence's AI windows survive a member rotation.
 *
 * Case: a pool of N seats gets `N × tier monthly quota` AI tokens, split into a
 * 5-hour, a weekly and a monthly window, and the allowance belongs to the
 * **licence**, not to the member (#1650, #1721). The walk rotates the one paid
 * Lite seat: A spends the pool's 5-hour share, the manager unassigns A and
 * assigns B, and B — whose own windows are empty — must be refused before a
 * stream. The refusal names the window and writes nothing.
 *
 * Tenant: `__tests__/qa/profiles/MGR-AI-01.json` declares the `content` profile
 * on the `hub` plan with a manager (`admin`, so it holds `org.billing.manage`
 * and `org.seat.manage`) and two students on `member`; `personalPlan: "free"`
 * keeps both students off a personal AI quota, so the only allowance in play is
 * the licence's.
 *
 *   bun run env:run -- bun scripts/qa-tenant.ts MGR-AI-01 --fresh
 *
 * The spec buys one `ai_lite` pool × 1 through the mock driver's direct write
 * (the shipped `addPool` refusal keeps that path off Stripe), assigns A, and
 * spends the pool's 5-hour share through the shipped `reserve_ai_budget` and
 * `settle_ai_budget` on the service client with A as the explicit actor — the
 * calls the chat route makes before and after a stream. No model is called:
 * this case asserts the gate.
 *
 * Walk (2026-12-04, `env:ensure --profile qa --no-seed`, served app on this
 * checkout's own port): the pool starts with a 3 000 000 monthly quota and an
 * empty 5-hour window of 150 000; five holds and settles charge the window to
 * `150 000 / 150 000`; after the rotation B's `/ai/usage` answers
 * `member.month.used = 0`, `pool.session.used = 150 000`,
 * `pool.session.limit = 150 000`; B's `POST /ai/chat` answers **429**
 * `x-error-code: USAGE_LIMIT_EXCEEDED` with
 * `{"success":false,"error":"USAGE_LIMIT_EXCEEDED","detail":{"scope":"pool","window":"session"}}`
 * and meters nothing; the Lite tier card on `/manage/seats` shows the month line
 * `150 000 / 3 000 000` and the binding session line `150 000 / 150 000` in the `pl`
 * number format.
 *
 * Acceptance points:
 * 1. A new Lite pool has one paid seat, 0 assigned, empty windows and a
 *    3 000 000 monthly quota (the `hub` org plan carries no AI quota).
 * 2. The assignment occupies the only seat; the holds and settles charge the
 *    pool's 5-hour window that the member also holds.
 * 3. After the rotation, B's own windows are empty and B's own month limit is
 *    the tier quota, yet the licence's window is spent — so the bound is the
 *    pool aggregate.
 * 4. B's chat is refused 429 `USAGE_LIMIT_EXCEEDED` before the stream, the
 *    detail names the pool's 5-hour window, and nothing is written.
 * 5. `/manage/seats` shows the licence's month line and the binding session
 *    line, not only the per-member column.
 *
 * Mutation (proves this spec can fail): make the pool windows unlimited in
 * `read_ai_usage_windows` (return `limit_value = -1` for the pool), so the gate
 * sees no spent pool window. Result: B's chat answers **200** with an SSE
 * stream instead of the gate, and the status assertion prints
 * `Expected: 429` / `Received: 200`. Restored: green again.
 */

const CASE = 'MGR-AI-01';

const POOLS_URL = '/api/v1/organization/seats/pools';
const ASSIGNMENTS_URL = '/api/v1/organization/seats/assignments';
const USAGE_URL = '/api/v1/ai/usage';
const CHAT_URL = '/api/v1/ai/chat';

const LICENCE_PLAN_KEY = 'ai_lite';
const LICENCE_PLAN_NAME = 'StudiQ AI Lite';
/** `ai_lite` carries one `max_ai_tokens_per_month` row; the pool is one seat. */
const QUOTA = 3_000_000;
/** The 5-hour share of the month: 5 percent, the window this walk spends. */
const SESSION = 150_000;
const COPY = {
  heading: 'Licencje miejsc',
} as const;

interface Envelope<T> {
  success: boolean;
  data: T;
  error?: string;
}

interface Window {
  kind: string;
  used: number;
  limit: number;
  resetsAt: string | null;
}

type Windows = Record<'session' | 'week' | 'month', Window>;

interface Pool {
  id: string;
  planKey: string;
  total: number;
  assigned: number;
  quantity: number;
  windows: Windows;
  binding: string | null;
}

interface PoolList {
  pools: Pool[];
  heldPlanKeys: string[];
}

interface Assignment {
  id: string;
  userId: string;
  poolId: string;
}

interface AiUsage {
  plan: string;
  limitKey: string;
  binding: { scope: string; window: string } | null;
  member: Windows;
  pool: (Windows & { poolId: string }) | null;
}

type Method = 'GET' | 'POST' | 'DELETE';

/** One request in the page's session; a refusal fails the step with its body. */
async function call<T>(page: Page, method: Method, path: string, body?: unknown): Promise<T> {
  const response = await page.request.fetch(path, {
    method,
    ...(body === undefined ? {} : { data: body }),
  });
  const text = await response.text();
  expect(response.ok(), `${method} ${path} → ${response.status()} ${text.slice(0, 400)}`).toBe(
    true,
  );
  const envelope = asJson<Envelope<T>>(JSON.parse(text));
  expect(envelope.success, `${method} ${path} envelope: ${text.slice(0, 400)}`).toBe(true);
  return envelope.data;
}

/** The case's only licence, read from the manager's pool list. */
async function readPool(page: Page): Promise<Pool> {
  const list = await call<PoolList>(page, 'GET', POOLS_URL);
  const pool = list.pools.find((candidate) => candidate.planKey === LICENCE_PLAN_KEY);
  if (!pool) throw new Error(`the ${LICENCE_PLAN_KEY} pool is missing`);
  return pool;
}

/** A role's own session: cookies are cleared first, so the roles never overlap. */
async function enterAs(page: Page, tenant: QaTenant, role: QaRole, landing: RegExp): Promise<void> {
  await page.context().clearCookies();
  await loginAs(page, tenant, role, { locale: 'pl', waitFor: landing });
}

/**
 * `supabase stack`'s demo anon key — a publishable constant, identical on every
 * local stack. Only a fallback: CI and `env:run` export the stack's own key.
 */
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0';

/**
 * The Supabase the app runs against, resolved the way the suite resolves it:
 * `env:run` and CI export the stack's URL, anon key and service key into the
 * runner. Only the service key can write the windows (#1712 F2, #1721).
 */
function sharedStack(): { url: string; anonKey: string; serviceKey: string } {
  const url =
    process.env.QA_SUPABASE_URL ?? process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) {
    throw new Error(
      'MGR-AI-01: no Supabase URL — set QA_SUPABASE_URL, SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL',
    );
  }
  const anonKey =
    process.env.QA_SUPABASE_ANON_KEY ??
    process.env.SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    LOCAL_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) {
    throw new Error(
      'MGR-AI-01: no SUPABASE_SERVICE_ROLE_KEY — the window writer is service-role only',
    );
  }
  return { url: url.replace(/\/+$/, ''), anonKey, serviceKey };
}

interface Reservation {
  reservation_id: string;
  reserved: number;
}

interface Settlement {
  input_total: number;
  output_total: number;
  reserved: number;
  overrun: number;
}

/** One RPC on the service client, the way the chat route calls the budget. */
async function budgetRpc<T>(fn: string, body: Record<string, unknown>): Promise<T[]> {
  const { url, serviceKey } = sharedStack();
  const response = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  expect(response.status, `${fn} → ${response.status} ${text.slice(0, 400)}`).toBe(200);
  return asJson<T[]>(JSON.parse(text));
}

/** A hold before a stream: the actor and the member limit are explicit. */
async function reserveBudget(actorId: string, orgId: string): Promise<Reservation | null> {
  const rows = await budgetRpc<Reservation>('reserve_ai_budget', {
    p_actor: actorId,
    p_org_id: orgId,
    p_livemode: false,
    p_limit: QUOTA,
    p_prompt_tokens: 8_192,
  });
  return rows[0] ?? null;
}

/** A settle after a stream: the true usage charges every window the hold names. */
async function settleBudget(
  actorId: string,
  reservationId: string,
  inputTokens: number,
  outputTokens: number,
): Promise<void> {
  await budgetRpc<Settlement>('settle_ai_budget', {
    p_actor: actorId,
    p_reservation_id: reservationId,
    p_input_tokens: inputTokens,
    p_output_tokens: outputTokens,
  });
}

/**
 * Spend the pool's whole 5-hour share for A: hold, then settle the hold, until
 * the reserve answers zero rows. The loop is bounded so a broken window turns
 * the step red instead of hanging.
 */
async function spendSession(actorId: string, orgId: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const reservation = await reserveBudget(actorId, orgId);
    if (!reservation) return;
    await settleBudget(actorId, reservation.reservation_id, reservation.reserved, 0);
  }
  throw new Error('the pool session never spent out');
}

/** One user message, the shape the chat UI sends, so the body passes validation. */
function chatBody(suffix: string): unknown {
  return {
    messages: [
      {
        id: `mgr-ai-01-${suffix}`,
        role: 'user',
        parts: [{ type: 'text', text: 'Wyjaśnij pojęcie fotosyntezy' }],
      },
    ],
  };
}

test.describe('@case:MGR-AI-01 @area:MGR @prio:P1 licence AI windows', () => {
  test('the rotated member is refused at the spent licence window and nothing is written', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} needs the content tenant profile`).toBe('content');
    expect(tenant.plan, `${CASE} needs its tenant org on the hub plan`).toBe('hub');
    expect(tenant.personalPlan, `${CASE} needs both students on the free personal plan`).toBe(
      'free',
    );
    const orgId = tenant.org?.id;
    if (!orgId) throw new Error(`tenant ${CASE} has no organization`);
    // The manager is the session that buys and assigns; `tenantUser` fails the
    // step by role name if the roster did not seed it.
    tenantUser(tenant, 'manager');
    const first = tenantUser(tenant, 'studentA');
    const second = tenantUser(tenant, 'studentB');

    // ── Step 1: one Lite seat, one paid seat, empty windows ──────────────────
    await enterAs(page, tenant, 'manager', /\/manage$/);
    const pool = await call<Pool>(page, 'POST', POOLS_URL, {
      planKey: LICENCE_PLAN_KEY,
      quantity: 1,
    });
    expect(pool, 'the new pool holds one paid seat and nothing assigned').toMatchObject({
      planKey: LICENCE_PLAN_KEY,
      total: 1,
      assigned: 0,
      quantity: 1,
    });
    const fresh = await readPool(page);
    expect(fresh.windows.month, 'one seat × the Lite monthly quota').toMatchObject({
      used: 0,
      limit: QUOTA,
    });
    expect(fresh.windows.session, 'the 5-hour share of the month').toMatchObject({
      used: 0,
      limit: SESSION,
    });

    // ── Step 2: A takes the only seat ────────────────────────────────────────
    const assignment = await call<Assignment>(page, 'POST', ASSIGNMENTS_URL, {
      userId: first.id,
      poolId: pool.id,
    });
    expect(assignment.userId, 'the seat is assigned to A').toBe(first.id);

    // ── Step 3: A spends the licence's 5-hour share ──────────────────────────
    await spendSession(first.id, orgId);

    // ── Step 4: the pool aggregate is the spent window ───────────────────────
    const spent = await readPool(page);
    expect(spent.windows.session, 'the licence, not the member, carries the window').toMatchObject({
      used: SESSION,
      limit: SESSION,
    });
    expect(spent.binding, 'the spent 5-hour window binds the licence').toBe('session');

    // ── Step 5: rotate the seat from A to B ──────────────────────────────────
    await call<undefined>(page, 'DELETE', `${ASSIGNMENTS_URL}/${assignment.id}`);
    const reassigned = await call<Assignment>(page, 'POST', ASSIGNMENTS_URL, {
      userId: second.id,
      poolId: pool.id,
    });
    expect(reassigned.userId, 'the same seat now belongs to B').toBe(second.id);

    // ── Step 6: B has clean windows and the same licence cap ─────────────────
    await enterAs(page, tenant, 'studentB', /\/app$/);
    const before = await call<AiUsage>(page, 'GET', USAGE_URL);
    expect(before.member.month.used, "B's own counter is empty").toBe(0);
    expect(before.member.month.limit, "B's per-member limit is the tier quota").toBe(QUOTA);
    expect(before.pool, 'the gate reads the licence B is seated in').toMatchObject({
      poolId: pool.id,
    });
    expect(before.pool?.session, 'the licence window is spent').toMatchObject({
      used: SESSION,
      limit: SESSION,
    });

    // ── Step 7: the chat is refused before any stream ────────────────────────
    const refusal = await page.request.post(CHAT_URL, { data: chatBody(tenant.runSuffix ?? '0') });
    const refusalBody = await refusal.text();
    expect(refusal.status(), `POST ${CHAT_URL} → ${refusalBody}`).toBe(429);
    expect(refusal.headers()['x-error-code'], 'the app error code is the gate').toBe(
      'USAGE_LIMIT_EXCEEDED',
    );
    expect(JSON.parse(refusalBody), 'the refusal names the spent window, no stream').toEqual({
      success: false,
      error: 'USAGE_LIMIT_EXCEEDED',
      detail: { scope: 'pool', window: 'session' },
    });

    // ── Step 8: the refusal metered nothing, on either counter ───────────────
    const after = await call<AiUsage>(page, 'GET', USAGE_URL);
    expect(after.member.month.used, 'a refused request writes no member window').toBe(0);
    expect(after.pool?.session.used, 'a refused request writes no pool window').toBe(SESSION);

    // The API reads the app's own projection; these rows are the claim. The
    // service role holds SELECT on the licence ledger and no write, so the read
    // cannot create what it checks.
    const db = createQaSupabase();
    const day = new Date().toISOString().slice(0, 10);
    const ledger = await db
      .from('seat_pool_daily_activity')
      .select('tokens')
      .eq('pool_id', pool.id)
      .eq('date', day)
      .returns<Array<{ tokens: number }>>();
    expect(
      ledger.error,
      `read seat_pool_daily_activity: ${ledger.error?.message ?? ''}`,
    ).toBeNull();
    expect(dbRows(ledger.data), 'the settles wrote the licence daily record').toEqual([
      { tokens: SESSION },
    ]);

    const memberRows = await db
      .from('user_daily_activity')
      .select('ai_input_tokens, ai_output_tokens')
      .eq('user_id', second.id)
      .eq('date', day)
      .returns<Array<{ ai_input_tokens: number; ai_output_tokens: number }>>();
    expect(
      memberRows.error,
      `read user_daily_activity: ${memberRows.error?.message ?? ''}`,
    ).toBeNull();
    const memberTokens = dbRows(memberRows.data).reduce(
      (total, row) => total + row.ai_input_tokens + row.ai_output_tokens,
      0,
    );
    expect(memberTokens, 'the refusal wrote no member row').toBe(0);

    // ── Step 9: the page names the licence's own windows ─────────────────────
    await enterAs(page, tenant, 'manager', /\/manage$/);
    expect(
      (await readPool(page)).windows.session.used,
      'the manager read sees the same spent window',
    ).toBe(SESSION);

    await page.goto('/manage/seats');
    await expect(page.getByRole('heading', { name: COPY.heading, exact: true })).toBeVisible();
    const tierCard = page
      .locator('section#licence-tiers li')
      .filter({ hasText: LICENCE_PLAN_NAME });
    // The card prints the month line always and the binding session line second.
    // The `pl` locale groups thousands with a (non-breaking) space.
    const usageValues = tierCard.locator('span.font-mono');
    await expect(usageValues, 'the licence month and binding session lines').toHaveText([
      /^\s*150\s000\s*\/\s*3\s000\s000\s*$/,
      /^\s*150\s000\s*\/\s*150\s000\s*$/,
    ]);

    expect(pageErrors, 'uncaught page errors during the rotation').toEqual([]);
  });
});
