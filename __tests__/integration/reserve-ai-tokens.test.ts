import { readFileSync } from 'node:fs';
import { AccountType, type RequestContext } from '@studiq/authz';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { AI_TOKENS_LIMIT_KEY, getUsage } from '@studiq/server/services/limits';
import { SeatService } from '@studiq/server/services/seat.service';
import type { Database } from '@studiq/server/types/database';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  seedOrgMembership,
} from '#test/integration/helpers';
import { latestShippedFunction } from '#test/integration/test-utils';

// ADR-0015 phase 7, R29/R41: daily AI token accounting is one atomic statement.
// The burst below is the regression the old read-modify-write allowed: two
// reservations read the same total, each wrote `old + own`, and one increment
// was lost. A mocked actor proves nothing (R41), so every call here runs the
// shipped bodies against the running stack. The ledger writer is `service_role`
// only and takes the actor explicitly (#1712 F2); the day is derived inside it.
//
// The write always records, including past the ceiling (see the migration): the
// pre-stream `getUsage` gate is the enforcement, and it only trips on the next
// request if the stored total is truthful. `accepted` is informational.

const PASSWORD = 'ReserveTokens!';
const MIGRATION = 'supabase/migrations/20261125130000_reserve_ai_tokens.sql';
const MIGRATION_SOURCE = readFileSync(MIGRATION, 'utf8');
// #1482 closes the phase-7 residual: the stats triggers are definer functions
// and every write grant on the activity table is revoked.
const ACTIVITY_MIGRATION = 'supabase/migrations/20261126120000_daily_activity_definer_only.sql';
const ACTIVITY_MIGRATION_SOURCE = readFileSync(ACTIVITY_MIGRATION, 'utf8');
// #1712: the hold's migration owns the budget RPCs' grants. The suite replays
// them on the running stack, so a mutation to a grant line reaches the database:
// a stack created before the hardening still carries the client grant.
const RESERVATION_MIGRATION = 'supabase/migrations/20261203090000_ai_token_reservation.sql';
const RESERVATION_MIGRATION_SOURCE = readFileSync(RESERVATION_MIGRATION, 'utf8');
// #1712 F2/F3: the security migration replaces `reserve_ai_tokens` and the
// hold's signature. Its drops and grants are replayed too, so a restored client
// grant or a surviving old overload reaches the pin.
const SECURITY_MIGRATION = 'supabase/migrations/20261203100000_ai_budget_service_role.sql';
const SECURITY_MIGRATION_SOURCE = readFileSync(SECURITY_MIGRATION, 'utf8');

function requireLocalDatabaseUrl(): string {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) {
    throw new Error(
      "reserve-ai-tokens needs SUPABASE_DB_URL pointing at this checkout's local Supabase: the " +
        'function is installed from its migration so a mutation to that file reaches the ' +
        'database. Run the suite through `bun run env:run -- bun run test:integration`.',
    );
  }
  const { hostname } = new URL(raw);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error('reserve-ai-tokens must run against the local stack, not a remote database');
  }
  return raw;
}

/**
 * Install the shipped bodies over the direct connection. A copy here could pass
 * while production ships something else, and a mutation to the migration has to
 * reach the database to turn this suite red.
 */
const SHIPPED_FUNCTION = latestShippedFunction('reserve_ai_tokens');
const SHIPPED_USAGE_FUNCTION = latestShippedFunction('seat_pool_token_usage');
const SHIPPED_ALLOWANCE_FUNCTION = latestShippedFunction('ai_budget_allowance');
const SHIPPED_RESERVE_BUDGET_FUNCTION = latestShippedFunction('reserve_ai_budget');
const SHIPPED_SETTLE_BUDGET_FUNCTION = latestShippedFunction('settle_ai_budget');

/**
 * The migration's own DELETE revoke, replayed on the running stack (it is
 * idempotent). A local stack created before this line landed still carries the
 * blanket grant, and the coordinator owns the reset; taking the statement from
 * the migration keeps a single source of truth, so deleting it there fails here.
 */
function shippedDeleteRevoke(): string {
  const statement = MIGRATION_SOURCE.split('\n')
    .map((line) => line.trim())
    .find((line) =>
      /^revoke delete on public\.user_daily_activity from authenticated;$/i.test(line),
    );
  if (!statement) {
    throw new Error(`${MIGRATION} no longer revokes DELETE on user_daily_activity`);
  }
  return statement;
}

/**
 * The #1482 revokes, replayed from the migration so a mutation to that file
 * reaches the running stack. `beforeAll` applies them to every case; the
 * privilege case re-grants first, so removing INSERT/UPDATE from this file
 * leaves the restored grant visible to its assertions.
 */
function shippedActivityRevokes(): string[] {
  return ACTIVITY_MIGRATION_SOURCE.split('\n')
    .map((line) => line.trim())
    .filter((line) => /^revoke\b.*\bon public\.user_daily_activity\b/i.test(line));
}

/**
 * The shipped statements about the budget RPCs, selected by their first words.
 * `latestShippedFunction` installs the bodies; this installs the signatures and
 * the grants around them, so the security pin reads the shipped grant and not
 * one a stack happened to keep.
 *
 * The two files are replayed as one chain: the round-1 migration keeps the
 * allowance and the settle, and the security migration replaces the ledger
 * writer and the hold, so its drops and grants are the final word on those two.
 */
function shippedBudgetStatements(source: string, prefix: RegExp, names: string): string[] {
  return source
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) => prefix.test(line) && new RegExp(`^.*\\bpublic\\.${names}\\(`, 'i').test(line),
    );
}

const ALL_BUDGET_NAMES =
  '(ai_budget_allowance|reserve_ai_budget|settle_ai_budget|reserve_ai_tokens)';
const KEPT_ROUND_ONE_NAMES = '(ai_budget_allowance|settle_ai_budget)';
const BUDGET_DROPS = [
  ...shippedBudgetStatements(
    RESERVATION_MIGRATION_SOURCE,
    /^drop function if exists/i,
    ALL_BUDGET_NAMES,
  ),
  ...shippedBudgetStatements(
    SECURITY_MIGRATION_SOURCE,
    /^drop function if exists/i,
    ALL_BUDGET_NAMES,
  ),
];
const BUDGET_GRANTS = [
  ...shippedBudgetStatements(
    RESERVATION_MIGRATION_SOURCE,
    /^(revoke all|grant execute) on function/i,
    KEPT_ROUND_ONE_NAMES,
  ),
  ...shippedBudgetStatements(
    SECURITY_MIGRATION_SOURCE,
    /^(revoke all|grant execute) on function/i,
    ALL_BUDGET_NAMES,
  ),
];

async function installShippedRevokes(): Promise<void> {
  const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    // The old client-callable signatures go first, so the body install below
    // creates the hardened ones and the client has nothing left to call.
    for (const statement of BUDGET_DROPS) {
      await sql.unsafe(statement);
    }
    // The allowance is the shared derivation the read and the reserve call, so
    // it is installed first; a mutation to it reaches both paths.
    await sql.unsafe(SHIPPED_ALLOWANCE_FUNCTION);
    await sql.unsafe(SHIPPED_RESERVE_BUDGET_FUNCTION);
    await sql.unsafe(SHIPPED_SETTLE_BUDGET_FUNCTION);
    await sql.unsafe(SHIPPED_FUNCTION);
    await sql.unsafe(SHIPPED_USAGE_FUNCTION);
    // The grants come after the functions they name: a grant on a missing
    // signature fails, and a restored client grant must survive into the pin.
    for (const statement of BUDGET_GRANTS) {
      await sql.unsafe(statement);
    }
    // The review trigger runs as the caller when it is not definer, so the
    // revokes below are only safe with the shipped body installed.
    await sql.unsafe(latestShippedFunction('increment_reviews'));
    await sql.unsafe(shippedDeleteRevoke());
    // Replay #1482's write revokes for every case, not only the privilege one.
    // A stack that has not applied the migration still grants INSERT/UPDATE,
    // so the booking case would pass with an invoker-rights trigger.
    for (const statement of shippedActivityRevokes()) {
      await sql.unsafe(statement);
    }
    // PostgREST keeps its own catalog: a function installed here is invisible to
    // `.rpc()` until it reloads.
    await sql.unsafe("notify pgrst, 'reload schema'");
  } finally {
    await sql.end();
  }
}

/**
 * Recreate the pre-#1482 write grants, then replay the migration's revokes. A
 * stack that already applied the migration has them revoked, so the grants keep
 * this case independent of stack age and give every revoke a mutation reach:
 * remove one from the file and the restored grant survives into the assertions
 * below. The migration history never granted `anon` a write, so that grant is
 * installed here only to prove the defensive revoke still works.
 */
async function restoreThenRevokeActivityWrites(): Promise<void> {
  const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe('grant insert, update on public.user_daily_activity to authenticated');
    await sql.unsafe('grant insert, update, delete on public.user_daily_activity to anon');
    for (const statement of shippedActivityRevokes()) {
      await sql.unsafe(statement);
    }
  } finally {
    await sql.end();
  }
}

function anonClient(): SupabaseClient<Database> {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

function heldRow(
  result: { data: { reservation_id: string; reserved: number }[] | null },
  what: string,
): { reserved: number } {
  const row = result.data?.[0];
  if (!row) throw new Error(`expected a ${what} row`);
  return row;
}

function reservationIdOf(result: { data: { reservation_id: string }[] | null }): string {
  const row = result.data?.[0];
  if (!row) throw new Error('expected a reservation row');
  return row.reservation_id;
}

/**
 * The budget RPCs are `service_role` only (#1712), so every call names its actor
 * and runs on the service client. The route does the same with `ctx.userId`.
 *
 * `promptTokens` defaults to the prompt reserve of a short transcript; a case
 * that must isolate a non-prompt refusal passes a smaller estimate.
 */
async function reserveBudget(
  client: SupabaseClient<Database>,
  actorId: string,
  orgId: string,
  limit: number,
  promptTokens = 8_192,
): Promise<{ data: { reservation_id: string; reserved: number }[] | null; error: unknown }> {
  const result = await client.rpc('reserve_ai_budget', {
    p_actor: actorId,
    p_org_id: orgId,
    p_livemode: false,
    p_limit: limit,
    p_prompt_tokens: promptTokens,
  });
  return { data: result.data ?? null, error: result.error };
}

function settleBudget(
  client: SupabaseClient<Database>,
  actorId: string,
  reservationId: string,
  inputTokens: number,
  outputTokens: number,
) {
  return client.rpc('settle_ai_budget', {
    p_actor: actorId,
    p_reservation_id: reservationId,
    p_input_tokens: inputTokens,
    p_output_tokens: outputTokens,
  });
}

async function poolGate(
  client: SupabaseClient<Database>,
  orgId: string,
): Promise<{ used: number; daily_limit: number } | undefined> {
  const { data, error } = await client.rpc('seat_pool_token_usage', {
    p_org_id: orgId,
    p_livemode: false,
  });
  expect(error).toBeNull();
  return data?.[0];
}

/** A fresh organization with its role set, for the licence fixtures. */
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

async function signInAs(userEmail: string): Promise<SupabaseClient<Database>> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({ email: userEmail, password: PASSWORD });
  if (error) throw new Error(`signIn failed: ${error.message}`);
  return client;
}

/** A signed-in client's JWT claims, for a direct connection that still has a real actor. */
async function claimsOf(client: SupabaseClient<Database>): Promise<string> {
  const { data } = await client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('this case needs the signed-in session token');
  return Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8');
}

describe('reserve_ai_tokens', () => {
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `reserve-tokens-${tag}@dev.local`;
  const day = new Date().toISOString().slice(0, 10);

  let service: SupabaseClient<Database>;
  let session: SupabaseClient<Database>;
  let userId: string;
  let claims: string;

  async function signIn(): Promise<SupabaseClient<Database>> {
    const client = anonClient();
    const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
    if (error) throw new Error(`signIn failed: ${error.message}`);
    return client;
  }

  async function storedTotal(): Promise<number> {
    const { data, error } = await service
      .from('user_daily_activity')
      .select('ai_input_tokens, ai_output_tokens')
      .eq('user_id', userId)
      .eq('date', day)
      .maybeSingle();
    if (error) throw new Error(`activity read failed: ${error.message}`);
    if (!data) return 0;
    return data.ai_input_tokens + data.ai_output_tokens;
  }

  /** The day's review counters, read with the service role so RLS cannot hide them. */
  async function storedReviewCounters(): Promise<{
    reviews_count: number;
    reviews_correct: number;
  } | null> {
    const { data, error } = await service
      .from('user_daily_activity')
      .select('reviews_count, reviews_correct')
      .eq('user_id', userId)
      .eq('date', day)
      .maybeSingle();
    if (error) throw new Error(`activity read failed: ${error.message}`);
    return data ?? null;
  }

  async function clear(): Promise<void> {
    const { error } = await service
      .from('user_daily_activity')
      .delete()
      .eq('user_id', userId)
      .eq('date', day);
    if (error) throw new Error(`activity reset failed: ${error.message}`);
  }

  beforeAll(async () => {
    await installShippedRevokes();
    service = createServiceClient();

    const { data: created, error: userError } = await service.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name: 'reserve-tokens', account_type: 'student' },
    });
    if (userError) throw new Error(`createUser failed: ${userError.message}`);
    userId = created.user.id;

    session = await signIn();
    claims = await claimsOf(session);
  });

  afterAll(async () => {
    if (userId) {
      await service.from('user_daily_activity').delete().eq('user_id', userId);
      await service.from('flashcard_practice').delete().eq('user_id', userId);
      await service.auth.admin.deleteUser(userId).catch(() => {});
    }
  });

  it('records both increments under a concurrent burst: no lost update, exactly one reports the ceiling', async () => {
    await clear();

    // Two overlapping transactions are required: the second must reach its
    // write while the first's row is still uncommitted, exactly the window the
    // old read-modify-write lost. PostgREST may serve one client's requests on
    // one connection, so the overlap is driven on two direct connections that
    // take `service_role` and name the same actor, never a mocked id (R41).
    const dbA = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    const dbB = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    const dbWatch = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      const pidRows = await dbB<Array<{ pid: number }>>`select pg_backend_pid() as pid`;
      const secondPid = pidRows[0]?.pid;
      if (secondPid === undefined) throw new Error('dbB has no backend pid');

      async function beginReservation(
        db: postgres.Sql,
      ): Promise<Array<{ accepted: boolean; input_total: number; output_total: number }>> {
        await db.unsafe('begin');
        await db.unsafe('set local role service_role');
        return db<Array<{ accepted: boolean; input_total: number; output_total: number }>>`
          select accepted, input_total, output_total
          from public.reserve_ai_tokens(${userId}::uuid, null, 4, 4, 10)
        `;
      }

      // A inserts (8 tokens) and holds the row uncommitted.
      const first = await beginReservation(dbA);
      // B reads no row, then blocks on A's unique key.
      const secondPending = beginReservation(dbB);

      // Wait until B is actually waiting on the lock, observed from a third,
      // uninvolved connection (a pure SELECT). A fixed sleep would be a guess:
      // too short and A commits before B reaches the row, so the burst proves
      // nothing. Bounded so a broken wait can never hang the suite.
      const deadline = Date.now() + 10_000;
      for (;;) {
        const waiterRows = await dbWatch<Array<{ waitEventType: string | null }>>`
          select wait_event_type as "waitEventType"
          from pg_stat_activity
          where pid = ${secondPid}
        `;
        if (waiterRows[0]?.waitEventType === 'Lock') break;
        if (Date.now() > deadline) {
          throw new Error(`backend ${secondPid} never blocked on the activity row`);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      await dbA.unsafe('commit');
      const second = await secondPending;
      await dbB.unsafe('commit');

      // Both increments are stored (8 + 8); neither clobbered the other.
      expect(await storedTotal()).toBe(16);

      // Each call returned the totals it actually wrote: the first saw only its
      // own row, the second the committed 8 plus its own 8.
      expect(first[0]).toMatchObject({ accepted: true, input_total: 4, output_total: 4 });
      expect(second[0]).toMatchObject({ accepted: false, input_total: 8, output_total: 8 });
    } finally {
      await dbA.unsafe('rollback').catch(() => {});
      await dbB.unsafe('rollback').catch(() => {});
      await dbA.end();
      await dbB.end();
      await dbWatch.end();
    }
  });

  it('records a single reservation past the ceiling and reports it', async () => {
    await clear();

    const { data, error } = await service.rpc('reserve_ai_tokens', {
      p_actor: userId,
      p_org_id: null,
      p_input_tokens: 6,
      p_output_tokens: 6,
      p_limit: 10,
    });

    expect(error).toBeNull();
    expect(data?.[0]).toMatchObject({ accepted: false, input_total: 6, output_total: 6 });
    expect(await storedTotal()).toBe(12);
  });

  it('treats -1 as unlimited across two reservations', async () => {
    await clear();

    const first = await service.rpc('reserve_ai_tokens', {
      p_actor: userId,
      p_org_id: null,
      p_input_tokens: 50,
      p_output_tokens: 50,
      p_limit: -1,
    });
    const second = await service.rpc('reserve_ai_tokens', {
      p_actor: userId,
      p_org_id: null,
      p_input_tokens: 50,
      p_output_tokens: 50,
      p_limit: -1,
    });

    expect(first.error).toBeNull();
    expect(second.error).toBeNull();
    expect(first.data?.[0]).toMatchObject({ accepted: true, input_total: 50, output_total: 50 });
    expect(second.data?.[0]).toMatchObject({
      accepted: true,
      input_total: 100,
      output_total: 100,
    });
    expect(await storedTotal()).toBe(200);
  });

  it('never subtracts: negative counts leave the stored total unchanged', async () => {
    await clear();

    const seeded = await service.rpc('reserve_ai_tokens', {
      p_actor: userId,
      p_org_id: null,
      p_input_tokens: 5,
      p_output_tokens: 5,
      p_limit: -1,
    });
    expect(seeded.error).toBeNull();
    expect(await storedTotal()).toBe(10);

    // The reported attack: a signed-in caller posts negative counts with the
    // unlimited limit, which used to decrement its own counter through the RPC.
    const attack = await service.rpc('reserve_ai_tokens', {
      p_actor: userId,
      p_org_id: null,
      p_input_tokens: -1_000_000,
      p_output_tokens: -1_000_000,
      p_limit: -1,
    });

    expect(attack.error).toBeNull();
    expect(attack.data?.[0]).toMatchObject({ input_total: 5, output_total: 5 });
    expect(await storedTotal()).toBe(10);
  });

  it('refuses a client-side DELETE of the activity row (the counter is RPC-metered)', async () => {
    await clear();
    const { error: reserveError } = await service.rpc('reserve_ai_tokens', {
      p_actor: userId,
      p_org_id: null,
      p_input_tokens: 3,
      p_output_tokens: 4,
      p_limit: -1,
    });
    expect(reserveError).toBeNull();
    expect(await storedTotal()).toBe(7);

    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      // Control: the same connection really is `authenticated` with this
      // user's claims, so the refusal below is the DELETE grant and not a
      // missing actor.
      await sql.unsafe('begin');
      await sql.unsafe('set local role authenticated');
      await sql`select set_config('request.jwt.claims', ${claims}, true)`;

      const privilegeRows = await sql<Array<{ deletable: boolean }>>`
        select has_table_privilege('authenticated', 'public.user_daily_activity', 'DELETE')
               as deletable`;
      expect(privilegeRows[0]?.deletable).toBe(false);

      // Before the DELETE attempt: a failed statement aborts the transaction,
      // and this control proves the connection is not being refused for lack
      // of an actor.
      const actorRows = await sql<Array<{ uid: string | null }>>`select auth.uid()::text as uid`;
      expect(actorRows[0]?.uid).toBe(userId);

      await expect(
        sql`delete from public.user_daily_activity where user_id = ${userId}::uuid`,
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await sql.unsafe('rollback').catch(() => {});
      await sql.end();
    }

    expect(await storedTotal()).toBe(7);
  });

  it('raises when the ledger writer has no explicit actor', async () => {
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      // `service_role` holds EXECUTE, but the actor is not derived from a
      // session any more: a null `p_actor` must raise rather than write a NULL
      // actor's row (#1712 F2).
      await sql`set role service_role`;
      await expect(
        sql`select * from public.reserve_ai_tokens(null::uuid, null, 1, 1, 10)`,
      ).rejects.toThrow(/requires an explicit actor/);
    } finally {
      await sql.end();
    }
  });

  // #1482: the daily-stats triggers are definer functions, so the write grants
  // that used to be their permission are gone. These cases replay the shipped
  // bodies and revokes on the running stack, then prove both sides: a real
  // session cannot write the row, and the triggers still book.

  it('installs both stats triggers as definer functions that pin an empty search_path', async () => {
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      const rows = await sql<
        Array<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>
      >`
        select p.proname, p.prosecdef, p.proconfig
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('increment_reviews', 'increment_quizzes')
        order by p.proname
      `;

      expect(rows.map((row) => row.proname)).toEqual(['increment_quizzes', 'increment_reviews']);
      for (const row of rows) {
        expect(row.prosecdef, `${row.proname} must be security definer`).toBe(true);
        expect(row.proconfig ?? [], `${row.proname} must pin an empty search_path`).toContain(
          'search_path=""',
        );
      }
    } finally {
      await sql.end();
    }
  });

  it('refuses direct PostgREST writes to the activity row and keeps the read', async () => {
    await restoreThenRevokeActivityWrites();
    await clear();
    const { error: reserveError } = await service.rpc('reserve_ai_tokens', {
      p_actor: userId,
      p_org_id: null,
      p_input_tokens: 3,
      p_output_tokens: 4,
      p_limit: -1,
    });
    expect(reserveError).toBeNull();
    expect(await storedTotal()).toBe(7);

    // The reported attack: a signed-in user writes the day's row directly and
    // zeroes the meter without touching the RPC or the pre-stream gate. R41: the
    // requests carry a real access token, so this is the caller's own row under
    // the real grants, not a mocked `auth.uid()`.
    const updated = await session
      .from('user_daily_activity')
      .update({ ai_input_tokens: 0, ai_output_tokens: 0 })
      .eq('user_id', userId)
      .eq('date', day);
    expect(updated.error?.code).toBe('42501');

    const inserted = await session
      .from('user_daily_activity')
      .insert({ user_id: userId, date: day, ai_input_tokens: 0, ai_output_tokens: 0 });
    expect(inserted.error?.code).toBe('42501');

    // An upsert needs INSERT and UPDATE; both are refused, so the conflict path
    // cannot become a write either.
    const upserted = await session
      .from('user_daily_activity')
      .upsert({ user_id: userId, date: day, ai_input_tokens: 0, ai_output_tokens: 0 });
    expect(upserted.error?.code).toBe('42501');

    // A refused write is not a silent success: the stored meter did not move.
    expect(await storedTotal()).toBe(7);

    // The stats surfaces read this table on every page; the read must survive.
    const { data, error } = await session
      .from('user_daily_activity')
      .select('ai_input_tokens, ai_output_tokens')
      .eq('user_id', userId)
      .eq('date', day)
      .maybeSingle();
    expect(error).toBeNull();
    expect(data).toMatchObject({ ai_input_tokens: 3, ai_output_tokens: 4 });

    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      const privilegeRows = await sql<
        Array<{
          role: string;
          insertable: boolean;
          updatable: boolean;
          deletable: boolean;
          selectable: boolean;
        }>
      >`
        select r as role,
               has_table_privilege(r, 'public.user_daily_activity', 'INSERT') as insertable,
               has_table_privilege(r, 'public.user_daily_activity', 'UPDATE') as updatable,
               has_table_privilege(r, 'public.user_daily_activity', 'DELETE') as deletable,
               has_table_privilege(r, 'public.user_daily_activity', 'SELECT') as selectable
        from unnest(array['anon', 'authenticated', 'service_role']) as r
        order by r
      `;
      // The migration's closing guard asserts the same facts when `db reset`
      // replays it; this case pins them on the running stack, so a grant that
      // appears afterwards fails a named test. `anon` has no SELECT grant: the
      // stats surfaces run as `authenticated`.
      expect(privilegeRows).toEqual([
        {
          role: 'anon',
          insertable: false,
          updatable: false,
          deletable: false,
          selectable: false,
        },
        {
          role: 'authenticated',
          insertable: false,
          updatable: false,
          deletable: false,
          selectable: true,
        },
        {
          role: 'service_role',
          insertable: true,
          updatable: true,
          deletable: true,
          selectable: true,
        },
      ]);
    } finally {
      await sql.end();
    }
  });

  it('books a review through the definer trigger when a signed-in student practices', async () => {
    await clear();

    // The practice write comes from a real signed-in session, so the trigger
    // runs with `authenticated` as its caller. `beforeAll` replays the shipped
    // body and revokes, so this case cannot pass on a stack that still grants
    // INSERT/UPDATE: without `security definer` the trigger then needs that
    // INSERT and the practice insert fails 42501.
    const { error } = await session.from('flashcard_practice').insert({
      user_id: userId,
      was_correct: true,
      practiced_at: new Date().toISOString(),
    });
    expect(error).toBeNull();

    expect(await storedReviewCounters()).toMatchObject({
      reviews_count: 1,
      reviews_correct: 1,
    });
  });

  // ==========================================================
  // #1650: the licence bound. `reserve_ai_tokens` charges the pool in the same
  // call, and `seat_pool_token_usage` answers the pool's day to the gate.
  // ==========================================================
  describe('seat pool daily bound', () => {
    let db: postgres.Sql;
    let orgA: string;
    let orgB: string;
    let roleA: string;
    let roleB: string;
    let poolA: string;
    let poolB: string;
    let userB: string;
    let sessionB: SupabaseClient<Database>;

    const secondEmail = `reserve-pool-b-${Date.now()}@dev.local`;

    async function createSecondUser(): Promise<string> {
      const { data, error } = await service.auth.admin.createUser({
        email: secondEmail,
        password: PASSWORD,
        email_confirm: true,
        user_metadata: { name: 'reserve-pool-b', account_type: 'student' },
      });
      if (error) throw new Error(`createUser failed: ${error.message}`);
      return data.user.id;
    }

    /** The ledger row for the day, read on the owner connection (no client grant). */
    async function poolTokens(poolId: string): Promise<number> {
      const rows = await db<Array<{ tokens: number }>>`
        select tokens::int as tokens
        from public.seat_pool_daily_activity
        where pool_id = ${poolId} and date = ${day}
      `;
      return rows[0]?.tokens ?? 0;
    }

    async function userTotal(id: string): Promise<number> {
      const rows = await db<Array<{ total: number }>>`
        select (ai_input_tokens + ai_output_tokens)::int as total
        from public.user_daily_activity
        where user_id = ${id} and date = ${day}
      `;
      return rows[0]?.total ?? 0;
    }

    async function insertMirror(
      quantity: number,
      { livemode = false, generation = 0 }: { livemode?: boolean; generation?: number } = {},
    ): Promise<void> {
      // One customer per organization and mode is the table's rule, and the
      // subscription cascades from it.
      const existing = await db<Array<{ id: string }>>`
        select id from public.billing_customers
        where organization_id = ${orgA} and livemode = ${livemode}
      `;
      let customer = existing[0];
      if (!customer) {
        const created = await db<Array<{ id: string }>>`
          insert into public.billing_customers (organization_id, stripe_customer_id, livemode)
          values (${orgA}, ${`cus_pool_${livemode ? 'live' : 'test'}_${Date.now()}`}, ${livemode})
          returning id
        `;
        customer = created[0];
      }
      if (!customer) throw new Error('mirror customer insert returned no row');
      await db`
        insert into public.billing_subscriptions
          (stripe_subscription_id, billing_customer_id, organization_id, plan_key,
           price_id, status, livemode, licence_pool_id, quantity, snapshot_generation)
        values
          (${`sub_pool_${livemode ? 'live' : 'test'}_${Date.now()}`}, ${customer.id}, ${orgA},
           'ai_lite', 'price_ai_lite', 'active', ${livemode}, ${poolA}, ${quantity},
           ${generation})
      `;
    }

    /**
     * Every case starts from one 1-seat Lite pool in org A with A seated, B a
     * member without a seat, an empty ledger and an empty member row.
     */
    async function resetDay(): Promise<void> {
      await db`delete from public.ai_token_reservations
               where user_id in (${userId}, ${userB})
                  or pool_id in (${poolA}, ${poolB})`;
      await db`delete from public.seat_pool_daily_activity where pool_id in (${poolA}, ${poolB})`;
      await db`delete from public.user_daily_activity where user_id in (${userId}, ${userB}) and date = ${day}`;
      await db`delete from public.billing_customers where organization_id in (${orgA}, ${orgB})`;
      await db`delete from public.org_seat_assignments where organization_id = ${orgA}`;
      await db`update public.org_seat_pools set total = 1 where id in (${poolA}, ${poolB})`;
      await db`insert into public.org_seat_assignments (organization_id, pool_id, user_id)
               values (${orgA}, ${poolA}, ${userId})`;
      await db`update public.profiles set personal_plan_key = 'free' where id = ${userId}`;
    }

    beforeAll(async () => {
      db = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
      const suffix = `${Date.now()}`;
      orgA = await createOrg(service, `reserve-pool-a-${suffix}`);
      orgB = await createOrg(service, `reserve-pool-b-${suffix}`);
      roleA = await memberRoleId(service, orgA);
      roleB = await memberRoleId(service, orgB);
      userB = await createSecondUser();

      await seedOrgMembership({ organizationId: orgA, userId, orgRoleId: roleA });
      await seedOrgMembership({ organizationId: orgA, userId: userB, orgRoleId: roleA });
      await seedOrgMembership({ organizationId: orgB, userId: userB, orgRoleId: roleB });

      const { data: poolARow, error: poolAError } = await service
        .from('org_seat_pools')
        .insert({ organization_id: orgA, plan_key: 'ai_lite', total: 1 })
        .select('id')
        .single();
      if (poolAError) throw new Error(`pool A create failed: ${poolAError.message}`);
      poolA = poolARow.id;

      const { data: poolBRow, error: poolBError } = await service
        .from('org_seat_pools')
        .insert({ organization_id: orgB, plan_key: 'ai_lite', total: 1 })
        .select('id')
        .single();
      if (poolBError) throw new Error(`pool B create failed: ${poolBError.message}`);
      poolB = poolBRow.id;

      // B holds a seat in org B too, so a reservation that drops the caller
      // filter would reach another member's licence instead of answering no
      // pool. A is not a member of org B, which is the case the test names.
      const { error: seatBError } = await service
        .from('org_seat_assignments')
        .insert({ organization_id: orgB, pool_id: poolB, user_id: userB });
      if (seatBError) throw new Error(`org B seat failed: ${seatBError.message}`);

      sessionB = await signInAs(secondEmail);
    });

    afterAll(async () => {
      await db.end();
      if (orgA) await cleanupOrganizationDeep(orgA).catch(() => {});
      if (orgB) await cleanupOrganizationDeep(orgB).catch(() => {});
      if (userB) await service.auth.admin.deleteUser(userB).catch(() => {});
    });

    // The reservation writes the member row and the pool row in one call.
    it('writes the member row and the pool row in one call, charging the increment', async () => {
      await resetDay();

      const { data, error } = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgA,
        p_input_tokens: 30,
        p_output_tokens: 12,
        p_limit: 100_000,
      });

      expect(error).toBeNull();
      expect(data?.[0]).toMatchObject({ accepted: true, input_total: 30, output_total: 12 });
      expect(await userTotal(userId)).toBe(42);
      expect(await poolTokens(poolA)).toBe(42);
    });

    it('writes no pool row for a member with no seat', async () => {
      await resetDay();

      const { error } = await service.rpc('reserve_ai_tokens', {
        p_actor: userB,
        p_org_id: orgA,
        p_input_tokens: 7,
        p_output_tokens: 3,
        p_limit: 100_000,
      });

      expect(error).toBeNull();
      expect(await userTotal(userB)).toBe(10);
      expect(await poolTokens(poolA)).toBe(0);
    });

    it('writes no pool row for an org the caller does not belong to', async () => {
      await resetDay();

      // A holds a seat in org A and names org B: the membership proof must
      // reject the charge instead of reaching A's own licence.
      const { error } = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgB,
        p_input_tokens: 9,
        p_output_tokens: 0,
        p_limit: 100_000,
      });

      expect(error).toBeNull();
      expect(await userTotal(userId)).toBe(9);
      expect(await poolTokens(poolA)).toBe(0);
      expect(await poolTokens(poolB)).toBe(0);
    });

    // The #1650 leak: rotate members through one paid seat. The second member
    // starts with an empty row, but the licence is already spent. `getUsage` is
    // the read the chat route gates on, so this pins the real RPC and mapping,
    // not a comparison of the row with itself.
    it('reports the pool at its cap to the next member after a rotation', async () => {
      await resetDay();

      const spent = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgA,
        p_input_tokens: 60_000,
        p_output_tokens: 40_000,
        p_limit: 100_000,
      });
      expect(spent.error).toBeNull();
      expect(await poolTokens(poolA)).toBe(100_000);

      // A is unassigned and B takes the one seat.
      await db`delete from public.org_seat_assignments
               where organization_id = ${orgA} and user_id = ${userId}`;
      await db`insert into public.org_seat_assignments (organization_id, pool_id, user_id)
               values (${orgA}, ${poolA}, ${userB})`;

      // B's own row is empty, so the per-member gate would let another 100k
      // through. The licence aggregate is the bound.
      expect(await userTotal(userB)).toBe(0);

      const ctxB: RequestContext = {
        traceId: `pool-rotation-${Date.now()}`,
        userId: userB,
        accountType: AccountType.STUDENT,
        orgRoleId: roleA,
        activeOrgId: orgA,
        url: '/api/v1/ai/chat',
        method: 'POST',
        groupIds: [],
        permissionScopes: {},
      };
      vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(sessionB));
      try {
        const usage = await getUsage(ctxB, AI_TOKENS_LIMIT_KEY);

        expect(usage.current).toBeLessThan(usage.limit);
        const pool = usage.pool;
        expect(pool).not.toBeNull();
        if (!pool) return;
        expect(pool.poolId).toBe(poolA);
        expect(pool.used).toBeGreaterThanOrEqual(pool.dailyLimit);
      } finally {
        vi.mocked(supabaseModule.createClient).mockReset();
      }

      // The pre-stream gate writes nothing.
      expect(await poolTokens(poolA)).toBe(100_000);
    });

    // A member whose personal plan is larger must not drain the pool.
    it('charges the pool at most one tier quota for a member with a larger personal plan', async () => {
      await resetDay();
      await db`update public.profiles set personal_plan_key = 'pro' where id = ${userId}`;

      const first = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgA,
        p_input_tokens: 200_000,
        p_output_tokens: 0,
        p_limit: 500_000,
      });
      expect(first.error).toBeNull();
      expect(await userTotal(userId)).toBe(200_000);
      expect(await poolTokens(poolA)).toBe(100_000);

      const second = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgA,
        p_input_tokens: 50_000,
        p_output_tokens: 0,
        p_limit: 500_000,
      });
      expect(second.error).toBeNull();
      expect(await userTotal(userId)).toBe(250_000);
      expect(await poolTokens(poolA)).toBe(100_000);
    });

    it('never subtracts from the ledger with a negative increment', async () => {
      await resetDay();

      const seeded = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgA,
        p_input_tokens: 5_000,
        p_output_tokens: 0,
        p_limit: 100_000,
      });
      expect(seeded.error).toBeNull();
      expect(await poolTokens(poolA)).toBe(5_000);

      const attack = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgA,
        p_input_tokens: -1_000_000,
        p_output_tokens: -1_000_000,
        p_limit: 100_000,
      });
      expect(attack.error).toBeNull();
      expect(await poolTokens(poolA)).toBe(5_000);
    });

    // The pre-stream read: the caller's own licence, its day and its allowance.
    it('answers the caller pool with used tokens and seats × quota', async () => {
      await resetDay();
      await db`update public.org_seat_pools set total = 2 where id = ${poolA}`;

      const spent = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgA,
        p_input_tokens: 3_000,
        p_output_tokens: 2_000,
        p_limit: 200_000,
      });
      expect(spent.error).toBeNull();

      const gate = await session.rpc('seat_pool_token_usage', {
        p_org_id: orgA,
        p_livemode: false,
      });

      expect(gate.error).toBeNull();
      expect(gate.data).toEqual([{ pool_id: poolA, used: 5_000, daily_limit: 200_000 }]);
    });

    it('answers no row when the caller is not seated in that org', async () => {
      await resetDay();

      // B is a member of org A without a seat.
      const unseated = await sessionB.rpc('seat_pool_token_usage', {
        p_org_id: orgA,
        p_livemode: false,
      });
      expect(unseated.error).toBeNull();
      expect(unseated.data).toEqual([]);

      // A is seated in org A but is not a member of org B.
      const foreign = await session.rpc('seat_pool_token_usage', {
        p_org_id: orgB,
        p_livemode: false,
      });
      expect(foreign.error).toBeNull();
      expect(foreign.data).toEqual([]);
    });

    it('uses the provider quantity when it bills fewer seats than the pool total', async () => {
      await resetDay();
      await db`update public.org_seat_pools set total = 2 where id = ${poolA}`;
      await insertMirror(1);

      const gate = await session.rpc('seat_pool_token_usage', {
        p_org_id: orgA,
        p_livemode: false,
      });

      expect(gate.error).toBeNull();
      expect(gate.data?.[0]?.daily_limit).toBe(100_000);
    });

    // A test-mode row must never change a live allowance. The table holds one
    // active row per (organization, pool, mode); the read must pick its own.
    it('reads the mirror row for the requested billing mode', async () => {
      await resetDay();
      await db`update public.org_seat_pools set total = 2 where id = ${poolA}`;
      await insertMirror(2, { livemode: true, generation: 1 });
      // The test row is newer. Without the mode filter it would win the
      // generation order and halve the live allowance.
      await insertMirror(1, { livemode: false, generation: 9 });

      const live = await session.rpc('seat_pool_token_usage', {
        p_org_id: orgA,
        p_livemode: true,
      });
      expect(live.error).toBeNull();
      expect(live.data?.[0]?.daily_limit).toBe(200_000);

      const test = await session.rpc('seat_pool_token_usage', {
        p_org_id: orgA,
        p_livemode: false,
      });
      expect(test.error).toBeNull();
      expect(test.data?.[0]?.daily_limit).toBe(100_000);
    });

    // The write and the page use the JS UTC date. A session zone whose date is
    // guaranteed to differ from UTC must still read the UTC day.
    it('reads the ledger day in UTC whatever the session time zone is', async () => {
      await resetDay();
      await db`insert into public.seat_pool_daily_activity (pool_id, date, tokens)
               values (${poolA}, ${day}::date, 5000),
                      (${poolA}, ${day}::date - 1, 111),
                      (${poolA}, ${day}::date + 1, 222)`;

      const zone = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Etc/GMT+12';
      await db.unsafe('begin');
      try {
        await db.unsafe('set local role authenticated');
        await db`select set_config('request.jwt.claims', ${claims}, true)`;
        await db.unsafe(`set local time zone '${zone}'`);
        const rows = await db<Array<{ used: number }>>`
          select used::int as used
          from public.seat_pool_token_usage(${orgA}, false)
        `;
        expect(rows[0]?.used).toBe(5_000);
      } finally {
        await db.unsafe('rollback');
      }
    });

    it('answers a zero allowance when the paid seat count is zero', async () => {
      await resetDay();
      await db`update public.org_seat_pools set total = 2 where id = ${poolA}`;
      await insertMirror(0);

      const gate = await session.rpc('seat_pool_token_usage', {
        p_org_id: orgA,
        p_livemode: false,
      });

      expect(gate.error).toBeNull();
      expect(gate.data?.[0]?.daily_limit).toBe(0);
    });

    it('answers no row for a cancelled pool, whose seat is gone', async () => {
      await resetDay();
      await db`delete from public.org_seat_assignments
               where organization_id = ${orgA} and user_id = ${userId}`;
      await db`update public.org_seat_pools set total = 0 where id = ${poolA}`;

      const gate = await session.rpc('seat_pool_token_usage', {
        p_org_id: orgA,
        p_livemode: false,
      });

      expect(gate.error).toBeNull();
      expect(gate.data).toEqual([]);
    });

    // The seats page reads the ledger and the quota on the service client.
    it('reports tokensToday and the daily allowance on the pool list', async () => {
      await resetDay();
      await db`update public.org_seat_pools set total = 2 where id = ${poolA}`;

      const spent = await service.rpc('reserve_ai_tokens', {
        p_actor: userId,
        p_org_id: orgA,
        p_input_tokens: 4_000,
        p_output_tokens: 3_000,
        p_limit: 200_000,
      });
      expect(spent.error).toBeNull();

      const seats = new SeatService(() => Promise.resolve(service));
      const ctx: RequestContext = {
        traceId: `pool-list-${Date.now()}`,
        userId,
        accountType: AccountType.STUDENT,
        orgRoleId: roleA,
        activeOrgId: orgA,
        url: '/manage/seats',
        method: 'GET',
        groupIds: [],
        permissionScopes: {},
      };

      const listed = await seats.listPools(ctx);

      expect(listed.success).toBe(true);
      if (!listed.success) return;
      expect(listed.data.pools.find((pool) => pool.id === poolA)).toMatchObject({
        total: 2,
        quantity: 2,
        tokensToday: 7_000,
        dailyAllowance: 200_000,
      });
    });

    // ==========================================================
    // #1712: a bounded stream holds its budget before the model call and settles
    // the true usage after it. The hold lives in `ai_token_reservations`; the
    // ledgers keep settled usage.
    // ==========================================================
    describe('budget reservation', () => {
      it('holds the budget, adds it to the gate, and settles the true usage', async () => {
        await resetDay();

        const reservation = await reserveBudget(service, userId, orgA, 100_000);
        expect(reservation.error).toBeNull();
        const hold = heldRow(reservation, 'reservation');
        // 32 768, the per-request cap: the pool and the member both have room.
        expect(hold.reserved).toBe(32_768);
        expect((await poolGate(session, orgA))?.used).toBe(32_768);

        const settled = await settleBudget(
          service,
          userId,
          reservationIdOf(reservation),
          20_000,
          10_000,
        );
        expect(settled.error).toBeNull();
        expect(settled.data?.[0]).toMatchObject({
          input_total: 20_000,
          output_total: 10_000,
          reserved: 32_768,
          overrun: 0,
        });

        // The hold paid for 32 768; the ledger carries the true 30 000.
        expect(await userTotal(userId)).toBe(30_000);
        expect(await poolTokens(poolA)).toBe(30_000);
        expect((await poolGate(session, orgA))?.used).toBe(30_000);
      });

      it('serializes two concurrent reserves and never passes the allowance', async () => {
        await resetDay();
        // Two different members of one 2-seat pool: their member-day locks are
        // distinct, so only the pool-day lock can serialize the two reserves.
        await db`update public.org_seat_pools set total = 2 where id = ${poolA}`;
        // The reserve is service-role only (#1712), so the two transactions take
        // that role and name their own member as the actor.
        await db`insert into public.org_seat_assignments (organization_id, pool_id, user_id)
                 values (${orgA}, ${poolA}, ${userB})`;
        await db`insert into public.seat_pool_daily_activity (pool_id, date, tokens)
                 values (${poolA}, ${day}::date, 155000)
                 on conflict (pool_id, date) do update set tokens = 155000`;

        const dbA = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
        const dbB = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
        const dbWatch = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
        try {
          const pidRows = await dbB<Array<{ pid: number }>>`select pg_backend_pid() as pid`;
          const secondPid = pidRows[0]?.pid;
          if (secondPid === undefined) throw new Error('dbB has no backend pid');

          async function beginReserve(connection: postgres.Sql, actor: string) {
            await connection.unsafe('begin');
            await connection.unsafe('set local role service_role');
            return connection<Array<{ reservation_id: string; reserved: number }>>`
              select reservation_id, reserved::int as reserved
              from public.reserve_ai_budget(${actor}::uuid, ${orgA}::uuid, false, 200000, 8192)
            `;
          }

          // A holds 32 768 of the remaining 40 000, uncommitted.
          const first = await beginReserve(dbA, userId);
          // B is a different member, so it passes the member-day lock and can
          // only block on the pool-day lock.
          const secondPending = beginReserve(dbB, userB);

          // The wait must be the pool-day advisory lock, not the member-day one:
          // a shared member lock would serialize the two and hide a missing pool
          // lock. `pg_locks` splits the 64-bit advisory key into classid (high 32
          // bits) and objid (low 32 bits), with objsubid 1. The budget stays
          // under the suite's 5 s per-test timeout, so a missing lock fails this
          // assertion instead of timing the test out.
          const deadline = Date.now() + 3_000;
          for (;;) {
            const waiterRows = await dbWatch<Array<{ objid: string }>>`
              select locks.objid::bigint::text as objid
              from pg_locks as locks
              where locks.pid = ${secondPid}
                and locks.locktype = 'advisory'
                and locks.objsubid = 1
                and not locks.granted
                and locks.objid::bigint = (
                  hashtextextended(
                    'ai_budget_pool:' || ${poolA}::text || ':' || (${day}::date)::text,
                    0
                  ) & 4294967295
                )
            `;
            if (waiterRows.length > 0) break;
            if (Date.now() > deadline) {
              throw new Error(`backend ${secondPid} never blocked on the pool-day budget lock`);
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
          }

          await dbA.unsafe('commit');
          const second = await secondPending;
          await dbB.unsafe('commit');

          expect(first[0]?.reserved).toBe(32_768);
          // The second reads the committed hold and holds only the remainder,
          // which still pays for the prompt plus the output floor.
          expect(second[0]?.reserved).toBe(12_232);

          const holds = await db<Array<{ held: number }>>`
            select coalesce(sum(reserved), 0)::int as held
            from public.ai_token_reservations
            where pool_id = ${poolA} and day = ${day}::date and expires_at > now()
          `;
          expect(holds[0]?.held).toBe(45_000);
          // 155 000 charged + 45 000 held is the day's 200 000, never more.
          expect((await poolGate(session, orgA))?.used).toBe(200_000);

          // Nothing is left: the next reserve is refused with zero rows.
          const third = await reserveBudget(service, userId, orgA, 200_000);
          expect(third.error).toBeNull();
          expect(third.data).toEqual([]);
        } finally {
          await dbA.unsafe('rollback').catch(() => {});
          await dbB.unsafe('rollback').catch(() => {});
          await dbA.end();
          await dbB.end();
          await dbWatch.end();
        }
      });

      it('is idempotent: a second settle matches no hold and charges nothing', async () => {
        await resetDay();

        const reservation = await reserveBudget(service, userId, orgA, 100_000);
        const hold = heldRow(reservation, 'reservation');
        const settled = await settleBudget(
          service,
          userId,
          reservationIdOf(reservation),
          20_000,
          10_000,
        );
        expect(settled.error).toBeNull();
        expect(await poolTokens(poolA)).toBe(30_000);

        const again = await settleBudget(
          service,
          userId,
          reservationIdOf(reservation),
          20_000,
          10_000,
        );
        expect(again.error).toBeNull();
        expect(again.data).toEqual([]);
        expect(hold.reserved).toBe(32_768);
        expect(await poolTokens(poolA)).toBe(30_000);
        expect(await userTotal(userId)).toBe(30_000);
      });

      it("charges nothing when another user settles someone else's reservation", async () => {
        await resetDay();

        const reservation = await reserveBudget(service, userId, orgA, 100_000);
        const reservationId = reservationIdOf(reservation);

        const foreign = await settleBudget(service, userB, reservationId, 10_000, 5_000);
        expect(foreign.error).toBeNull();
        expect(foreign.data).toEqual([]);
        expect(await poolTokens(poolA)).toBe(0);
        expect(await userTotal(userB)).toBe(0);

        // The owner's hold survives the foreign attempt and still settles.
        const settled = await settleBudget(service, userId, reservationId, 10_000, 5_000);
        expect(settled.error).toBeNull();
        expect(await poolTokens(poolA)).toBe(15_000);
      });

      it('ignores a hold past its TTL and does not block the day', async () => {
        await resetDay();
        await db`insert into public.ai_token_reservations
                   (user_id, organization_id, pool_id, day, reserved, expires_at)
                 values (${userId}, ${orgA}, ${poolA}, ${day}::date, 100000,
                         now() - interval '1 minute')`;

        // The stale hold is invisible to the gate and to the next reserve.
        expect((await poolGate(session, orgA))?.used).toBe(0);
        const reservation = await reserveBudget(service, userId, orgA, 100_000);
        expect(reservation.error).toBeNull();
        expect(heldRow(reservation, 'reservation').reserved).toBe(32_768);

        // The settle clears the stale row of this user.
        const settled = await settleBudget(
          service,
          userId,
          reservationIdOf(reservation),
          1_000,
          500,
        );
        expect(settled.error).toBeNull();
        const stale = await db<Array<{ count: number }>>`
          select count(*)::int as count
          from public.ai_token_reservations
          where user_id = ${userId} and expires_at <= now()
        `;
        expect(stale[0]?.count).toBe(0);
      });

      it('clamps an overrun at the hold and reports it', async () => {
        await resetDay();

        const reservation = await reserveBudget(service, userId, orgA, 100_000);
        expect(heldRow(reservation, 'reservation').reserved).toBe(32_768);

        const settled = await settleBudget(
          service,
          userId,
          reservationIdOf(reservation),
          30_000,
          20_000,
        );
        expect(settled.error).toBeNull();
        expect(settled.data?.[0]).toMatchObject({
          input_total: 30_000,
          output_total: 2_768,
          reserved: 32_768,
          overrun: 17_232,
        });
        // The licence's day stays hard: the charge stops at the hold.
        expect(await poolTokens(poolA)).toBe(32_768);
        expect(await userTotal(userId)).toBe(32_768);
        expect(await poolTokens(poolA)).toBeLessThanOrEqual(100_000);
      });

      it('refuses a member under their own quota when the pool is held out', async () => {
        await resetDay();
        await db`update public.profiles set personal_plan_key = 'pro' where id = ${userId}`;
        // Another member's live hold covers the whole Lite day. A's own row is
        // empty and a Pro plan leaves 250 000 for this member, so only the
        // licence term can refuse.
        await db`insert into public.ai_token_reservations
                   (user_id, organization_id, pool_id, day, reserved, expires_at)
                 values (${userB}, ${orgA}, ${poolA}, ${day}::date, 100000,
                         now() + interval '10 minutes')`;

        expect(await userTotal(userId)).toBe(0);
        expect((await poolGate(session, orgA))?.used).toBe(100_000);

        const reservation = await reserveBudget(service, userId, orgA, 250_000);
        expect(reservation.error).toBeNull();
        expect(reservation.data).toEqual([]);
        // A refused reservation writes no ledger row.
        expect(await poolTokens(poolA)).toBe(0);
        expect(await userTotal(userId)).toBe(0);
      });

      it('holds and settles a member-only budget when the caller has no seat', async () => {
        await resetDay();

        // B is a member of org A with no seat: no pool, only the member bound.
        const reservation = await reserveBudget(service, userB, orgA, 10_000);
        expect(reservation.error).toBeNull();
        expect(reservation.data?.[0]).toMatchObject({ reserved: 10_000 });

        const settled = await settleBudget(
          service,
          userB,
          reservationIdOf(reservation),
          3_000,
          1_000,
        );
        expect(settled.error).toBeNull();
        expect(await userTotal(userB)).toBe(4_000);
        expect(await poolTokens(poolA)).toBe(0);
      });

      it('reports the hold in the seats page tokensToday', async () => {
        await resetDay();

        const reservation = await reserveBudget(service, userId, orgA, 100_000);
        expect(heldRow(reservation, 'reservation').reserved).toBe(32_768);

        const seats = new SeatService(() => Promise.resolve(service));
        const ctx: RequestContext = {
          traceId: `pool-hold-list-${Date.now()}`,
          userId,
          accountType: AccountType.STUDENT,
          orgRoleId: roleA,
          activeOrgId: orgA,
          url: '/manage/seats',
          method: 'GET',
          groupIds: [],
          permissionScopes: {},
        };

        const listed = await seats.listPools(ctx);
        expect(listed.success).toBe(true);
        if (!listed.success) return;
        expect(listed.data.pools.find((pool) => pool.id === poolA)).toMatchObject({
          tokensToday: 32_768,
          dailyAllowance: 100_000,
        });
      });

      it('grants no client read of the holds and no execute of the allowance helper', async () => {
        const direct = await session.from('ai_token_reservations').select('id').limit(1);
        expect(direct.error?.code).toBe('42501');

        const helper = await session.rpc('ai_budget_allowance', {
          p_actor: userId,
          p_org_id: orgA,
          p_livemode: false,
        });
        expect(helper.error?.code).toBe('42501');

        // The seats page reads the holds on the service client.
        const adminRead = await service.from('ai_token_reservations').select('id').limit(1);
        expect(adminRead.error).toBeNull();
      });

      it('refuses a signed-in user a direct reserve and settle: service-role only (#1712)', async () => {
        await resetDay();

        // The route's rate limiter does not apply to a direct PostgREST call, so
        // the grant is the boundary. A seated member with a live pool day must
        // get `42501`, not a hold it can park for 15 minutes and renew.
        const clientReserve = await session.rpc('reserve_ai_budget', {
          p_actor: userId,
          p_org_id: orgA,
          p_livemode: false,
          p_limit: 100_000,
          p_prompt_tokens: 8_192,
        });
        expect(clientReserve.error?.code).toBe('42501');

        const clientSettle = await session.rpc('settle_ai_budget', {
          p_actor: userId,
          p_reservation_id: '00000000-0000-0000-0000-000000000000',
          p_input_tokens: 0,
          p_output_tokens: 0,
        });
        expect(clientSettle.error?.code).toBe('42501');

        // Nothing reached the table, and the pool's day is still free.
        const holds = await service
          .from('ai_token_reservations')
          .select('id')
          .eq('user_id', userId);
        expect(holds.error).toBeNull();
        expect(holds.data).toEqual([]);
        expect((await poolGate(session, orgA))?.used).toBe(0);
      });

      it('refuses a signed-in member the ledger writer and drops the day signature (#1712 F2)', async () => {
        await resetDay();

        // The reported attack: a seated member charges the shared pool for a day
        // it chooses, with no model call. The client grant is gone.
        const clientWrite = await session.rpc('reserve_ai_tokens', {
          p_actor: userId,
          p_org_id: orgA,
          p_input_tokens: 500_000,
          p_output_tokens: 0,
          p_limit: 100_000,
        });
        expect(clientWrite.error?.code).toBe('42501');

        // The `(date, …)` signature no longer resolves, even for a role that may
        // execute the actor form: a caller cannot name a past or future day.
        const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
        try {
          await expect(
            sql`select * from public.reserve_ai_tokens(${day}::date, ${orgA}::uuid, 1, 1, 10)`,
          ).rejects.toThrow(/does not exist/i);
        } finally {
          await sql.end();
        }

        // The refusal wrote no ledger row and the licence's day did not move.
        expect(await userTotal(userId)).toBe(0);
        expect(await poolTokens(poolA)).toBe(0);
      });

      it('refuses the 300 051-character estimate above the cap with the prompt refusal (#1712 F3)', async () => {
        await resetDay();

        // The attack prompt: 300 051 ASCII characters estimate 8 192 + ceil(300 051 / 4)
        // = 83 205, above the 32 768 cap, so no hold can bound the request.
        const oversized = await reserveBudget(service, userId, orgA, 100_000, 83_205);
        // The cap is not a spent budget: the caller can shorten the message, so
        // the refusal is the prompt error the route maps to 422, not zero rows.
        expect(oversized.error?.code).toBe('P0002');
        expect(oversized.data).toBeNull();
        expect(await poolTokens(poolA)).toBe(0);
        expect(await userTotal(userId)).toBe(0);
        expect((await poolGate(session, orgA))?.used).toBe(0);

        // A short prompt still holds the cap: the term refuses only a hold that
        // cannot pay for the prompt.
        const normal = await reserveBudget(service, userId, orgA, 100_000, 8_193);
        expect(normal.error).toBeNull();
        expect(heldRow(normal, 'reservation').reserved).toBe(32_768);
      });

      it('refuses a prompt above the remaining budget with the prompt refusal, not zero rows (#1712 F3)', async () => {
        await resetDay();
        // A 1-seat Lite day with 5 000 left. A 4 000-character prompt (a 9 192
        // estimate) fits the cap but not the day: the reserve must say the
        // prompt does not fit, because the user can shorten it.
        await db`insert into public.seat_pool_daily_activity (pool_id, date, tokens)
                 values (${poolA}, ${day}::date, 95000)`;

        const refused = await reserveBudget(service, userId, orgA, 100_000, 9_192);
        expect(refused.error?.code).toBe('P0002');
        expect(refused.data).toBeNull();
        // A refused reservation writes no hold and no ledger row.
        const holds = await db<Array<{ count: number }>>`
          select count(*)::int as count
          from public.ai_token_reservations
          where user_id = ${userId} and day = ${day}::date
        `;
        expect(holds[0]?.count).toBe(0);
        expect(await poolTokens(poolA)).toBe(95_000);
        expect(await userTotal(userId)).toBe(0);
        expect((await poolGate(session, orgA))?.used).toBe(95_000);

        // A spent day is a different answer: a short prompt with nothing left is
        // refused with zero rows, which the route maps to 429. Shortening the
        // message would not help, so it must not borrow the prompt refusal.
        await resetDay();
        await db`insert into public.seat_pool_daily_activity (pool_id, date, tokens)
                 values (${poolA}, ${day}::date, 100000)`;

        const spent = await reserveBudget(service, userId, orgA, 100_000, 8_192);
        expect(spent.error).toBeNull();
        expect(spent.data).toEqual([]);
        expect(await poolTokens(poolA)).toBe(100_000);
        expect(await userTotal(userId)).toBe(0);
      });

      it('caps a member at three open holds and refuses the fourth', async () => {
        await resetDay();

        // The prompt estimate is 0 here so the hold cap, not the prompt term,
        // is the only refusal on the fourth call.
        for (let index = 0; index < 3; index += 1) {
          const held = await reserveBudget(service, userId, orgA, 100_000, 0);
          expect(held.error).toBeNull();
          expect(heldRow(held, 'reservation').reserved).toBe(32_768);
        }

        // 98 304 of the 100 000 Lite day is held. The remainder (1 696) is above
        // the minimum, so only the hold cap can refuse this one.
        const fourth = await reserveBudget(service, userId, orgA, 100_000, 0);
        expect(fourth.error).toBeNull();
        expect(fourth.data).toEqual([]);
        expect(await poolTokens(poolA)).toBe(0);

        const holds = await db<Array<{ count: number }>>`
          select count(*)::int as count
          from public.ai_token_reservations
          where user_id = ${userId} and day = ${day}::date and expires_at > now()
        `;
        expect(holds[0]?.count).toBe(3);
      });

      it('refuses a remainder below the 1 024-token minimum', async () => {
        await resetDay();
        await db`insert into public.seat_pool_daily_activity (pool_id, date, tokens)
                 values (${poolA}, ${day}::date, 99500)`;

        // 500 is left on the licence: a hold that small would only be truncated
        // to the 256-token floor, so the answer is a refusal with no row. The
        // prompt estimate is 0 here so the 1 024 minimum is the only refusal.
        const reservation = await reserveBudget(service, userId, orgA, 100_000, 0);
        expect(reservation.error).toBeNull();
        expect(reservation.data).toEqual([]);
        expect(await poolTokens(poolA)).toBe(99_500);
      });

      it('raises when the reserve has no explicit actor', async () => {
        const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
        try {
          // `service_role` holds EXECUTE, but the actor is not derived from a
          // session any more: a null `p_actor` must raise, never write a NULL
          // actor's hold.
          await sql`set role service_role`;
          await expect(
            sql`select * from public.reserve_ai_budget(null::uuid, ${orgA}::uuid, false, 1000, 8192)`,
          ).rejects.toThrow(/requires an explicit actor/);
        } finally {
          await sql.end();
        }
      });
    });
  });
});
