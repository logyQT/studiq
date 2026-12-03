-- ==========================================================
-- #1712: the ledger writer and the hold are `service_role` only, and the hold
-- covers the whole request.
--
-- Two holes in `20261203090000_ai_token_reservation.sql`:
--
--   * `reserve_ai_tokens(date, uuid, integer, integer, integer)` was callable by
--     `authenticated` and took `p_day` from the client. A seated member could
--     charge one tier quota to the shared pool for any date with no model call,
--     deny the AI feature to the other seats, and pre-charge a future day. The
--     ledger writer is the same trust boundary as the reserve and the settle, so
--     it moves with them: `EXECUTE` is granted to `service_role` alone, the actor
--     is the explicit `p_actor`, and the UTC day is derived inside the function.
--     The old signature is dropped, never left beside the new one.
--   * `reserve_ai_budget` held a flat 32 768 tokens whatever the prompt, so a
--     large prompt was sent to the provider and charged the cap. The hold now
--     takes the route's conservative prompt estimate and refuses a hold that
--     cannot pay for the prompt plus the 256-token output floor, so the hold
--     always bounds prompt and answer together.
--
-- `create or replace` cannot change an argument list, so each old signature is
-- dropped first. The closing guard asserts the final shapes, the grants, the
-- actor, the server day and the prompt term; behaviour lives in
-- `__tests__/integration/reserve-ai-tokens.test.ts`.
-- ==========================================================

-- ==========================================================
-- 1. The ledger writer: service-role only, explicit actor, server day.
--
-- The body is the one from `20261201120000_seat_pool_daily_activity.sql`, with
-- `p_actor` for `auth.uid()` and the UTC day for `p_day`. The member row and the
-- pool row are still written in one statement, at most one tier quota per member
-- per day, and the caller still supplies no pool and no cap.
-- ==========================================================
drop function if exists public.reserve_ai_tokens(date, uuid, integer, integer, integer);

create or replace function public.reserve_ai_tokens(
  p_actor uuid,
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
  v_day date := (now() at time zone 'utc')::date;
  v_input integer := greatest(p_input_tokens, 0);
  v_output integer := greatest(p_output_tokens, 0);
  v_increment integer;
  v_pool_id uuid;
  v_quota integer;
  v_previous_total integer;
  v_charge integer;
begin
  if p_actor is null then
    raise exception 'reserve_ai_tokens requires an explicit actor'
      using errcode = '28000';
  end if;

  -- Always records: a concurrent reservation blocks on the row and then adds to
  -- the committed totals, so the returned totals are the real, post-write state.
  -- Counts are clamped at zero: a caller-supplied negative would subtract from
  -- the counter and erase the meter that the next `getUsage` reads.
  insert into public.user_daily_activity as activity
    (user_id, date, ai_input_tokens, ai_output_tokens)
  select p_actor, v_day, v_input, v_output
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

  -- The licence is derived from the actor's own membership and assignment,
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
      and member.user_id = p_actor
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
        values (v_pool_id, v_day, v_charge)
        on conflict (pool_id, date) do update
          set tokens = pool_activity.tokens + excluded.tokens;
      end if;
    end if;
  end if;

  return next;
end;
$$;

revoke all on function public.reserve_ai_tokens(uuid, uuid, integer, integer, integer) from public;
revoke all on function public.reserve_ai_tokens(uuid, uuid, integer, integer, integer) from anon;
revoke all on function public.reserve_ai_tokens(uuid, uuid, integer, integer, integer) from authenticated;
revoke all on function public.reserve_ai_tokens(uuid, uuid, integer, integer, integer) from service_role;
grant execute on function public.reserve_ai_tokens(uuid, uuid, integer, integer, integer) to service_role;

-- ==========================================================
-- 2. The hold takes a prompt estimate and refuses a hold that cannot pay for it.
--
-- The body is the one from `20261203090000_ai_token_reservation.sql` with one
-- new argument and one new refusal. `p_prompt_tokens` is the route's estimate
-- (the fixed reserve plus ASCII at four characters per token and one token per
-- non-ASCII character). The 32 768 cap now bounds prompt plus answer, and a hold
-- smaller than `p_prompt_tokens + 256` raises `P0002`, so the route is refused
-- instead of sending a prompt the charge cannot cover.
--
-- The prompt refusal is an error, not zero rows: a spent budget and a prompt too
-- large for the remaining budget are different answers to the caller (#1712 F3).
-- Zero rows stay the budget refusal (the 3-open-hold cap and a remainder under
-- the 1 024-token minimum); the route answers that with
-- `USAGE_LIMIT_EXCEEDED` (429). `P0002` means the prompt does not fit the
-- remaining budget, and the route answers `AI_REQUEST_TOO_LARGE` (422).
-- ==========================================================
drop function if exists public.reserve_ai_budget(uuid, uuid, boolean, integer);

create or replace function public.reserve_ai_budget(
  p_actor uuid,
  p_org_id uuid,
  p_livemode boolean,
  p_limit integer,
  p_prompt_tokens integer
)
returns table (reservation_id uuid, reserved bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- 32 768 tokens is the most one request can use: an 8 192-token prompt
  -- reserve, a 16 000-token output ceiling and margin. Without it one stream
  -- could hold the whole pool day and starve the other seats.
  v_cap constant bigint := 32768;
  -- The smallest answer the clamp can produce; a hold that cannot pay for the
  -- prompt and this much output cannot bound the request.
  v_min_output constant integer := 256;
  -- Three open holds per member per day: a client that could create many small
  -- holds would amplify writes and pay a slow sum() on every read of the day.
  v_open_hold_cap constant integer := 3;
  -- A remainder under this is a refusal, not a 256-token answer the clamp would
  -- truncate anyway.
  v_min constant bigint := 1024;
  v_day date := (now() at time zone 'utc')::date;
  v_limit integer := coalesce(p_limit, 0);
  -- No prompt estimate is a caller fault, not a free hold: -1 fails closed below.
  v_prompt integer := coalesce(p_prompt_tokens, -1);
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
  if v_prompt < 0 then
    raise exception 'reserve_ai_budget requires a prompt estimate'
      using errcode = '22023';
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

  -- The per-request cap bounds one request whatever the plan.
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

  -- The hold must pay for the prompt and the smallest answer (#1712 F3). A
  -- smaller hold would send a prompt the charge cannot cover, so the route is
  -- refused rather than under-charged. This is the one refusal the caller can
  -- answer by shortening the message, so it is an error the route maps to 422,
  -- never the zero rows of a spent budget.
  if v_prompt + v_min_output > v_reserved then
    raise exception 'reserve_ai_budget: the prompt does not fit the remaining budget'
      using errcode = 'P0002';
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

revoke all on function public.reserve_ai_budget(uuid, uuid, boolean, integer, integer) from public;
revoke all on function public.reserve_ai_budget(uuid, uuid, boolean, integer, integer) from anon;
revoke all on function public.reserve_ai_budget(uuid, uuid, boolean, integer, integer) from authenticated;
revoke all on function public.reserve_ai_budget(uuid, uuid, boolean, integer, integer) from service_role;
grant execute on function public.reserve_ai_budget(uuid, uuid, boolean, integer, integer) to service_role;

-- ==========================================================
-- 3. Closing guard (R26): the final shapes, the grants and the properties the
--    service relies on. Behaviour lives in
--    `__tests__/integration/reserve-ai-tokens.test.ts`.
-- ==========================================================
do $$
declare
  v_proc pg_proc;
  v_body text;
begin
  -- The ledger writer: service_role only, an explicit actor and a server day.
  if to_regprocedure('public.reserve_ai_tokens(date, uuid, integer, integer, integer)') is not null then
    raise exception 'guard: the client-callable reserve_ai_tokens(date, …) overload still exists';
  end if;
  if to_regprocedure('public.reserve_ai_tokens(uuid, uuid, integer, integer, integer)') is null then
    raise exception 'guard: reserve_ai_tokens(uuid, uuid, integer, integer, integer) is missing';
  end if;
  select * into v_proc
  from pg_proc
  where oid = 'public.reserve_ai_tokens(uuid, uuid, integer, integer, integer)'::regprocedure;
  if not v_proc.prosecdef then
    raise exception 'guard: reserve_ai_tokens must be security definer';
  end if;
  if not exists (
    select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
  ) then
    raise exception 'guard: reserve_ai_tokens must pin an empty search_path';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.reserve_ai_tokens(uuid, uuid, integer, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: service_role cannot execute reserve_ai_tokens';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.reserve_ai_tokens(uuid, uuid, integer, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated must not execute reserve_ai_tokens';
  end if;
  if has_function_privilege(
    'anon',
    'public.reserve_ai_tokens(uuid, uuid, integer, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: anon must not execute reserve_ai_tokens';
  end if;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('p_actor' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens has no explicit actor';
  end if;
  if position('requires an explicit actor' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not raise on a null actor';
  end if;
  if position('auth.uid()' in v_body) > 0 then
    raise exception 'guard: reserve_ai_tokens still derives the actor from auth.uid()';
  end if;
  if position('p_day' in v_body) > 0 then
    raise exception 'guard: reserve_ai_tokens still takes a client day';
  end if;
  if position('(now() at time zone ''utc'')::date' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not derive the UTC day';
  end if;
  if position('on conflict (user_id, date) do update' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not upsert the member row';
  end if;
  if position('seat_pool_daily_activity' in v_body) = 0
     or position('on conflict (pool_id, date) do update' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not charge the pool ledger';
  end if;
  if position('greatest(p_input_tokens, 0)' in v_body) = 0
     or position('greatest(p_output_tokens, 0)' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not clamp the counts at zero';
  end if;
  if position('input_total + output_total <= p_limit' in v_body) = 0 then
    raise exception 'guard: reserve_ai_tokens does not derive accepted from the stored totals';
  end if;

  -- The hold: service_role only, the actor explicit, the shared allowance, the
  -- TTL filter, the cap, the hold cap, the minimum, the lock order and the
  -- prompt term.
  if to_regprocedure('public.reserve_ai_budget(uuid, uuid, boolean, integer)') is not null then
    raise exception 'guard: the four-argument reserve_ai_budget still exists';
  end if;
  if to_regprocedure('public.reserve_ai_budget(uuid, uuid, boolean, integer, integer)') is null then
    raise exception 'guard: reserve_ai_budget(uuid, uuid, boolean, integer, integer) is missing';
  end if;
  select * into v_proc
  from pg_proc
  where oid = 'public.reserve_ai_budget(uuid, uuid, boolean, integer, integer)'::regprocedure;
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
    'public.reserve_ai_budget(uuid, uuid, boolean, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: service_role cannot execute reserve_ai_budget';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.reserve_ai_budget(uuid, uuid, boolean, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated must not execute reserve_ai_budget';
  end if;
  if has_function_privilege(
    'anon',
    'public.reserve_ai_budget(uuid, uuid, boolean, integer, integer)',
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
  if position('p_prompt_tokens' in v_body) = 0
     or position('requires a prompt estimate' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget does not take a prompt estimate';
  end if;
  if position('v_min_output constant integer := 256' in v_body) = 0
     or position('if v_prompt + v_min_output > v_reserved then' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget does not refuse a hold below the prompt plus the floor';
  end if;
  -- The prompt refusal is distinct from a spent budget: an error the route maps
  -- to 422, never the zero rows of a refusal the caller cannot shorten (#1712 F3).
  if position('the prompt does not fit the remaining budget' in v_body) = 0
     or position('errcode = ''p0002''' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget does not raise P0002 for a prompt above the remaining budget';
  end if;
  if position('32768' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget lost the per-request cap';
  end if;
  if position('ai_budget_allowance' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget no longer uses the shared allowance';
  end if;
  if position('ai_token_reservations' in v_body) = 0
     or position('expires_at > now()' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget no longer filters the open holds by TTL';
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
end;
$$;
