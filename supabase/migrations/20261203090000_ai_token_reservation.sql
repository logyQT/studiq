-- ==========================================================
-- #1712: reserve a seat licence's daily budget before a stream.
--
-- #1650 bounds a seat licence's day at `seats × tier quota`, but the gate runs
-- **before** the stream and the ledger is written **after** it. A member
-- accepted just under the cap can then charge their own remaining quota, so N
-- members starting together reach about `2N × quota`.
--
-- The fix separates a **hold** from a **charge**:
--
--   * `ai_token_reservations` holds one row per stream. A stream reserves its
--     budget before the model call and settles the true usage after it; the
--     unused part is released by the settle. The row expires after 15 minutes,
--     so a crashed stream cannot block the day: every read and reserve filters
--     `expires_at > now()`.
--   * `ai_budget_allowance` is the one derivation of the pool, its tier quota
--     and `least(total, billed quantity) × quota`. The pre-stream read and the
--     reserve both call it, so the gate and the hold cannot drift.
--   * `reserve_ai_budget` is the hold: it takes advisory locks on the member's
--     day and then the pool's day, derives the pool, quota and allowance from
--     the explicit `p_actor`, and holds the least of the member's remaining, the
--     pool's remaining, the member's per-pool capacity and the 32 768-token
--     per-request cap. It returns **zero rows** when nothing can be reserved, at
--     3 open holds for the day, and below a 1 024-token remainder; the chat
--     route maps that to `USAGE_LIMIT_EXCEEDED` and writes no ledger row.
--   * `settle_ai_budget` deletes the hold with `id = ... and user_id = p_actor
--     returning ...` (a double settle or a foreign id matches no row and charges
--     nothing), charges the clamped `input + output` to the member row and the
--     pool's ledger for the reservation's own day, and returns the overrun.
--   * Both are `service_role` only. A signed-in client cannot call them: the
--     route's rate limiter does not reach a direct PostgREST call, so the grant
--     is the boundary that stops a member parking the pool's day.
--   * `seat_pool_token_usage` keeps its two-argument signature and adds the
--     open holds to `used`, so the pre-stream gate counts in-flight streams.
--
-- `reserve_ai_tokens` keeps its five-argument contract and stays the only
-- public charge writer. The ledgers keep settled usage: a hold is not a charge,
-- there is no refund path and no negative ledger.
-- ==========================================================

-- ==========================================================
-- 1. The hold table. One row per stream, keyed by a server-generated uuid:
--    the conversation id is client-controlled and reused on a retry.
--
--    `reserved > 0` is a paid fact: a zero hold is not a state the product can
--    have, and the reserve answers zero rows instead of writing one.
-- ==========================================================
create table if not exists public.ai_token_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete cascade,
  pool_id uuid references public.org_seat_pools(id) on delete cascade,
  day date not null,
  reserved bigint not null check (reserved > 0),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

comment on table public.ai_token_reservations is
  'A stream''s hold on a member''s or a seat licence''s daily AI budget. One row '
  'per stream, written by reserve_ai_budget and deleted by settle_ai_budget; '
  'rows past expires_at are ignored by every read and reserve. Not a ledger.';

-- The pool-day lookup is the gate's and the reserve's hot path; the member-day
-- index answers the member bound, the stale delete and the open-hold count, so
-- `expires_at` comes last and the TTL filter is read from the index.
create index if not exists ai_token_reservations_pool_day_expiry_idx
  on public.ai_token_reservations (pool_id, day, expires_at);
create index if not exists ai_token_reservations_user_day_idx
  on public.ai_token_reservations (user_id, day, expires_at);

-- ==========================================================
-- 2. No client role touches the holds. `service_role` reads them for the seats
--    page; the definer functions write them. RLS is enabled with no policy, so
--    a future grant still cannot open a client write.
-- ==========================================================
revoke all on public.ai_token_reservations from public;
revoke all on public.ai_token_reservations from anon;
revoke all on public.ai_token_reservations from authenticated;
revoke all on public.ai_token_reservations from service_role;
grant select on public.ai_token_reservations to service_role;

alter table public.ai_token_reservations enable row level security;

-- ==========================================================
-- 3. The hardened signatures replace the client-callable ones. A new argument
--    list creates an overload, not a replacement: the old body would keep its
--    `authenticated` grant and stay callable. It is dropped here, never left
--    beside the new one.
-- ==========================================================
drop function if exists public.ai_budget_allowance(uuid, boolean);
drop function if exists public.reserve_ai_budget(uuid, boolean, integer);
drop function if exists public.settle_ai_budget(uuid, integer, integer);

-- ==========================================================
-- 4. The allowance: the pool, its tier quota and the day's paid bound.
--
--    Moved out of `seat_pool_token_usage` so the gate and the reserve read one
--    derivation. The actor is the explicit `p_actor`; a caller who is not
--    seated in `p_org_id` gets zero rows. No role executes it: its two callers
--    are the definer functions below.
-- ==========================================================
create or replace function public.ai_budget_allowance(
  p_actor uuid,
  p_org_id uuid,
  p_livemode boolean
)
returns table (pool_id uuid, quota integer, daily_limit bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pool_id uuid;
  v_plan_key text;
  v_total integer;
  v_quota integer;
  v_seats integer;
begin
  if p_actor is null then
    raise exception 'ai_budget_allowance requires an explicit actor'
      using errcode = '28000';
  end if;
  if p_org_id is null then
    return;
  end if;

  select pool.id, pool.plan_key, pool.total
    into v_pool_id, v_plan_key, v_total
  from public.org_members as member
  join public.org_seat_assignments as seat
    on seat.organization_id = member.organization_id
   and seat.user_id = member.user_id
  join public.org_seat_pools as pool
    on pool.id = seat.pool_id
   and pool.organization_id = member.organization_id
  where member.organization_id = p_org_id
    and member.user_id = p_actor
  limit 1;

  if v_pool_id is null then
    return;
  end if;

  -- A licence plan carries one quota row; a missing row is 0 (no tokens).
  v_quota := coalesce(
    (
      select licence_limit.limit_value
      from public.plan_limits as licence_limit
      where licence_limit.plan_key = v_plan_key
        and licence_limit.limit_key = 'max_ai_tokens_per_day'
    ),
    0
  );

  if v_quota = -1 then
    daily_limit := -1;
  else
    -- What the org pays: the provider's quantity for this mode when it bills
    -- fewer seats than the product's total, else the total. A pending reduction
    -- keeps the higher paid count until the boundary, which is what the org is
    -- charged.
    v_seats := least(
      v_total,
      coalesce(
        (
          select billed.quantity
          from public.billing_subscriptions as billed
          where billed.licence_pool_id = v_pool_id
            and billed.livemode = p_livemode
            and billed.status in ('active', 'trialing', 'past_due')
          order by billed.snapshot_generation desc
          limit 1
        ),
        v_total
      )
    );
    daily_limit := v_seats::bigint * v_quota;
  end if;

  pool_id := v_pool_id;
  quota := v_quota;
  return next;
end;
$$;

revoke all on function public.ai_budget_allowance(uuid, uuid, boolean) from public;
revoke all on function public.ai_budget_allowance(uuid, uuid, boolean) from anon;
revoke all on function public.ai_budget_allowance(uuid, uuid, boolean) from authenticated;
revoke all on function public.ai_budget_allowance(uuid, uuid, boolean) from service_role;

-- ==========================================================
-- 5. The hold.
--
-- `p_actor` is the authenticated user the route passes; the member, the seat
-- and the day are derived from it, never from a client argument.
--
-- `p_limit` is the resolved per-member limit from `getEffectiveLimit` (the
-- resolver composition is not reproducible in SQL); the pool, quota, capacity
-- and cap still come from the database, so a caller can raise only its own
-- member bound, up to the pool and cap bounds.
--
-- The advisory locks serialize two reserves for one member-day and then one
-- pool-day. The member lock is taken first and the pool lock second, and the
-- settle below takes the same order, so there is no cycle. Two reserves for one
-- pool serialize on the pool lock: the second reads the first hold and reserves
-- only the remainder.
-- ==========================================================
create or replace function public.reserve_ai_budget(
  p_actor uuid,
  p_org_id uuid,
  p_livemode boolean,
  p_limit integer
)
returns table (reservation_id uuid, reserved bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- 32 768 tokens is the most one stream can use: a 16 000-token output
  -- ceiling, an 8 192-token prompt reserve and margin. Without it one stream
  -- could hold the whole pool day and starve the other seats. The number lives
  -- here only; the TypeScript clamp uses the returned reservation.
  v_cap constant bigint := 32768;
  -- Three open holds per member per day: a client that could create many small
  -- holds would amplify writes and pay a slow sum() on every read of the day.
  v_open_hold_cap constant integer := 3;
  -- A remainder under this is a refusal, not a 256-token answer the clamp would
  -- truncate anyway.
  v_min constant bigint := 1024;
  v_day date := (now() at time zone 'utc')::date;
  v_limit integer := coalesce(p_limit, 0);
  v_pool_id uuid;
  v_quota integer;
  v_daily_limit bigint;
  v_pool_used bigint;
  v_pool_held bigint;
  v_member_used bigint;
  v_member_held bigint;
  v_member_pool_held bigint;
  v_open_holds integer;
  v_reserved bigint;
  v_hold_id uuid;
begin
  if p_actor is null then
    raise exception 'reserve_ai_budget requires an explicit actor'
      using errcode = '28000';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('ai_budget_user:' || p_actor::text || ':' || v_day::text, 0)
  );

  -- Under the member-day lock, so two reserves for one member cannot both pass.
  select count(*)::integer
    into v_open_holds
  from public.ai_token_reservations as hold
  where hold.user_id = p_actor
    and hold.day = v_day
    and hold.expires_at > now();
  if v_open_holds >= v_open_hold_cap then
    return;
  end if;

  select allowance.pool_id, allowance.quota, allowance.daily_limit
    into v_pool_id, v_quota, v_daily_limit
  from public.ai_budget_allowance(p_actor, p_org_id, p_livemode) as allowance;

  if v_pool_id is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('ai_budget_pool:' || v_pool_id::text || ':' || v_day::text, 0)
    );
  end if;

  select coalesce(
    (
      select activity.ai_input_tokens + activity.ai_output_tokens
      from public.user_daily_activity as activity
      where activity.user_id = p_actor
        and activity.date = v_day
    ),
    0
  ) into v_member_used;

  select coalesce(sum(hold.reserved), 0)::bigint
    into v_member_held
  from public.ai_token_reservations as hold
  where hold.user_id = p_actor
    and hold.day = v_day
    and hold.expires_at > now();

  -- The per-request cap bounds one stream whatever the plan.
  v_reserved := v_cap;

  -- The member's own day. `-1` is unlimited and drops the term.
  if v_limit <> -1 then
    v_reserved := least(v_reserved, greatest(v_limit - v_member_used - v_member_held, 0));
  end if;

  if v_pool_id is not null then
    select coalesce(
      (
        select ledger.tokens
        from public.seat_pool_daily_activity as ledger
        where ledger.pool_id = v_pool_id
          and ledger.date = v_day
      ),
      0
    ) into v_pool_used;

    select coalesce(sum(hold.reserved), 0)::bigint
      into v_pool_held
    from public.ai_token_reservations as hold
    where hold.pool_id = v_pool_id
      and hold.day = v_day
      and hold.expires_at > now();

    -- The licence's own day: the ledger plus the holds in flight.
    if v_daily_limit <> -1 then
      v_reserved := least(
        v_reserved,
        greatest(v_daily_limit - v_pool_used - v_pool_held, 0)
      );
    end if;

    -- At most one tier quota per member per day on this pool: a larger personal
    -- plan cannot reserve more than the licence tier.
    if v_quota <> -1 then
      select coalesce(sum(hold.reserved), 0)::bigint
        into v_member_pool_held
      from public.ai_token_reservations as hold
      where hold.user_id = p_actor
        and hold.pool_id = v_pool_id
        and hold.day = v_day
        and hold.expires_at > now();

      v_reserved := least(
        v_reserved,
        greatest(v_quota - least(v_member_used, v_quota) - v_member_pool_held, 0)
      );
    end if;
  end if;

  -- Nothing useful to hold: the caller is refused without a ledger row. A
  -- remainder under the minimum is a refusal, not a tiny reservation.
  if v_reserved < v_min then
    return;
  end if;

  insert into public.ai_token_reservations
    (user_id, organization_id, pool_id, day, reserved, expires_at)
  values (
    p_actor,
    case when v_pool_id is null then null else p_org_id end,
    v_pool_id,
    v_day,
    v_reserved,
    now() + interval '15 minutes'
  )
  returning id into v_hold_id;

  reservation_id := v_hold_id;
  reserved := v_reserved;
  return next;
end;
$$;

revoke all on function public.reserve_ai_budget(uuid, uuid, boolean, integer) from public;
revoke all on function public.reserve_ai_budget(uuid, uuid, boolean, integer) from anon;
revoke all on function public.reserve_ai_budget(uuid, uuid, boolean, integer) from authenticated;
revoke all on function public.reserve_ai_budget(uuid, uuid, boolean, integer) from service_role;
grant execute on function public.reserve_ai_budget(uuid, uuid, boolean, integer) to service_role;

-- ==========================================================
-- 6. The settle.
--
-- The scoped delete is the idempotency: a second call, or another actor's id,
-- matches no row and charges nothing. The row is deleted before the advisory
-- locks, and the locks then follow the reserve's user-then-pool order.
--
-- The charge clamps at the reservation, so the licence's day stays hard even
-- when the provider reports more than the hold; the overrun is returned and
-- logged by the service. A zero charge (an abort before any token) writes no
-- ledger row.
-- ==========================================================
create or replace function public.settle_ai_budget(
  p_actor uuid,
  p_reservation_id uuid,
  p_input_tokens integer,
  p_output_tokens integer
)
returns table (input_total integer, output_total integer, reserved bigint, overrun bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_pool_id uuid;
  v_day date;
  v_reserved bigint;
  v_input integer := greatest(coalesce(p_input_tokens, 0), 0);
  v_output integer := greatest(coalesce(p_output_tokens, 0), 0);
  v_total bigint;
  v_charge bigint;
  v_input_charge integer;
  v_output_charge integer;
  v_previous_total integer;
  v_pool_charge bigint;
  v_quota integer;
begin
  if p_actor is null then
    raise exception 'settle_ai_budget requires an explicit actor'
      using errcode = '28000';
  end if;

  delete from public.ai_token_reservations as hold
  where hold.id = p_reservation_id
    and hold.user_id = p_actor
  returning hold.user_id, hold.pool_id, hold.day, hold.reserved
  into v_user_id, v_pool_id, v_day, v_reserved;

  -- A crashed stream leaves an inert row. The next settle by the same actor
  -- clears it; the TTL filter already keeps it out of every read.
  delete from public.ai_token_reservations as stale
  where stale.user_id = p_actor
    and stale.expires_at <= now();

  if v_user_id is null then
    return;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('ai_budget_user:' || p_actor::text || ':' || v_day::text, 0)
  );
  if v_pool_id is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('ai_budget_pool:' || v_pool_id::text || ':' || v_day::text, 0)
    );
  end if;

  v_total := v_input::bigint + v_output::bigint;
  v_charge := least(v_total, v_reserved);
  overrun := greatest(v_total - v_reserved, 0);
  reserved := v_reserved;

  -- The clamped charge is charged input first, then output, so the split is
  -- deterministic when the provider overran the hold.
  v_input_charge := least(v_input, v_charge)::integer;
  v_output_charge := least(v_output, v_charge - v_input_charge)::integer;

  if v_charge > 0 then
    insert into public.user_daily_activity as activity
      (user_id, date, ai_input_tokens, ai_output_tokens)
    values (p_actor, v_day, v_input_charge, v_output_charge)
    on conflict (user_id, date) do update
      set ai_input_tokens = activity.ai_input_tokens + excluded.ai_input_tokens,
          ai_output_tokens = activity.ai_output_tokens + excluded.ai_output_tokens
    returning activity.ai_input_tokens, activity.ai_output_tokens
    into input_total, output_total;

    if not found then
      raise exception 'settle_ai_budget wrote no row' using errcode = 'P0001';
    end if;
  else
    select coalesce(
      (
        select activity.ai_input_tokens
        from public.user_daily_activity as activity
        where activity.user_id = p_actor
          and activity.date = v_day
      ),
      0
    ), coalesce(
      (
        select activity.ai_output_tokens
        from public.user_daily_activity as activity
        where activity.user_id = p_actor
          and activity.date = v_day
      ),
      0
    )
    into input_total, output_total;
  end if;

  if v_pool_id is not null and v_charge > 0 then
    select coalesce(licence_limit.limit_value, 0)
      into v_quota
    from public.org_seat_pools as pool
    left join public.plan_limits as licence_limit
      on licence_limit.plan_key = pool.plan_key
     and licence_limit.limit_key = 'max_ai_tokens_per_day'
    where pool.id = v_pool_id;

    v_previous_total := input_total + output_total - v_input_charge - v_output_charge;

    -- The same rule as reserve_ai_tokens: at most one tier quota per member per
    -- day reaches this pool. A quota of 0 charges nothing.
    if v_quota = -1 then
      v_pool_charge := v_charge;
    else
      v_pool_charge := greatest(
        0,
        least(input_total + output_total, v_quota) - least(v_previous_total, v_quota)
      );
    end if;

    if v_pool_charge > 0 then
      insert into public.seat_pool_daily_activity as pool_activity (pool_id, date, tokens)
      values (v_pool_id, v_day, v_pool_charge)
      on conflict (pool_id, date) do update
        set tokens = pool_activity.tokens + excluded.tokens;
    end if;
  end if;

  return next;
end;
$$;

revoke all on function public.settle_ai_budget(uuid, uuid, integer, integer) from public;
revoke all on function public.settle_ai_budget(uuid, uuid, integer, integer) from anon;
revoke all on function public.settle_ai_budget(uuid, uuid, integer, integer) from authenticated;
revoke all on function public.settle_ai_budget(uuid, uuid, integer, integer) from service_role;
grant execute on function public.settle_ai_budget(uuid, uuid, integer, integer) to service_role;

-- ==========================================================
-- 7. The pre-stream read keeps its two-argument contract and now answers
--    `ledger + open holds`. That is the number the chat gate compares with
--    `daily_limit`, so in-flight streams count before the reserve runs. It is
--    the only client-callable function of the three: it reads the caller's own
--    licence and passes the authenticated actor to the helper.
-- ==========================================================
create or replace function public.seat_pool_token_usage(p_org_id uuid, p_livemode boolean)
returns table (pool_id uuid, used bigint, daily_limit bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_pool_id uuid;
  v_daily_limit bigint;
  v_ledger bigint;
  v_held bigint;
begin
  if v_actor is null or p_org_id is null then
    return;
  end if;

  select allowance.pool_id, allowance.daily_limit
    into v_pool_id, v_daily_limit
  from public.ai_budget_allowance(v_actor, p_org_id, p_livemode) as allowance;

  if v_pool_id is null then
    return;
  end if;

  -- The write and the page use the JS UTC date; the read must use the same day
  -- whatever the database's `TimeZone` is, or a non-UTC server reads yesterday.
  v_ledger := coalesce(
    (
      select ledger.tokens
      from public.seat_pool_daily_activity as ledger
      where ledger.pool_id = v_pool_id
        and ledger.date = (now() at time zone 'utc')::date
    ),
    0
  );
  v_held := coalesce(
    (
      select sum(hold.reserved)::bigint
      from public.ai_token_reservations as hold
      where hold.pool_id = v_pool_id
        and hold.day = (now() at time zone 'utc')::date
        and hold.expires_at > now()
    ),
    0
  );

  pool_id := v_pool_id;
  used := v_ledger + v_held;
  daily_limit := v_daily_limit;
  return next;
end;
$$;

revoke all on function public.seat_pool_token_usage(uuid, boolean) from public;
revoke all on function public.seat_pool_token_usage(uuid, boolean) from anon;
revoke all on function public.seat_pool_token_usage(uuid, boolean) from service_role;
grant execute on function public.seat_pool_token_usage(uuid, boolean) to authenticated;

-- ==========================================================
-- 8. Closing guard (R26): the table, the grants and the functions keep the
--    properties the service relies on. Behaviour lives in
--    `__tests__/integration/reserve-ai-tokens.test.ts`.
-- ==========================================================
do $$
declare
  v_columns integer;
  v_default text;
  v_pk text;
  v_rls boolean;
  v_policies integer;
  v_owner oid;
  v_public_grants integer;
  v_proc pg_proc;
  v_body text;
begin
  if to_regclass('public.ai_token_reservations') is null then
    raise exception 'guard: ai_token_reservations is missing';
  end if;

  select count(*), max(column_default) filter (where column_name = 'id')
    into v_columns, v_default
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'ai_token_reservations'
    and (column_name, data_type, is_nullable) in (
      ('id', 'uuid', 'NO'),
      ('user_id', 'uuid', 'NO'),
      ('organization_id', 'uuid', 'YES'),
      ('pool_id', 'uuid', 'YES'),
      ('day', 'date', 'NO'),
      ('reserved', 'bigint', 'NO'),
      ('created_at', 'timestamp with time zone', 'NO'),
      ('expires_at', 'timestamp with time zone', 'NO')
    );
  if v_columns <> 8 then
    raise exception 'guard: ai_token_reservations lost a column or its NOT NULL';
  end if;
  if v_default is distinct from 'gen_random_uuid()' then
    raise exception 'guard: ai_token_reservations.id has no gen_random_uuid() default';
  end if;

  select pg_get_constraintdef(oid) into v_pk
  from pg_constraint
  where conrelid = 'public.ai_token_reservations'::regclass
    and contype = 'p';
  if v_pk is null or position('(id)' in v_pk) = 0 then
    raise exception 'guard: ai_token_reservations primary key is not (id)';
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.ai_token_reservations'::regclass
      and contype = 'f'
      and confrelid = 'public.profiles'::regclass
      and confdeltype = 'c'
  ) then
    raise exception 'guard: ai_token_reservations is not on delete cascade from profiles';
  end if;
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.ai_token_reservations'::regclass
      and contype = 'f'
      and confrelid = 'public.organizations'::regclass
      and confdeltype = 'c'
  ) then
    raise exception 'guard: ai_token_reservations is not on delete cascade from organizations';
  end if;
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.ai_token_reservations'::regclass
      and contype = 'f'
      and confrelid = 'public.org_seat_pools'::regclass
      and confdeltype = 'c'
  ) then
    raise exception 'guard: ai_token_reservations is not on delete cascade from the pool';
  end if;
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.ai_token_reservations'::regclass
      and contype = 'c'
      and position('reserved > 0' in pg_get_constraintdef(oid)) > 0
  ) then
    raise exception 'guard: ai_token_reservations does not require reserved > 0';
  end if;

  select c.relrowsecurity, c.relowner into v_rls, v_owner
  from pg_class as c
  where c.oid = 'public.ai_token_reservations'::regclass;
  if v_rls is not true then
    raise exception 'guard: ai_token_reservations must enable RLS';
  end if;

  select count(*) into v_policies
  from pg_policies
  where schemaname = 'public'
    and tablename = 'ai_token_reservations';
  if v_policies <> 0 then
    raise exception 'guard: ai_token_reservations must have no policy';
  end if;

  select count(*) into v_public_grants
  from aclexplode(
    coalesce(
      (select relacl from pg_class where oid = 'public.ai_token_reservations'::regclass),
      acldefault('r', v_owner)
    )
  ) as acl
  where acl.grantee = 0;
  if v_public_grants <> 0 then
    raise exception 'guard: PUBLIC holds a privilege on ai_token_reservations';
  end if;

  if has_table_privilege('authenticated', 'public.ai_token_reservations', 'SELECT')
     or has_table_privilege('authenticated', 'public.ai_token_reservations', 'INSERT')
     or has_table_privilege('authenticated', 'public.ai_token_reservations', 'UPDATE')
     or has_table_privilege('authenticated', 'public.ai_token_reservations', 'DELETE')
     or has_table_privilege('authenticated', 'public.ai_token_reservations', 'TRUNCATE')
     or has_table_privilege('authenticated', 'public.ai_token_reservations', 'REFERENCES')
     or has_table_privilege('authenticated', 'public.ai_token_reservations', 'TRIGGER') then
    raise exception 'guard: authenticated holds a privilege on ai_token_reservations';
  end if;
  if has_table_privilege('anon', 'public.ai_token_reservations', 'SELECT')
     or has_table_privilege('anon', 'public.ai_token_reservations', 'INSERT')
     or has_table_privilege('anon', 'public.ai_token_reservations', 'UPDATE')
     or has_table_privilege('anon', 'public.ai_token_reservations', 'DELETE')
     or has_table_privilege('anon', 'public.ai_token_reservations', 'TRUNCATE')
     or has_table_privilege('anon', 'public.ai_token_reservations', 'REFERENCES')
     or has_table_privilege('anon', 'public.ai_token_reservations', 'TRIGGER') then
    raise exception 'guard: anon holds a privilege on ai_token_reservations';
  end if;
  if not has_table_privilege('service_role', 'public.ai_token_reservations', 'SELECT') then
    raise exception 'guard: service_role lost SELECT on ai_token_reservations';
  end if;
  if has_table_privilege('service_role', 'public.ai_token_reservations', 'INSERT')
     or has_table_privilege('service_role', 'public.ai_token_reservations', 'UPDATE')
     or has_table_privilege('service_role', 'public.ai_token_reservations', 'DELETE')
     or has_table_privilege('service_role', 'public.ai_token_reservations', 'TRUNCATE')
     or has_table_privilege('service_role', 'public.ai_token_reservations', 'REFERENCES')
     or has_table_privilege('service_role', 'public.ai_token_reservations', 'TRIGGER') then
    raise exception 'guard: service_role must only read ai_token_reservations';
  end if;

  -- The helper has no caller of its own: its two callers are definer functions,
  -- owned by the migration, so no role needs EXECUTE.
  if to_regprocedure('public.ai_budget_allowance(uuid, boolean)') is not null then
    raise exception 'guard: the client-callable ai_budget_allowance(uuid, boolean) still exists';
  end if;
  if to_regprocedure('public.ai_budget_allowance(uuid, uuid, boolean)') is null then
    raise exception 'guard: ai_budget_allowance(uuid, uuid, boolean) is missing';
  end if;
  select * into v_proc
  from pg_proc
  where oid = 'public.ai_budget_allowance(uuid, uuid, boolean)'::regprocedure;
  if not v_proc.prosecdef then
    raise exception 'guard: ai_budget_allowance must be security definer';
  end if;
  if not exists (
    select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
  ) then
    raise exception 'guard: ai_budget_allowance must pin an empty search_path';
  end if;
  if has_function_privilege('authenticated', 'public.ai_budget_allowance(uuid, uuid, boolean)', 'EXECUTE')
     or has_function_privilege('anon', 'public.ai_budget_allowance(uuid, uuid, boolean)', 'EXECUTE')
     or has_function_privilege('service_role', 'public.ai_budget_allowance(uuid, uuid, boolean)', 'EXECUTE') then
    raise exception 'guard: a role other than the owner can execute ai_budget_allowance';
  end if;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('p_actor' in v_body) = 0 then
    raise exception 'guard: ai_budget_allowance has no explicit actor';
  end if;
  if position('requires an explicit actor' in v_body) = 0 then
    raise exception 'guard: ai_budget_allowance does not raise on a null actor';
  end if;
  if position('auth.uid()' in v_body) > 0 then
    raise exception 'guard: ai_budget_allowance still derives the actor from auth.uid()';
  end if;
  if position('org_members' in v_body) = 0
     or position('org_seat_assignments' in v_body) = 0
     or position('org_seat_pools' in v_body) = 0
     or position('billing_subscriptions' in v_body) = 0
     or position('plan_limits' in v_body) = 0 then
    raise exception 'guard: ai_budget_allowance no longer derives the pool and the allowance';
  end if;

  -- The reserve: service_role only, the actor explicit and the helper and the
  -- TTL filter, the cap, the open-hold cap, the minimum and the hold insert.
  if to_regprocedure('public.reserve_ai_budget(uuid, boolean, integer)') is not null then
    raise exception 'guard: the client-callable reserve_ai_budget(uuid, boolean, integer) still exists';
  end if;
  if to_regprocedure('public.reserve_ai_budget(uuid, uuid, boolean, integer)') is null then
    raise exception 'guard: reserve_ai_budget(uuid, uuid, boolean, integer) is missing';
  end if;
  select * into v_proc
  from pg_proc
  where oid = 'public.reserve_ai_budget(uuid, uuid, boolean, integer)'::regprocedure;
  if not v_proc.prosecdef then
    raise exception 'guard: reserve_ai_budget must be security definer';
  end if;
  if not exists (
    select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
  ) then
    raise exception 'guard: reserve_ai_budget must pin an empty search_path';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.reserve_ai_budget(uuid, uuid, boolean, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: service_role cannot execute reserve_ai_budget';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.reserve_ai_budget(uuid, uuid, boolean, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated must not execute reserve_ai_budget';
  end if;
  if has_function_privilege(
    'anon',
    'public.reserve_ai_budget(uuid, uuid, boolean, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: anon must not execute reserve_ai_budget';
  end if;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('p_actor' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget has no explicit actor';
  end if;
  if position('requires an explicit actor' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget does not raise on a null actor';
  end if;
  if position('auth.uid()' in v_body) > 0 then
    raise exception 'guard: reserve_ai_budget still derives the actor from auth.uid()';
  end if;
  if position('ai_budget_allowance' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget no longer uses the shared allowance';
  end if;
  if position('ai_token_reservations' in v_body) = 0
     or position('expires_at > now()' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget no longer filters the open holds by TTL';
  end if;
  if position('32768' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget lost the per-request cap';
  end if;
  if position('v_open_hold_cap constant integer := 3' in v_body) = 0
     or position('if v_open_holds >= v_open_hold_cap then' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget lost the 3 open-hold cap';
  end if;
  if position('v_min constant bigint := 1024' in v_body) = 0
     or position('if v_reserved < v_min then' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget lost the 1 024-token minimum';
  end if;
  if position('pg_advisory_xact_lock' in v_body) = 0
     or position('ai_budget_user:' in v_body) = 0
     or position('ai_budget_pool:' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget lost its lock order';
  end if;

  -- The settle: service_role only, the scoped delete is the idempotency, then
  -- the member and pool charges.
  if to_regprocedure('public.settle_ai_budget(uuid, integer, integer)') is not null then
    raise exception 'guard: the client-callable settle_ai_budget(uuid, integer, integer) still exists';
  end if;
  if to_regprocedure('public.settle_ai_budget(uuid, uuid, integer, integer)') is null then
    raise exception 'guard: settle_ai_budget(uuid, uuid, integer, integer) is missing';
  end if;
  select * into v_proc
  from pg_proc
  where oid = 'public.settle_ai_budget(uuid, uuid, integer, integer)'::regprocedure;
  if not v_proc.prosecdef then
    raise exception 'guard: settle_ai_budget must be security definer';
  end if;
  if not exists (
    select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
  ) then
    raise exception 'guard: settle_ai_budget must pin an empty search_path';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.settle_ai_budget(uuid, uuid, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: service_role cannot execute settle_ai_budget';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.settle_ai_budget(uuid, uuid, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated must not execute settle_ai_budget';
  end if;
  if has_function_privilege(
    'anon',
    'public.settle_ai_budget(uuid, uuid, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: anon must not execute settle_ai_budget';
  end if;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('p_actor' in v_body) = 0 then
    raise exception 'guard: settle_ai_budget has no explicit actor';
  end if;
  if position('requires an explicit actor' in v_body) = 0 then
    raise exception 'guard: settle_ai_budget does not raise on a null actor';
  end if;
  if position('auth.uid()' in v_body) > 0 then
    raise exception 'guard: settle_ai_budget still derives the actor from auth.uid()';
  end if;
  if position('delete from public.ai_token_reservations' in v_body) = 0
     or position('hold.user_id = p_actor' in v_body) = 0 then
    raise exception 'guard: settle_ai_budget does not delete the hold scoped to the actor';
  end if;
  if position('on conflict (user_id, date) do update' in v_body) = 0 then
    raise exception 'guard: settle_ai_budget does not charge the member row';
  end if;
  if position('on conflict (pool_id, date) do update' in v_body) = 0 then
    raise exception 'guard: settle_ai_budget does not charge the pool ledger';
  end if;
  if position('least(v_total, v_reserved)' in v_body) = 0 then
    raise exception 'guard: settle_ai_budget does not clamp the charge at the reservation';
  end if;

  -- reserve_ai_tokens keeps its five-argument contract; the four-argument
  -- overload must not survive.
  if to_regprocedure('public.reserve_ai_tokens(date,integer,integer,integer)') is not null then
    raise exception 'guard: the four-argument reserve_ai_tokens overload still exists';
  end if;
  if to_regprocedure('public.reserve_ai_tokens(date,uuid,integer,integer,integer)') is null then
    raise exception 'guard: reserve_ai_tokens(date,uuid,integer,integer,integer) is missing';
  end if;

  -- The pre-stream read keeps its two arguments, its authenticated grant and
  -- the holds; it is the only client-callable function of the three.
  if to_regprocedure('public.seat_pool_token_usage(uuid)') is not null then
    raise exception 'guard: the one-argument seat_pool_token_usage overload still exists';
  end if;
  if to_regprocedure('public.seat_pool_token_usage(uuid, boolean)') is null then
    raise exception 'guard: seat_pool_token_usage(uuid, boolean) is missing';
  end if;
  select * into v_proc
  from pg_proc
  where oid = 'public.seat_pool_token_usage(uuid, boolean)'::regprocedure;
  if v_proc.pronargs <> 2 then
    raise exception 'guard: seat_pool_token_usage must take the org id and the billing mode';
  end if;
  if not has_function_privilege(
    'authenticated',
    'public.seat_pool_token_usage(uuid, boolean)',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated lost EXECUTE on seat_pool_token_usage';
  end if;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('ai_budget_allowance' in v_body) = 0 then
    raise exception 'guard: seat_pool_token_usage no longer uses the shared allowance';
  end if;
  if position('ai_budget_allowance(v_actor' in v_body) = 0 then
    raise exception 'guard: seat_pool_token_usage does not pass the authenticated actor';
  end if;
  if position('ai_token_reservations' in v_body) = 0
     or position('expires_at > now()' in v_body) = 0 then
    raise exception 'guard: seat_pool_token_usage does not add the open holds';
  end if;
end;
$$;
