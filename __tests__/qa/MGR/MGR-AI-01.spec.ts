import { expect, test, type Page } from '@playwright/test';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createQaSupabase } from '#test/helpers/db-admin';
import { asJson, json } from '#test/helpers/json';
import {
  loadTenant,
  loginAs,
  tenantUser,
  type QaRole,
  type QaTenant,
} from '#test/qa/fixtures/tenant';

/**
 * MGR-AI-01 — a seat licence's daily AI bound survives a member rotation.
 *
 * Case: a pool of N seats gets `N × tier quota` AI tokens per UTC day, and the
 * allowance belongs to the **licence**, not to the member (#1650). The walk
 * rotates the one paid Lite seat: A spends the day's 100 000 tokens, the manager
 * unassigns A and assigns B, and B — whose own counter is empty — must be
 * refused before a stream. The refusal writes nothing.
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
 * writes the day's tokens with `reserve_ai_tokens` in A's own authenticated
 * session — the definer call the chat route makes in `onFinish`, after a stream.
 * No model is called: this case asserts the gate.
 *
 * Walk (2026-12-03, product code at `9c34e0dc662f` with this spec uncommitted on
 * top, `env:ensure --profile qa --no-seed`, served app on this checkout's own
 * port):
 * the pool starts `tokensToday = 0`, `dailyAllowance = 100 000`; the reservation
 * answers `[{"accepted":true,"input_total":60000,"output_total":40000}]` and the
 * pool reads `100 000 / 100 000`; after the rotation B's `/ai/usage` answers
 * `current = 0`, `limit = 100 000`, `pool.used = 100 000`,
 * `pool.dailyLimit = 100 000`; B's `POST /ai/chat` answers **429**
 * `x-error-code: USAGE_LIMIT_EXCEEDED` with
 * `{"success":false,"error":"USAGE_LIMIT_EXCEEDED"}` and meters nothing; the
 * Lite tier card on `/manage/seats` shows „AI dziś (pula)” as
 * `100 000 / 100 000` in the `pl` number format.
 *
 * Acceptance points:
 * 1. A new Lite pool has one paid seat, 0 assigned, an empty ledger and a
 *    100 000/day allowance (the `hub` org plan carries no AI quota).
 * 2. The assignment occupies the only seat (201) and the reservation writes the
 *    member row and the pool row in one call; the pool reads the full day.
 * 3. After the rotation, B's own counter is 0 and B's limit is the tier quota,
 *    yet the licence is spent — so the bound is the pool aggregate.
 * 4. B's chat is refused 429 `USAGE_LIMIT_EXCEEDED` before the stream, and both
 *    counters stay at 0 and 100 000.
 * 5. `/manage/seats` shows the licence's today/allowance line, not only the
 *    per-member column.
 *
 * Mutation (proves this spec can fail): delete the pool clause in
 * `apps/web/src/app/(backend)/api/v1/ai/chat/route.ts`
 * (`if (usage.pool && usage.pool.dailyLimit !== -1 && usage.pool.used >=
 * usage.pool.dailyLimit) throw new AppError('USAGE_LIMIT_EXCEEDED')`), rebuild,
 * serve. Result: KILLED — B's chat answered **200** with an SSE stream
 * (`data: {"type":"start"}`) instead of the gate, so the status assertion
 * printed `Expected: 429` / `Received: 200`. Restored, rebuilt, served: green
 * again.
 *
 * Five fresh-tenant runs passed (5/5, each reseeded with `--fresh`), and the
 * retry probe (`QA_RETRY_PROBE=1`, `--retries=1`) reported one flaky test:
 * attempt 0 threw the probe and the retry passed against its own attempt tenant.
 * The probe hook is not part of this file.
 */

const CASE = 'MGR-AI-01';

const POOLS_URL = '/api/v1/organization/seats/pools';
const ASSIGNMENTS_URL = '/api/v1/organization/seats/assignments';
const USAGE_URL = '/api/v1/ai/usage';
const CHAT_URL = '/api/v1/ai/chat';

const LICENCE_PLAN_KEY = 'ai_lite';
const LICENCE_PLAN_NAME = 'StudiQ AI Lite';
/** `ai_lite` carries one `max_ai_tokens_per_day` row; the pool is one seat. */
const QUOTA = 100_000;

const COPY = {
  heading: 'Licencje miejsc',
} as const;

interface Envelope<T> {
  success: boolean;
  data: T;
  error?: string;
}

interface Pool {
  id: string;
  planKey: string;
  total: number;
  assigned: number;
  quantity: number;
  tokensToday: number;
  dailyAllowance: number;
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

interface PoolUsage {
  poolId: string;
  used: number;
  dailyLimit: number;
}

interface AiUsage {
  current: number;
  limit: number;
  plan: string;
  pool: PoolUsage | null;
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
 * `env:run` and CI export the stack's URL and anon key into the runner.
 */
function sharedStack(): { url: string; anonKey: string } {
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
  return { url: url.replace(/\/+$/, ''), anonKey };
}

/**
 * A real GoTrue session for one tenant account — the same password grant the
 * browser performs, and the identity `auth.uid()` resolves inside the definer
 * function. The service-role client cannot write the ledger, by design.
 */
async function memberSession(user: { email: string; password: string }): Promise<string> {
  const { url, anonKey } = sharedStack();
  const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password: user.password }),
  });
  const body = await json<{ access_token?: string }>(response);
  if (!response.ok || !body.access_token) {
    throw new Error(`MGR-AI-01 sign-in ${user.email} failed: ${response.status}`);
  }
  return body.access_token;
}

interface Reservation {
  accepted: boolean;
  input_total: number;
  output_total: number;
}

/** The definer call the chat route makes after a stream, as the member itself. */
async function reserveDay(
  token: string,
  orgId: string,
  inputTokens: number,
  outputTokens: number,
  limit: number,
): Promise<Reservation[]> {
  const { url, anonKey } = sharedStack();
  const response = await fetch(`${url}/rest/v1/rpc/reserve_ai_tokens`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      p_day: new Date().toISOString().slice(0, 10),
      p_org_id: orgId,
      p_input_tokens: inputTokens,
      p_output_tokens: outputTokens,
      p_limit: limit,
    }),
  });
  const text = await response.text();
  expect(response.status, `reserve_ai_tokens → ${response.status} ${text.slice(0, 400)}`).toBe(200);
  return asJson<Reservation[]>(JSON.parse(text));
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

test.describe('@case:MGR-AI-01 @area:MGR @prio:P1 licence daily AI bound', () => {
  test('the rotated member is refused at the spent licence and nothing is written', async ({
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

    // ── Step 1: one Lite seat, one paid seat, an empty ledger ────────────────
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
    expect(fresh.tokensToday, 'a fresh licence starts its day at zero').toBe(0);
    expect(fresh.dailyAllowance, 'one seat × the Lite quota').toBe(QUOTA);

    // ── Step 2: A takes the only seat ────────────────────────────────────────
    const assignment = await call<Assignment>(page, 'POST', ASSIGNMENTS_URL, {
      userId: first.id,
      poolId: pool.id,
    });
    expect(assignment.userId, 'the seat is assigned to A').toBe(first.id);

    // ── Step 3: A spends the licence day in A's own session ──────────────────
    // The chat route records the stream's tokens this way; the ledger takes no
    // client write, so the service-role client deliberately cannot stand in.
    const tokenA = await memberSession(first);
    const reservation = await reserveDay(tokenA, orgId, 60_000, 40_000, QUOTA);
    expect(reservation, 'one call writes the member row and the pool row').toEqual([
      { accepted: true, input_total: 60_000, output_total: 40_000 },
    ]);

    // ── Step 4: the pool aggregate is the spent day ──────────────────────────
    const spent = await readPool(page);
    expect(spent.tokensToday, 'the licence, not the member, carries the day').toBe(QUOTA);
    expect(spent.dailyAllowance).toBe(QUOTA);

    // ── Step 5: rotate the seat from A to B ──────────────────────────────────
    await call<undefined>(page, 'DELETE', `${ASSIGNMENTS_URL}/${assignment.id}`);
    const reassigned = await call<Assignment>(page, 'POST', ASSIGNMENTS_URL, {
      userId: second.id,
      poolId: pool.id,
    });
    expect(reassigned.userId, 'the same seat now belongs to B').toBe(second.id);

    // ── Step 6: B has a clean counter and the same licence cap ───────────────
    await enterAs(page, tenant, 'studentB', /\/app$/);
    const before = await call<AiUsage>(page, 'GET', USAGE_URL);
    expect(before.current, "B's own counter is empty").toBe(0);
    expect(before.limit, "B's per-member limit is the tier quota").toBe(QUOTA);
    expect(before.pool, 'the gate reads the licence B is seated in').toEqual({
      poolId: pool.id,
      used: QUOTA,
      dailyLimit: QUOTA,
    });

    // ── Step 7: the chat is refused before any stream ────────────────────────
    const refusal = await page.request.post(CHAT_URL, { data: chatBody(tenant.runSuffix ?? '0') });
    const refusalBody = await refusal.text();
    expect(refusal.status(), `POST ${CHAT_URL} → ${refusalBody}`).toBe(429);
    expect(refusal.headers()['x-error-code'], 'the app error code is the gate').toBe(
      'USAGE_LIMIT_EXCEEDED',
    );
    expect(JSON.parse(refusalBody), 'the refusal carries no stream').toEqual({
      success: false,
      error: 'USAGE_LIMIT_EXCEEDED',
    });

    // ── Step 8: the refusal metered nothing, on either counter ───────────────
    const after = await call<AiUsage>(page, 'GET', USAGE_URL);
    expect(after.current, 'a refused request writes no member row').toBe(0);
    expect(after.pool?.used, 'a refused request writes no pool row').toBe(QUOTA);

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
    expect(dbRows(ledger.data), 'the refusal wrote no licence row').toEqual([{ tokens: QUOTA }]);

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

    // ── Step 9: the page names the licence's own day ─────────────────────────
    await enterAs(page, tenant, 'manager', /\/manage$/);
    expect((await readPool(page)).tokensToday, 'the manager read sees the same spent ledger').toBe(
      QUOTA,
    );

    await page.goto('/manage/seats');
    await expect(page.getByRole('heading', { name: COPY.heading, exact: true })).toBeVisible();
    const tierCard = page
      .locator('section#licence-tiers li')
      .filter({ hasText: LICENCE_PLAN_NAME });
    // The usage value is the card's only monospaced `span`; the price and quota
    // rows are `dd` cells, so the locator does not rest on the case's own label.
    const usageValue = tierCard.locator('span.font-mono');
    // The `pl` locale groups thousands with a (non-breaking) space: 100 000.
    await expect(usageValue, 'the licence today/allowance line').toHaveText(
      /^\s*100\s000\s*\/\s*100\s000\s*$/,
    );

    expect(pageErrors, 'uncaught page errors during the rotation').toEqual([]);
  });
});
