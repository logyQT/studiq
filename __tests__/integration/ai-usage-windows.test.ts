import { AccountType, type RequestContext } from '@studiq/authz';
import {
  AI_WINDOW_ORDER,
  aiWindowLimit,
  type AiWindowKind,
} from '@studiq/server/lib/limit-windows';
import { AI_TOKENS_LIMIT_KEY, getUsage } from '@studiq/server/services/limits';
import type { Database } from '@studiq/server/types/database';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  seedOrgMembership,
} from '#test/integration/helpers';
import { latestShippedFunction } from '#test/integration/test-utils';

// #1721: the AI budget is three anchored windows per scope (member and seat
// pool). A reservation holds against every active window at once; `used` grows
// only when the stream settles, and it lands on the window ids the hold names,
// so a reset cannot move a charge. Every case runs the shipped bodies against
// the running stack: a copy of the arithmetic here would pass while the
// migration ships something else.

const PASSWORD = 'UsageWindows!1';
const MONTH = 3_000_000;
const PROMPT = 8_192;

function requireLocalDatabaseUrl(): string {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) {
    throw new Error(
      "ai-usage-windows needs SUPABASE_DB_URL pointing at this checkout's local Supabase. " +
        'Run the suite through `bun run env:run -- bun run test:integration`.',
    );
  }
  const { hostname } = new URL(raw);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error('ai-usage-windows must run against the local stack, not a remote database');
  }
  return raw;
}

function anonClient(): SupabaseClient<Database> {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

async function createUser(
  service: SupabaseClient<Database>,
  name: string,
  email: string,
): Promise<string> {
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    app_metadata: { account_type: 'student' },
    user_metadata: { name, account_type: 'student' },
  });
  if (error) throw new Error(`createUser failed: ${error.message}`);
  return data.user.id;
}

async function createOrg(service: SupabaseClient<Database>, name: string): Promise<string> {
  const { data, error } = await service
    .from('organizations')
    .insert({ name })
    .select('id')
    .single();
  if (error) throw new Error(`org create failed: ${error.message}`);
  return data.id;
}

async function memberRoleId(
  service: SupabaseClient<Database>,
  organizationId: string,
): Promise<string> {
  const { data, error } = await service
    .from('org_roles')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('name', 'member')
    .single();
  if (error) throw new Error(`member role not found: ${error.message}`);
  return data.id;
}

/**
 * Install the shipped bodies over the direct connection: a copy here could pass
 * while the migration ships something else, and a mutation to the migration has
 * to reach the database to turn a case red.
 */
async function installShippedBodies(): Promise<void> {
  const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    for (const name of [
      'ai_window_limit',
      'ai_month_period',
      'ai_pool_month_period',
      'ai_budget_allowance',
      'reserve_ai_budget',
      'settle_ai_budget',
      'read_ai_usage_windows',
    ]) {
      await sql.unsafe(latestShippedFunction(name));
    }
    await sql.unsafe("notify pgrst, 'reload schema'");
  } finally {
    await sql.end();
  }
}

interface WindowRow {
  id: string;
  kind: AiWindowKind;
  anchor_start: string;
  anchor_end: string;
  used: number;
}

describe('AI usage windows (#1721)', () => {
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const emailA = `usage-windows-a-${tag}@dev.local`;
  const emailB = `usage-windows-b-${tag}@dev.local`;

  let db: postgres.Sql;
  let service: SupabaseClient<Database>;
  let orgId: string;
  let poolId: string;
  let userA: string;
  let userB: string;
  let sessionA: SupabaseClient<Database>;

  /** The active member windows of an actor, keyed by kind. */
  async function memberWindows(actorId: string): Promise<Map<AiWindowKind, WindowRow>> {
    const rows = await db<WindowRow[]>`
      select id, kind, anchor_start::text, anchor_end::text, used::int as used
      from public.ai_usage_windows
      where user_id = ${actorId}
        and anchor_start <= now()
        and anchor_end > now()
    `;
    return new Map(rows.map((row) => [row.kind, row]));
  }

  async function poolWindows(): Promise<Map<AiWindowKind, WindowRow>> {
    const rows = await db<WindowRow[]>`
      select id, kind, anchor_start::text, anchor_end::text, used::int as used
      from public.ai_usage_windows
      where pool_id = ${poolId}
        and anchor_start <= now()
        and anchor_end > now()
    `;
    return new Map(rows.map((row) => [row.kind, row]));
  }

  async function allWindows(actorId: string): Promise<WindowRow[]> {
    return db<WindowRow[]>`
      select id, kind, anchor_start::text, anchor_end::text, used::int as used
      from public.ai_usage_windows
      where user_id = ${actorId}
      order by kind, anchor_start
    `;
  }

  async function reserve(
    actorId: string,
    promptTokens = PROMPT,
    limit = MONTH,
  ): Promise<{ reservation_id: string; reserved: number } | undefined> {
    const { data, error } = await service.rpc('reserve_ai_budget', {
      p_actor: actorId,
      p_org_id: orgId,
      p_livemode: false,
      p_limit: limit,
      p_prompt_tokens: promptTokens,
    });
    expect(error).toBeNull();
    return data?.[0];
  }

  async function settle(
    actorId: string,
    reservationId: string,
    inputTokens: number,
    outputTokens: number,
  ) {
    const { data, error } = await service.rpc('settle_ai_budget', {
      p_actor: actorId,
      p_reservation_id: reservationId,
      p_input_tokens: inputTokens,
      p_output_tokens: outputTokens,
    });
    expect(error).toBeNull();
    return data?.[0];
  }

  async function readWindows(actorId: string, limit = MONTH) {
    const { data, error } = await service.rpc('read_ai_usage_windows', {
      p_actor: actorId,
      p_org_id: orgId,
      p_livemode: false,
      p_limit: limit,
    });
    expect(error).toBeNull();
    return data ?? [];
  }

  /** Close an active window of one scope at `now()`, as the clock would. */
  async function closeWindow(
    scope: { user: string } | { pool: string },
    kind: AiWindowKind,
  ): Promise<string> {
    const scopeFilter = 'user' in scope ? db`user_id = ${scope.user}` : db`pool_id = ${scope.pool}`;
    const rows = await db<Array<{ id: string }>>`
      update public.ai_usage_windows
      set anchor_end = now()
      where ${scopeFilter}
        and kind = ${kind}
        and anchor_start <= now()
        and anchor_end > now()
      returning id
    `;
    const id = rows[0]?.id;
    if (!id) throw new Error(`no active ${kind} window to close`);
    return id;
  }

  /** A live personal subscription period covering now, as Stripe's renewal would write. */
  async function openPersonalPeriod(actorId: string): Promise<void> {
    const customer = await db<Array<{ id: string }>>`
      insert into public.billing_customers (user_id, stripe_customer_id, livemode)
      values (${actorId}, ${`cus_usage_${Date.now()}`}, false)
      on conflict do nothing
      returning id
    `;
    let customerId = customer[0]?.id;
    if (!customerId) {
      const existing = await db<Array<{ id: string }>>`
        select id from public.billing_customers where user_id = ${actorId} and livemode = false
      `;
      customerId = existing[0]?.id;
    }
    if (!customerId) throw new Error('no billing customer');
    await db`
      insert into public.billing_subscriptions
        (stripe_subscription_id, billing_customer_id, user_id, plan_key, price_id,
         status, livemode, current_period_start, current_period_end)
      values
        (${`sub_usage_${Date.now()}`}, ${customerId}, ${actorId}, 'plus', 'price_plus',
         'active', false, now() - interval '1 minute', now() + interval '1 month')
      on conflict do nothing
    `;
  }

  async function reset(): Promise<void> {
    await db`delete from public.ai_token_reservations where user_id in (${userA}, ${userB})`;
    await db`delete from public.ai_usage_windows
             where user_id in (${userA}, ${userB}) or pool_id = ${poolId}`;
    await db`delete from public.billing_subscriptions where user_id in (${userA}, ${userB})`;
    await db`delete from public.billing_customers where user_id in (${userA}, ${userB})`;
    await db`update public.profiles set personal_plan_key = 'free' where id in (${userA}, ${userB})`;
    await db`update public.org_seat_pools set plan_key = 'ai_lite', total = 2 where id = ${poolId}`;
    await db`delete from public.org_seat_assignments where organization_id = ${orgId}`;
    for (const actor of [userA, userB]) {
      await db`insert into public.org_seat_assignments (organization_id, pool_id, user_id)
               values (${orgId}, ${poolId}, ${actor})`;
    }
  }

  beforeAll(async () => {
    await installShippedBodies();
    db = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    service = createServiceClient();
    const suffix = `${Date.now()}`;
    orgId = await createOrg(service, `usage-windows-${suffix}`);
    const roleId = await memberRoleId(service, orgId);
    userA = await createUser(service, 'usage-windows-a', emailA);
    userB = await createUser(service, 'usage-windows-b', emailB);
    await seedOrgMembership({ organizationId: orgId, userId: userA, orgRoleId: roleId });
    await seedOrgMembership({ organizationId: orgId, userId: userB, orgRoleId: roleId });

    const { data: pool, error: poolError } = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_lite', total: 2 })
      .select('id')
      .single();
    if (poolError) throw new Error(`pool create failed: ${poolError.message}`);
    poolId = pool.id;

    sessionA = anonClient();
    const { error } = await sessionA.auth.signInWithPassword({
      email: emailA,
      password: PASSWORD,
    });
    if (error) throw new Error(`sign-in failed: ${error.message}`);
  });

  afterAll(async () => {
    if (orgId) await cleanupOrganizationDeep(orgId).catch(() => {});
    for (const actor of [userA, userB]) {
      if (!actor) continue;
      await db`delete from public.billing_subscriptions where user_id = ${actor}`.catch(() => {});
      await db`delete from public.billing_customers where user_id = ${actor}`.catch(() => {});
      await service.auth.admin.deleteUser(actor).catch(() => {});
    }
    await db.end();
  });

  it('opens the three member windows on the first reserve and keeps their counters', async () => {
    await reset();
    const now = Date.now();

    const first = await reserve(userA);
    expect(first?.reserved).toBe(32_768);

    const windows = await memberWindows(userA);
    expect([...windows.keys()].toSorted()).toEqual(['month', 'session', 'week']);
    const session = windows.get('session')!;
    const week = windows.get('week')!;
    const month = windows.get('month')!;

    // Fixed anchors: the session and the week start at the first reservation
    // and never slide.
    const sessionHours =
      (Date.parse(session.anchor_end) - Date.parse(session.anchor_start)) / 3_600_000;
    const weekDays = (Date.parse(week.anchor_end) - Date.parse(week.anchor_start)) / 86_400_000;
    expect(sessionHours).toBe(5);
    expect(weekDays).toBe(7);
    expect(Date.parse(session.anchor_start)).toBeGreaterThanOrEqual(now);
    expect(Date.parse(month.anchor_end)).toBeGreaterThan(now);

    // A second reserve inside the session draws the same rows.
    const second = await reserve(userA);
    expect(second).not.toBeUndefined();
    const after = await memberWindows(userA);
    expect(after.get('session')?.id).toBe(session.id);
    expect(after.get('week')?.id).toBe(week.id);
    expect(after.get('month')?.id).toBe(month.id);
  });

  it('closes a session that ends at now and opens a new one on the next reserve', async () => {
    await reset();
    const first = await reserve(userA);
    const firstWindows = await memberWindows(userA);
    const oldSession = firstWindows.get('session')!;

    const closed = await closeWindow({ user: userA }, 'session');
    expect(closed).toBe(oldSession.id);

    const second = await reserve(userA);
    expect(second).not.toBeUndefined();
    const nextWindows = await memberWindows(userA);
    const newSession = nextWindows.get('session')!;
    expect(newSession.id).not.toBe(oldSession.id);
    // The week and the month are not reset by a session reset.
    expect(nextWindows.get('week')?.id).toBe(firstWindows.get('week')?.id);
    expect(nextWindows.get('month')?.id).toBe(firstWindows.get('month')?.id);
    expect(first?.reservation_id).not.toBe(second?.reservation_id);
  });

  it('treats a window that ends before the reserve clock as closed', async () => {
    await reset();

    // One transaction, so the row's `anchor_end` is the transaction start; the
    // reserve captures a later `v_now` after its locks, so the row is closed
    // either way. The strict literal `anchor_end > v_now` is pinned by the
    // migration's closing guard, not by this case.
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe('begin');
      await sql`insert into public.ai_usage_windows (user_id, kind, anchor_start, anchor_end)
               values (${userA}, 'session', now() - interval '1 hour', now())`;
      await sql`select * from public.reserve_ai_budget(
                  ${userA}::uuid, ${orgId}::uuid, false, ${MONTH}, ${PROMPT})`;
      const rows = await sql<Array<{ n: number }>>`
        select count(*)::int as n
        from public.ai_usage_windows
        where user_id = ${userA} and kind = 'session'
      `;
      // The closed row plus the one the reserve opens.
      expect(rows[0]?.n).toBe(2);
      await sql.unsafe('rollback');
    } finally {
      await sql.end();
    }
  });

  it('reuses the session a later transaction committed while an earlier one waited for the lock', async () => {
    await reset();
    const earlier = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    const later = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      // The earlier transaction fixes `now()` at BEGIN. It reaches the member
      // lock only after the later transaction, which began after it, has
      // committed its window — the clock gap a lock wait opens. The test does
      // not force a real wait for the lock; it creates the same gap by order.
      await earlier.unsafe('begin');
      await earlier`select 1`;
      await later.unsafe('begin');
      await later`select * from public.reserve_ai_budget(
                  ${userA}::uuid, ${orgId}::uuid, false, ${MONTH}, ${PROMPT})`;
      await later.unsafe('commit');
      await earlier`select * from public.reserve_ai_budget(
                  ${userA}::uuid, ${orgId}::uuid, false, ${MONTH}, ${PROMPT})`;
      await earlier.unsafe('commit');
    } finally {
      await earlier.end();
      await later.end();
    }

    const rows = await db<Array<{ n: number }>>`
      select count(*)::int as n
      from public.ai_usage_windows
      where user_id = ${userA}
        and kind = 'session'
        and anchor_start <= now()
        and anchor_end > now()
    `;
    expect(rows[0]?.n, 'one active session, not a second row at the earlier anchor').toBe(1);
  });

  it('closes a week that ends at now and opens a new one, keeping the session', async () => {
    await reset();
    await reserve(userA);
    const before = await memberWindows(userA);
    const oldWeek = before.get('week')!;

    await closeWindow({ user: userA }, 'week');
    await reserve(userA);

    const after = await memberWindows(userA);
    expect(after.get('week')?.id).not.toBe(oldWeek.id);
    expect(after.get('session')?.id).toBe(before.get('session')?.id);
    // A week window is seven days from its own start.
    const weekDays =
      (Date.parse(after.get('week')!.anchor_end) - Date.parse(after.get('week')!.anchor_start)) /
      86_400_000;
    expect(weekDays).toBe(7);
  });

  it('opens a new month row at a new billing period and keeps the spent total', async () => {
    await reset();
    const reservation = await reserve(userA);
    await settle(userA, reservation!.reservation_id, 4_000, 1_000);
    const before = await memberWindows(userA);
    const oldMonth = before.get('month')!;
    expect(oldMonth.used).toBe(5_000);

    // The subscription renews: a new period starts, and the old row ends.
    await closeWindow({ user: userA }, 'month');
    await openPersonalPeriod(userA);
    await reserve(userA);

    const after = await memberWindows(userA);
    const newMonth = after.get('month')!;
    expect(newMonth.id).not.toBe(oldMonth.id);
    expect(newMonth.used).toBe(0);

    // The old row keeps its total, so a period change is not a reset.
    const rows = await allWindows(userA);
    expect(rows.find((row) => row.id === oldMonth.id)?.used).toBe(5_000);
  });

  it('reopens a month row closed after the transaction began but before the reserve clock', async () => {
    await reset();
    await reserve(userA);
    const earlier = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      // The earlier transaction fixes `now()` at BEGIN. The month rows end
      // after that instant but before the reserve's post-lock clock, so the
      // reopen checks and the active tests must read the same `v_now`; with
      // `now()` the rows stay closed and the new holds name a closed month.
      await earlier.unsafe('begin');
      await earlier`select 1`;
      await closeWindow({ user: userA }, 'month');
      await closeWindow({ pool: poolId }, 'month');
      await earlier`select * from public.reserve_ai_budget(
                  ${userA}::uuid, ${orgId}::uuid, false, ${MONTH}, ${PROMPT})`;
      await earlier.unsafe('commit');
    } finally {
      await earlier.end();
    }

    const active = await db<Array<{ scope: string; n: number }>>`
      select 'member' as scope, count(*)::int as n
      from public.ai_usage_windows
      where user_id = ${userA} and kind = 'month' and anchor_start <= now() and anchor_end > now()
      union all
      select 'pool' as scope, count(*)::int as n
      from public.ai_usage_windows
      where pool_id = ${poolId} and kind = 'month' and anchor_start <= now() and anchor_end > now()
    `;
    for (const row of active.toSorted((a, b) => a.scope.localeCompare(b.scope))) {
      expect(row.n, `the closed ${row.scope} month row reopens instead of staying closed`).toBe(1);
    }
  });

  it('changes the cap on a tier move or a seat change without touching used', async () => {
    await reset();
    const reservation = await reserve(userA);
    await settle(userA, reservation!.reservation_id, 5_000, 0);

    const before = await readWindows(userA);
    const beforePool = before.find((row) => row.scope_kind === 'pool' && row.kind === 'month');
    expect(beforePool?.limit_value).toBe(6_000_000);
    expect(beforePool?.used).toBe(5_000);

    // A tier move and a seat change are catalogue and quantity facts.
    await db`update public.org_seat_pools set plan_key = 'ai_pro', total = 3 where id = ${poolId}`;

    const after = await readWindows(userA, 7_500_000);
    const afterPool = after.find((row) => row.scope_kind === 'pool' && row.kind === 'month');
    // Three seats of the Pro monthly quota. The spent total did not move.
    expect(afterPool?.limit_value).toBe(27_000_000);
    expect(afterPool?.used).toBe(5_000);
  });

  it('charges the window a hold names after a session, week and period reset', async () => {
    await reset();
    const first = await reserve(userA);
    const held = await memberWindows(userA);
    const oldIds = new Map([...held].map(([kind, row]) => [kind, row.id]));

    // Reset all three windows, then open a new set with a second reservation.
    await closeWindow({ user: userA }, 'session');
    await closeWindow({ user: userA }, 'week');
    await closeWindow({ user: userA }, 'month');
    await openPersonalPeriod(userA);
    await reserve(userA);

    const next = await memberWindows(userA);
    for (const kind of AI_WINDOW_ORDER) {
      expect(next.get(kind)?.id).not.toBe(oldIds.get(kind));
    }

    // The settle names the old rows, so the charge lands where the hold was.
    await settle(userA, first!.reservation_id, 1_500, 500);

    const rows = await allWindows(userA);
    for (const kind of AI_WINDOW_ORDER) {
      expect(rows.find((row) => row.id === oldIds.get(kind))?.used).toBe(2_000);
    }
    for (const kind of AI_WINDOW_ORDER) {
      expect(next.get(kind)?.used).toBe(0);
    }
  });

  it('shares the pool session, week and month between two members', async () => {
    await reset();

    const a = await reserve(userA);
    await settle(userA, a!.reservation_id, 20_000, 12_768);
    let pool = await poolWindows();
    expect(pool.get('session')?.used).toBe(32_768);
    expect(pool.get('week')?.used).toBe(32_768);
    expect(pool.get('month')?.used).toBe(32_768);

    // B is a different member on the same pool: the pool counters continue.
    const b = await reserve(userB);
    expect(b?.reserved).toBe(32_768);
    // B's hold is visible to the gate as the pool's shared session grows.
    const withHold = await readWindows(userB);
    const poolSession = withHold.find((row) => row.scope_kind === 'pool' && row.kind === 'session');
    expect(poolSession?.used).toBe(65_536);

    await settle(userB, b!.reservation_id, 10_000, 0);
    pool = await poolWindows();
    expect(pool.get('session')?.used).toBe(42_768);
    expect(pool.get('week')?.used).toBe(42_768);
    expect(pool.get('month')?.used).toBe(42_768);
  });

  it('counts the member month, with its open holds, once in the per-pool capacity', async () => {
    await reset();
    const held = await reserve(userA);
    expect(held?.reserved).toBe(32_768);

    // The tier quota is 3 000 000 and the member month is 2 958 784 charged
    // plus the 32 768 open hold. The remainder is 8 448 — the smallest answer
    // the clamp makes — and the per-pool capacity must read the same total
    // once, not subtract the hold a second time.
    await db`update public.ai_usage_windows
             set used = 2958784
             where user_id = ${userA} and kind = 'month'`;

    const next = await reserve(userA);
    expect(next?.reserved).toBe(8_448);
  });

  it('refuses every member once the shared pool session is spent', async () => {
    await reset();
    const a = await reserve(userA);
    await settle(userA, a!.reservation_id, 20_000, 0);
    // Fill the pool's 5-hour share for two Lite seats: 300 000.
    await db`update public.ai_usage_windows
             set used = 300000
             where pool_id = ${poolId} and kind = 'session'`;

    const blockedA = await reserve(userA);
    const blockedB = await reserve(userB);
    expect(blockedA).toBeUndefined();
    expect(blockedB).toBeUndefined();

    // The rotation the windows exist to stop: neither member can borrow the
    // other's headroom, because the pool scope is shared.
    const pool = await poolWindows();
    expect(pool.get('session')?.used).toBe(300_000);
  });

  it('counts a reserve in every window of both scopes', async () => {
    await reset();
    const reservation = await reserve(userA);
    expect(reservation?.reserved).toBe(32_768);

    const member = await memberWindows(userA);
    const pool = await poolWindows();
    // The table holds charged tokens only; the hold is not a charge.
    for (const kind of AI_WINDOW_ORDER) {
      expect(member.get(kind)?.used).toBe(0);
      expect(pool.get(kind)?.used).toBe(0);
    }

    // The read adds the open holds in every window, so the gate sees them.
    const rows = await readWindows(userA);
    for (const kind of AI_WINDOW_ORDER) {
      expect(rows.find((row) => row.scope_kind === 'member' && row.kind === kind)?.used).toBe(
        32_768,
      );
      expect(rows.find((row) => row.scope_kind === 'pool' && row.kind === kind)?.used).toBe(32_768);
    }
  });

  it('reports a spent window and refuses the reserve without opening a window', async () => {
    await reset();
    const reservation = await reserve(userA);
    await settle(userA, reservation!.reservation_id, 32_768, 0);
    // Spend the member's whole 5-hour share.
    await db`update public.ai_usage_windows
             set used = 150000
             where user_id = ${userA} and kind = 'session'`;
    const before = await memberWindows(userA);

    const rows = await readWindows(userA);
    const session = rows.find((row) => row.scope_kind === 'member' && row.kind === 'session');
    expect(session?.used).toBe(150_000);
    expect(session?.limit_value).toBe(150_000);

    const refused = await reserve(userA);
    expect(refused).toBeUndefined();

    const after = await memberWindows(userA);
    // The refusal wrote nothing: the same rows with the same totals.
    for (const kind of AI_WINDOW_ORDER) {
      expect(after.get(kind)?.id).toBe(before.get(kind)?.id);
      expect(after.get(kind)?.used).toBe(before.get(kind)?.used);
    }
  });

  it('derives the SQL shares the same as aiWindowLimit', async () => {
    const rows = await db<Array<{ kind: AiWindowKind; limit_value: number }>>`
      select kind, public.ai_window_limit(${MONTH}::bigint, kind)::int as limit_value
      from unnest(array['session', 'week', 'month']::text[]) as kind
    `;
    for (const row of rows) {
      expect(row.limit_value, row.kind).toBe(aiWindowLimit(MONTH, row.kind));
    }
    // The three shares the product sells: 5, 30 and 100 percent.
    expect(rows.find((row) => row.kind === 'session')?.limit_value).toBe(150_000);
    expect(rows.find((row) => row.kind === 'week')?.limit_value).toBe(900_000);
    expect(rows.find((row) => row.kind === 'month')?.limit_value).toBe(3_000_000);
    const unlimited = await db<Array<{ limit_value: number }>>`
      select public.ai_window_limit(-1::bigint, 'session')::int as limit_value
    `;
    expect(unlimited[0]?.limit_value).toBe(-1);
  });

  it('carries the seven monthly plan values and no daily key', async () => {
    const rows = await db<Array<{ plan_key: string; limit_value: number }>>`
      select plan_key, limit_value::int as limit_value
      from public.plan_limits
      where limit_key = 'max_ai_tokens_per_month'
      order by plan_key
    `;
    expect(Object.fromEntries(rows.map((row) => [row.plan_key, row.limit_value]))).toEqual({
      ai_lite: 3_000_000,
      ai_max: 30_000_000,
      ai_pro: 9_000_000,
      free: 0,
      max: 15_000_000,
      plus: 3_000_000,
      pro: 7_500_000,
    });

    const old = await db<Array<{ catalog: number; plans: number; entitlements: number }>>`
      select
        (select count(*)::int from public.limit_catalog where key = 'max_ai_tokens_per_day') as catalog,
        (select count(*)::int from public.plan_limits where limit_key = 'max_ai_tokens_per_day') as plans,
        (select count(*)::int from public.entitlement_catalog
          where quota_limit_key = 'max_ai_tokens_per_day') as entitlements
    `;
    expect(old[0]).toEqual({ catalog: 0, plans: 0, entitlements: 0 });
  });

  it('gives no client role a read of the window tables or the read RPC', async () => {
    for (const table of ['ai_usage_windows', 'ai_token_reservation_windows'] as const) {
      const read = await sessionA.from(table).select('*').limit(1);
      expect(read.error?.code).toBe('42501');
    }

    const rpc = await sessionA.rpc('read_ai_usage_windows', {
      p_actor: userA,
      p_org_id: orgId,
      p_livemode: false,
      p_limit: MONTH,
    });
    expect(rpc.error?.code).toBe('42501');
  });

  it('answers no pool row to an actor who is not seated in the org', async () => {
    await reset();
    await reserve(userA);
    await db`delete from public.org_seat_assignments
             where organization_id = ${orgId} and user_id = ${userB}`;

    // An unseated member reads their own member rows only, never this pool.
    const rows = await readWindows(userB);
    expect(rows.every((row) => row.scope_kind === 'member')).toBe(true);
    expect(rows.filter((row) => row.scope_kind === 'member')).toHaveLength(3);
  });

  it('reports the binding window through getUsage', async () => {
    await reset();
    const reservation = await reserve(userA);
    await settle(userA, reservation!.reservation_id, 10_000, 0);
    // Spend most of the member's session, so it binds before the month.
    await db`update public.ai_usage_windows
             set used = 145000
             where user_id = ${userA} and kind = 'session'`;
    // `/me/plan` composes `max(org, seat, personal)`; a personal Plus plan makes
    // the monthly cap deterministic whatever the request's org claim resolves.
    await db`update public.profiles set personal_plan_key = 'plus' where id = ${userA}`;

    const ctx: RequestContext = {
      traceId: `usage-windows-${Date.now()}`,
      userId: userA,
      accountType: AccountType.STUDENT,
      orgRoleId: null,
      activeOrgId: orgId,
      url: '/api/v1/ai/usage',
      method: 'GET',
      groupIds: [],
      permissionScopes: {},
    };
    vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(sessionA));
    try {
      const usage = await getUsage(ctx, AI_TOKENS_LIMIT_KEY);
      expect(usage.member.session.used).toBe(145_000);
      expect(usage.member.session.limit).toBe(150_000);
      expect(usage.binding).toEqual({ scope: 'member', window: 'session' });
      expect(usage.limitKey).toBe('max_ai_tokens_per_month');
    } finally {
      vi.mocked(supabaseModule.createClient).mockReset();
    }
  });
});
