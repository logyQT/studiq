-- ==========================================================
-- #1650: a seat licence's daily AI tokens are bounded by the seats sold.
--
-- Usage was accounted per member per day (`user_daily_activity`), and the pre-
-- stream gate compared that row with the effective per-user limit. A manager
-- could rotate members through one paid seat: each new member started with an
-- empty row, so a 1-seat Lite pool served `members × 100k` tokens per day
-- instead of 100k.
--
-- The allowance now belongs to the **licence** — the pool row — because the
-- pool is what the org pays for. The row survives a re-buy, a cancel and a tier
-- move (the pool id does not change), and a pool-day aggregate is the exact
-- cost bound.
--
--   * `seat_pool_daily_activity` is the ledger: one row per pool and day. It
--     has no client grant and no RLS policy, so only the definer functions
--     below (and the owner) write or read it on behalf of a client. The seats
--     page reads it on the service client.
--   * `reserve_ai_tokens` keeps its single-statement user write and adds the
--     pool charge in the same call, so a reservation cannot leave one written
--     and the other not. The pool, its quota and the cap are derived inside the
--     function; the caller supplies only the day, the org, the two counts and
--     the informational user limit.
--   * The pool charge is at most one tier quota per member per day. A member
--     whose personal plan is larger cannot drain the pool with one request.
--   * `seat_pool_token_usage` is the pre-stream read: it derives the caller
--     from `auth.uid()` and answers the pool's used tokens and its daily
--     allowance (`seats × quota`). It takes no user id, so a caller can read
--     only its own licence.
-- ==========================================================

-- ==========================================================
-- 1. The ledger.
--
-- The quota is a paid fact, so a negative balance is not a state the product
-- can have. The function already clamps its charge at zero; the check makes the
-- table refuse a subtractive write even if a later body loses that clamp.
-- ==========================================================
create table if not exists public.seat_pool_daily_activity (
  pool_id uuid not null references public.org_seat_pools(id) on delete cascade,
  date date not null,
  tokens bigint not null default 0 check (tokens >= 0),
  primary key (pool_id, date)
);

comment on table public.seat_pool_daily_activity is
  'AI tokens charged to a seat licence (pool) per UTC day. Written by '
  'reserve_ai_tokens only; read by seat_pool_token_usage and the seats page.';

-- ==========================================================
-- 2. No client role touches the ledger. `service_role` reads it for the seats
--    page; the owner keeps its rights and is the definer that writes.
--    RLS is enabled with no policy, so a future grant still cannot open a
--    client read or write.
--
--    The whole privilege set is revoked, not just INSERT/UPDATE/DELETE:
--    TRUNCATE bypasses RLS and erases every pool's day in one statement, and
--    REFERENCES/TRIGGER have no client caller either. `service_role` gets the
--    read back.
-- ==========================================================
revoke all on public.seat_pool_daily_activity from public;
revoke all on public.seat_pool_daily_activity from anon;
revoke all on public.seat_pool_daily_activity from authenticated;
revoke all on public.seat_pool_daily_activity from service_role;
grant select on public.seat_pool_daily_activity to service_role;

alter table public.seat_pool_daily_activity enable row level security;

-- ==========================================================
-- 3. The reservation writes the member row and the pool row in one call.
--
-- `create or replace` cannot change the argument list, so the four-argument
-- function is dropped first. No overload may remain: the old signature would
-- let a caller skip the org and keep metering only the member.
-- ==========================================================
drop function if exists public.reserve_ai_tokens(date, integer, integer, integer);

create or replace function public.reserve_ai_tokens(
  p_day date,
  p_org_id uuid,
  p_input_tokens integer,
  p_output_tokens integer,
  p_limit integer
)
returns table (accepted boolean, input_total integer, output_total integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_input integer := greatest(p_input_tokens, 0);
  v_output integer := greatest(p_output_tokens, 0);
  v_increment integer;
  v_pool_id uuid;
  v_quota integer;
  v_previous_total integer;
  v_charge integer;
begin
  if v_actor is null then
    raise exception 'reserve_ai_tokens requires an authenticated actor'
      using errcode = '28000';
  end if;

  -- Always records: a concurrent reservation blocks on the row and then adds to
  -- the committed totals, so the returned totals are the real, post-write state.
  -- Counts are clamped at zero: a caller-supplied negative would subtract from
  -- the counter and erase the meter that the next `getUsage` reads.
  insert into public.user_daily_activity as activity
    (user_id, date, ai_input_tokens, ai_output_tokens)
  select v_actor, p_day, v_input, v_output
  on conflict (user_id, date) do update
    set ai_input_tokens = activity.ai_input_tokens + excluded.ai_input_tokens,
        ai_output_tokens = activity.ai_output_tokens + excluded.ai_output_tokens
  returning activity.ai_input_tokens, activity.ai_output_tokens into input_total, output_total;

  -- A `returning … into` that matches no row leaves the totals NULL and the
  -- caller would meter nothing while reporting success.
  if not found then
    raise exception 'reserve_ai_tokens wrote no row' using errcode = 'P0001';
  end if;

  -- Informational only: the increment above is already stored either way.
  accepted := p_limit = -1 or input_total + output_total <= p_limit;

  -- The licence is derived from the caller's own membership and assignment,
  -- never from a caller-supplied pool or quota. An org id with no membership or
  -- no seat writes the member row only (personal usage).
  if p_org_id is not null then
    select pool.id, coalesce(quota.limit_value, 0)
      into v_pool_id, v_quota
    from public.org_members as member
    join public.org_seat_assignments as seat
      on seat.organization_id = member.organization_id
     and seat.user_id = member.user_id
    join public.org_seat_pools as pool
      on pool.id = seat.pool_id
     and pool.organization_id = member.organization_id
    left join public.plan_limits as quota
      on quota.plan_key = pool.plan_key
     and quota.limit_key = 'max_ai_tokens_per_day'
    where member.organization_id = p_org_id
      and member.user_id = v_actor
    limit 1;

    if v_pool_id is not null then
      v_increment := v_input + v_output;
      v_previous_total := input_total + output_total - v_increment;

      -- At most one tier quota per member per day: only the part of this write
      -- that is still under the quota is charged to the pool. `-1` is unlimited,
      -- so the whole increment is charged. A quota of 0 charges nothing.
      if v_quota = -1 then
        v_charge := v_increment;
      else
        v_charge := greatest(
          0,
          least(input_total + output_total, v_quota) - least(v_previous_total, v_quota)
        );
      end if;

      if v_charge > 0 then
        insert into public.seat_pool_daily_activity as pool_activity (pool_id, date, tokens)
        values (v_pool_id, p_day, v_charge)
        on conflict (pool_id, date) do update
          set tokens = pool_activity.tokens + excluded.tokens;
      end if;
    end if;
  end if;

  return next;
end;
$$;

revoke all on function public.reserve_ai_tokens(date, uuid, integer, integer, integer) from public;
revoke all on function public.reserve_ai_tokens(date, uuid, integer, integer, integer) from anon;
revoke all on function public.reserve_ai_tokens(date, uuid, integer, integer, integer) from service_role;
grant execute on function public.reserve_ai_tokens(date, uuid, integer, integer, integer) to authenticated;

-- ==========================================================
-- 4. The pre-stream read.
--
-- The caller is `auth.uid()`; there is no user-id parameter, so a signed-in
-- user cannot ask for another member's licence. A caller who is not seated in
-- `p_org_id` gets zero rows, and the chat route treats that as "no pool bound".
--
-- `p_livemode` picks the mirror row for the billing mode the process runs in.
-- `billing_subscriptions` holds one active row per organization, pool and mode,
-- and a test-mode quantity must never lower (or raise) a live allowance.
-- ==========================================================
drop function if exists public.seat_pool_token_usage(uuid);

create or replace function public.seat_pool_token_usage(p_org_id uuid, p_livemode boolean)
returns table (pool_id uuid, used bigint, daily_limit bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_pool_id uuid;
  v_plan_key text;
  v_total integer;
  v_quota integer;
  v_seats integer;
begin
  if v_actor is null or p_org_id is null then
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
    and member.user_id = v_actor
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
  -- The write and the page use the JS UTC date; the read must use the same day
  -- whatever the database's `TimeZone` is, or a non-UTC server reads yesterday.
  used := coalesce(
    (
      select ledger.tokens
      from public.seat_pool_daily_activity as ledger
      where ledger.pool_id = v_pool_id
        and ledger.date = (now() at time zone 'utc')::date
    ),
    0
  );
  return next;
end;
$$;

revoke all on function public.seat_pool_token_usage(uuid, boolean) from public;
revoke all on function public.seat_pool_token_usage(uuid, boolean) from anon;
-- The read is `authenticated` only: it derives the actor, so a service-role
-- call with no JWT would answer zero rows and the surface has no such user.
revoke all on function public.seat_pool_token_usage(uuid, boolean) from service_role;
grant execute on function public.seat_pool_token_usage(uuid, boolean) to authenticated;

-- ==========================================================
-- 5. Closing guard (R26): the table, the grants and both functions keep the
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
  v_target text;
begin
  if to_regclass('public.seat_pool_daily_activity') is null then
    raise exception 'guard: seat_pool_daily_activity is missing';
  end if;

  select count(*), max(column_default) filter (where column_name = 'tokens')
    into v_columns, v_default
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'seat_pool_daily_activity'
    and (column_name, data_type, is_nullable) in (
      ('pool_id', 'uuid', 'NO'),
      ('date', 'date', 'NO'),
      ('tokens', 'bigint', 'NO')
    );
  if v_columns <> 3 then
    raise exception 'guard: seat_pool_daily_activity lost a column or its NOT NULL';
  end if;
  if v_default is distinct from '0' then
    raise exception 'guard: seat_pool_daily_activity.tokens has no default 0';
  end if;

  select pg_get_constraintdef(oid) into v_pk
  from pg_constraint
  where conrelid = 'public.seat_pool_daily_activity'::regclass
    and contype = 'p';
  if v_pk is null or position('(pool_id, date)' in v_pk) = 0 then
    raise exception 'guard: seat_pool_daily_activity primary key is not (pool_id, date)';
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.seat_pool_daily_activity'::regclass
      and contype = 'f'
      and confrelid = 'public.org_seat_pools'::regclass
      and confdeltype = 'c'
  ) then
    raise exception 'guard: seat_pool_daily_activity is not on delete cascade from the pool';
  end if;

  select c.relrowsecurity, c.relowner into v_rls, v_owner
  from pg_class as c
  where c.oid = 'public.seat_pool_daily_activity'::regclass;
  if v_rls is not true then
    raise exception 'guard: seat_pool_daily_activity must enable RLS';
  end if;

  select count(*) into v_policies
  from pg_policies
  where schemaname = 'public'
    and tablename = 'seat_pool_daily_activity';
  if v_policies <> 0 then
    raise exception 'guard: seat_pool_daily_activity must have no policy';
  end if;

  select count(*) into v_public_grants
  from aclexplode(
    coalesce(
      (select relacl from pg_class where oid = 'public.seat_pool_daily_activity'::regclass),
      acldefault('r', v_owner)
    )
  ) as acl
  where acl.grantee = 0;
  if v_public_grants <> 0 then
    raise exception 'guard: PUBLIC holds a privilege on seat_pool_daily_activity';
  end if;

  if has_table_privilege('authenticated', 'public.seat_pool_daily_activity', 'SELECT')
     or has_table_privilege('authenticated', 'public.seat_pool_daily_activity', 'INSERT')
     or has_table_privilege('authenticated', 'public.seat_pool_daily_activity', 'UPDATE')
     or has_table_privilege('authenticated', 'public.seat_pool_daily_activity', 'DELETE')
     or has_table_privilege('authenticated', 'public.seat_pool_daily_activity', 'TRUNCATE')
     or has_table_privilege('authenticated', 'public.seat_pool_daily_activity', 'REFERENCES')
     or has_table_privilege('authenticated', 'public.seat_pool_daily_activity', 'TRIGGER') then
    raise exception 'guard: authenticated holds a privilege on seat_pool_daily_activity';
  end if;
  if has_table_privilege('anon', 'public.seat_pool_daily_activity', 'SELECT')
     or has_table_privilege('anon', 'public.seat_pool_daily_activity', 'INSERT')
     or has_table_privilege('anon', 'public.seat_pool_daily_activity', 'UPDATE')
     or has_table_privilege('anon', 'public.seat_pool_daily_activity', 'DELETE')
     or has_table_privilege('anon', 'public.seat_pool_daily_activity', 'TRUNCATE')
     or has_table_privilege('anon', 'public.seat_pool_daily_activity', 'REFERENCES')
     or has_table_privilege('anon', 'public.seat_pool_daily_activity', 'TRIGGER') then
    raise exception 'guard: anon holds a privilege on seat_pool_daily_activity';
  end if;

  if not has_table_privilege('service_role', 'public.seat_pool_daily_activity', 'SELECT') then
    raise exception 'guard: service_role lost SELECT on seat_pool_daily_activity';
  end if;
  if has_table_privilege('service_role', 'public.seat_pool_daily_activity', 'INSERT')
     or has_table_privilege('service_role', 'public.seat_pool_daily_activity', 'UPDATE')
     or has_table_privilege('service_role', 'public.seat_pool_daily_activity', 'DELETE')
     or has_table_privilege('service_role', 'public.seat_pool_daily_activity', 'TRUNCATE')
     or has_table_privilege('service_role', 'public.seat_pool_daily_activity', 'REFERENCES')
     or has_table_privilege('service_role', 'public.seat_pool_daily_activity', 'TRIGGER') then
    raise exception 'guard: service_role must only read seat_pool_daily_activity';
  end if;

  -- The new signature is the only reservation entrypoint. The old four-argument
  -- function must not survive as an overload a caller could use to skip the pool.
  if to_regprocedure('public.reserve_ai_tokens(date,integer,integer,integer)') is not null then
    raise exception 'guard: the four-argument reserve_ai_tokens overload still exists';
  end if;
  if to_regprocedure('public.reserve_ai_tokens(date,uuid,integer,integer,integer)') is null then
    raise exception 'guard: reserve_ai_tokens(date,uuid,integer,integer,integer) is missing';
  end if;

  select * into v_proc
  from pg_proc
  where oid = 'public.reserve_ai_tokens(date,uuid,integer,integer,integer)'::regprocedure;

  if not v_proc.prosecdef then
    raise exception 'guard: reserve_ai_tokens must be security definer';
  end if;
  if not exists (
    select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
  ) then
    raise exception 'guard: reserve_ai_tokens must pin an empty search_path';
  end if;
  if not has_function_privilege(
    'authenticated',
    'public.reserve_ai_tokens(date,uuid,integer,integer,integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated cannot execute reserve_ai_tokens';
  end if;
  if has_function_privilege(
    'anon',
    'public.reserve_ai_tokens(date,uuid,integer,integer,integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: anon must not execute reserve_ai_tokens';
  end if;
  if has_function_privilege(
    'service_role',
    'public.reserve_ai_tokens(date,uuid,integer,integer,integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: service_role must not execute reserve_ai_tokens';
  end if;

  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');

  if position('auth.uid()' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not derive the actor from auth.uid()';
  end if;
  if position('greatest(p_input_tokens, 0)' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not clamp p_input_tokens at zero';
  end if;
  if position('greatest(p_output_tokens, 0)' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not clamp p_output_tokens at zero';
  end if;
  if position('seat_pool_daily_activity' in v_body) = 0
     or position('on conflict (pool_id, date) do update' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not charge the pool ledger';
  end if;
  -- The pool and the quota come from the caller's own membership and seat.
  if position('org_members' in v_body) = 0
     or position('org_seat_assignments' in v_body) = 0
     or position('org_seat_pools' in v_body) = 0
     or position('plan_limits' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens no longer derives the pool from the seat';
  end if;
  -- At most one tier quota per member per day.
  if position('least(input_total + output_total, v_quota)' in v_body) = 0
     or position('least(v_previous_total, v_quota)' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens no longer caps the pool charge at the tier quota';
  end if;
  if position('input_total + output_total <= p_limit' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not derive accepted from the stored totals';
  end if;

  if to_regprocedure('public.seat_pool_token_usage(uuid)') is not null then
    raise exception 'guard: the one-argument seat_pool_token_usage overload still exists';
  end if;
  if to_regprocedure('public.seat_pool_token_usage(uuid, boolean)') is null then
    raise exception 'guard: seat_pool_token_usage(uuid, boolean) is missing';
  end if;

  select * into v_proc
  from pg_proc
  where oid = 'public.seat_pool_token_usage(uuid, boolean)'::regprocedure;

  if not v_proc.prosecdef then
    raise exception 'guard: seat_pool_token_usage must be security definer';
  end if;
  if not exists (
    select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
  ) then
    raise exception 'guard: seat_pool_token_usage must pin an empty search_path';
  end if;
  if not has_function_privilege(
    'authenticated',
    'public.seat_pool_token_usage(uuid, boolean)',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated cannot execute seat_pool_token_usage';
  end if;
  if has_function_privilege('anon', 'public.seat_pool_token_usage(uuid, boolean)', 'EXECUTE') then
    raise exception 'guard: anon must not execute seat_pool_token_usage';
  end if;
  if has_function_privilege(
    'service_role',
    'public.seat_pool_token_usage(uuid, boolean)',
    'EXECUTE'
  ) then
    raise exception 'guard: service_role must not execute seat_pool_token_usage';
  end if;

  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');

  -- The actor is the only identity input: a user-id parameter would let a
  -- caller read another member's licence.
  if v_proc.pronargs <> 2
     or v_proc.proargtypes[0] <> 'uuid'::regtype
     or v_proc.proargtypes[1] <> 'boolean'::regtype then
    raise exception 'guard: seat_pool_token_usage must take the org id and the billing mode';
  end if;
  if position('auth.uid()' in v_body) = 0 then
    raise exception 'guard: seat_pool_token_usage does not derive the actor from auth.uid()';
  end if;
  if position('org_members' in v_body) = 0
     or position('org_seat_assignments' in v_body) = 0 then
    raise exception 'guard: seat_pool_token_usage does not verify the caller''s seat';
  end if;
  if position('billing_subscriptions' in v_body) = 0
     or position('plan_limits' in v_body) = 0
     or position('seat_pool_daily_activity' in v_body) = 0 then
    raise exception 'guard: seat_pool_token_usage no longer derives the allowance and the usage';
  end if;
end;
$$;
