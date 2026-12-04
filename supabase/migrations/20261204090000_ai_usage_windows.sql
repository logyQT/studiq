-- ==========================================================
-- #1721: monthly, weekly and 5-hour AI usage windows.
--
-- The AI licence path bounded usage per day (#1650) and per stream (#1712), but
-- a plan is billed monthly. A member could spend the whole day cap at 00:01 and
-- again at the next midnight, and a burst had no sub-day bound. This migration
-- replaces the day with three anchored windows and one store that holds them:
--
--   * `session` — opens at the first accepted reservation on a scope with no
--     active session row, ends `start + 5 hours`, cap `5%` of the month.
--   * `week` — the same at `start + 7 days`, cap `30%` of the month.
--   * `month` — the billing period of the scope, cap the plan's monthly value.
--
-- A scope is a member or a seat pool, so a member and the pool each carry their
-- own pair of short windows, and the pool's are shared. A reservation holds
-- against every active member window and every active pool window at once; the
-- settle charges the window ids the hold names, so a reset cannot move a charge.
--
-- The plan key `max_ai_tokens_per_day` becomes `max_ai_tokens_per_month` at 30x
-- the old value (the operator brief: flat 30x, no per-month deviation). Premarket
-- there is no compatibility key.
--
-- **No backfill.** Every scope starts at zero at the cutover. That is a one-time
-- give-away, never a mid-period reset: it keeps the migration simple, and the
-- daily ledgers keep the history. `docs/limits.md` states it too.
--
-- The closing guard asserts the schema shape, the grants and the function
-- properties. Behaviour lives in `__tests__/integration/ai-usage-windows.test.ts`.
-- ==========================================================

-- ==========================================================
-- 1. The plan catalogue: one monthly key in place of the daily one.
--
-- `plan_limits.limit_key` and `entitlement_catalog.quota_limit_key` both
-- reference `limit_catalog.key`, so the new row is inserted first, the readers
-- move, and the old row is deleted last. `-1` (unlimited) stays `-1`; a numeric
-- value becomes 30x.
-- ==========================================================
insert into public.limit_catalog (key, scope)
values ('max_ai_tokens_per_month', 'user')
on conflict (key) do nothing;

update public.plan_limits
set limit_key = 'max_ai_tokens_per_month',
    limit_value = case when limit_value = -1 then -1 else limit_value * 30 end
where limit_key = 'max_ai_tokens_per_day';

update public.entitlement_catalog
set quota_limit_key = 'max_ai_tokens_per_month'
where quota_limit_key = 'max_ai_tokens_per_day';

delete from public.limit_catalog
where key = 'max_ai_tokens_per_day';

-- ==========================================================
-- 2. The window store.
--
-- `used` holds charged tokens only. Every read adds the open holds of the
-- window, so a hold is not a charge and a crashed stream expires out of both
-- sums. Exactly one scope column is set; `anchor_end > anchor_start` keeps a
-- window forward-looking. The partial unique indexes make one row per scope,
-- kind and anchor; the "one active window" rule is enforced by the advisory
-- lock protocol in the reserve and the settle, because a partial exclusion
-- constraint needs an immutable predicate.
-- ==========================================================
create table if not exists public.ai_usage_windows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  pool_id uuid references public.org_seat_pools(id) on delete cascade,
  kind text not null check (kind in ('session', 'week', 'month')),
  anchor_start timestamptz not null,
  anchor_end timestamptz not null,
  used bigint not null default 0 check (used >= 0),
  constraint ai_usage_windows_one_scope check ((user_id is null) <> (pool_id is null)),
  constraint ai_usage_windows_forward check (anchor_end > anchor_start)
);

comment on table public.ai_usage_windows is
  'One AI usage counter per scope (member or seat pool), kind (session, week, '
  'month) and anchor. `used` holds charged tokens only; every read adds the '
  'open holds of ai_token_reservation_windows. Written by reserve_ai_budget and '
  'settle_ai_budget, read by read_ai_usage_windows and the seats service.';

create unique index if not exists ai_usage_windows_user_anchor
  on public.ai_usage_windows (user_id, kind, anchor_start) where user_id is not null;
create unique index if not exists ai_usage_windows_pool_anchor
  on public.ai_usage_windows (pool_id, kind, anchor_start) where pool_id is not null;

-- ==========================================================
-- 3. The hold rows. One row per window a reservation holds against, carrying
--    the reservation's own expiry so a read needs no join.
-- ==========================================================
create table if not exists public.ai_token_reservation_windows (
  reservation_id uuid not null
    references public.ai_token_reservations(id) on delete cascade,
  window_id uuid not null
    references public.ai_usage_windows(id) on delete cascade,
  reserved bigint not null check (reserved > 0),
  expires_at timestamptz not null,
  primary key (reservation_id, window_id)
);

comment on table public.ai_token_reservation_windows is
  'The windows one stream''s hold covers (#1721). Written by reserve_ai_budget '
  'and removed by the cascade when settle_ai_budget deletes the reservation. A '
  'row past expires_at never counts. Not a ledger.';

create index if not exists ai_token_reservation_windows_window
  on public.ai_token_reservation_windows (window_id, expires_at);

-- ==========================================================
-- 4. No client role touches either table. `service_role` reads them for the
--    seats page; the definer functions write them. RLS is enabled with no
--    policy, so a future grant still cannot open a client write.
-- ==========================================================
revoke all on public.ai_usage_windows from public;
revoke all on public.ai_usage_windows from anon;
revoke all on public.ai_usage_windows from authenticated;
revoke all on public.ai_usage_windows from service_role;
grant select on public.ai_usage_windows to service_role;
alter table public.ai_usage_windows enable row level security;

revoke all on public.ai_token_reservation_windows from public;
revoke all on public.ai_token_reservation_windows from anon;
revoke all on public.ai_token_reservation_windows from authenticated;
revoke all on public.ai_token_reservation_windows from service_role;
grant select on public.ai_token_reservation_windows to service_role;
alter table public.ai_token_reservation_windows enable row level security;

-- ==========================================================
-- 5. The share of the month: `-1` stays `-1`, `0` stays `0`, else the share in
--    bigint arithmetic (integer division truncates, which is `floor` here).
--    `packages/server/src/lib/limit-windows.ts` mirrors this derivation, and an
--    integration test compares the two so a change on one side turns red.
-- ==========================================================
create or replace function public.ai_window_limit(p_month bigint, p_kind text)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_month is null then
    return 0;
  end if;
  if p_month < 0 then
    return -1;
  end if;

  if p_kind = 'session' then
    return p_month * 5 / 100;
  end if;
  if p_kind = 'week' then
    return p_month * 30 / 100;
  end if;
  if p_kind = 'month' then
    return p_month;
  end if;

  raise exception 'ai_window_limit: unknown window %', p_kind using errcode = '22023';
end;
$$;

revoke all on function public.ai_window_limit(bigint, text) from public;
revoke all on function public.ai_window_limit(bigint, text) from anon;
revoke all on function public.ai_window_limit(bigint, text) from authenticated;
revoke all on function public.ai_window_limit(bigint, text) from service_role;

-- ==========================================================
-- 6. The month anchor.
--
--    Rule 1: the member's live personal subscription period — the operator's
--    "the personal subscription's period for a personal plan".
--    Rule 2: when the actor is seated in `p_org_id`, the pool's mirror period —
--    a seat-only member's paid entitlement is the pool, so that is the period.
--    Rule 3: the UTC calendar month — an admin-assigned plan, a fixture with no
--    mirror row, or a period that no longer covers now (a webhook lag).
--
--    The last clause is deliberate: a window must be active to bound anything,
--    so a period that starts in the future or ended in the past falls through
--    instead of producing a window the reserve can never hold against.
-- ==========================================================
create or replace function public.ai_month_period(
  p_actor uuid,
  p_org_id uuid,
  p_livemode boolean
)
returns table (period_start timestamptz, period_end timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start timestamptz;
  v_end timestamptz;
begin
  if p_actor is null then
    raise exception 'ai_month_period requires an explicit actor' using errcode = '28000';
  end if;

  select subscription.current_period_start, subscription.current_period_end
    into v_start, v_end
  from public.billing_subscriptions as subscription
  where subscription.user_id = p_actor
    and subscription.licence_pool_id is null
    and subscription.livemode = coalesce(p_livemode, false)
    and subscription.status in ('active', 'trialing', 'past_due')
    and subscription.current_period_start is not null
    and subscription.current_period_end is not null
  order by subscription.current_period_start desc
  limit 1;

  if v_start is null and p_org_id is not null then
    select subscription.current_period_start, subscription.current_period_end
      into v_start, v_end
    from public.org_members as member
    join public.org_seat_assignments as seat
      on seat.organization_id = member.organization_id
     and seat.user_id = member.user_id
    join public.billing_subscriptions as subscription
      on subscription.licence_pool_id = seat.pool_id
     and subscription.livemode = coalesce(p_livemode, false)
    where member.organization_id = p_org_id
      and member.user_id = p_actor
      and subscription.status in ('active', 'trialing', 'past_due')
      and subscription.current_period_start is not null
      and subscription.current_period_end is not null
    order by subscription.current_period_start desc
    limit 1;
  end if;

  if v_start is not null and (v_start > now() or v_end <= now()) then
    v_start := null;
    v_end := null;
  end if;

  if v_start is null then
    -- The calendar month is UTC, whatever the session's TimeZone.
    v_start := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
    v_end := v_start + interval '1 month';
  end if;

  period_start := v_start;
  period_end := v_end;
  return next;
end;
$$;

revoke all on function public.ai_month_period(uuid, uuid, boolean) from public;
revoke all on function public.ai_month_period(uuid, uuid, boolean) from anon;
revoke all on function public.ai_month_period(uuid, uuid, boolean) from authenticated;
revoke all on function public.ai_month_period(uuid, uuid, boolean) from service_role;

-- The pool scope answers only the mirror period, else the calendar month.
create or replace function public.ai_pool_month_period(
  p_pool_id uuid,
  p_livemode boolean
)
returns table (period_start timestamptz, period_end timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start timestamptz;
  v_end timestamptz;
begin
  select subscription.current_period_start, subscription.current_period_end
    into v_start, v_end
  from public.billing_subscriptions as subscription
  where subscription.licence_pool_id = p_pool_id
    and subscription.livemode = coalesce(p_livemode, false)
    and subscription.status in ('active', 'trialing', 'past_due')
    and subscription.current_period_start is not null
    and subscription.current_period_end is not null
  order by subscription.current_period_start desc
  limit 1;

  if v_start is not null and (v_start > now() or v_end <= now()) then
    v_start := null;
    v_end := null;
  end if;

  if v_start is null then
    -- The calendar month is UTC, whatever the session's TimeZone.
    v_start := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
    v_end := v_start + interval '1 month';
  end if;

  period_start := v_start;
  period_end := v_end;
  return next;
end;
$$;

revoke all on function public.ai_pool_month_period(uuid, boolean) from public;
revoke all on function public.ai_pool_month_period(uuid, boolean) from anon;
revoke all on function public.ai_pool_month_period(uuid, boolean) from authenticated;
revoke all on function public.ai_pool_month_period(uuid, boolean) from service_role;

-- ==========================================================
-- 7. The allowance: the pool, its tier quota and the month's paid bound.
--
--    The return column changes from `daily_limit` to `month_limit`, so the
--    function is dropped and recreated. Its one reader is the reserve; the read
--    RPC uses it too.
-- ==========================================================
drop function if exists public.ai_budget_allowance(uuid, uuid, boolean);

create or replace function public.ai_budget_allowance(
  p_actor uuid,
  p_org_id uuid,
  p_livemode boolean
)
returns table (pool_id uuid, quota integer, month_limit bigint)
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
    raise exception 'ai_budget_allowance requires an explicit actor' using errcode = '28000';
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
        and licence_limit.limit_key = 'max_ai_tokens_per_month'
    ),
    0
  );

  if v_quota = -1 then
    month_limit := -1;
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
    month_limit := v_seats::bigint * v_quota;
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
-- 8. The ledger writer keeps its daily record and moves to the monthly key.
--    `accepted` stays informational; the enforcement is the reserve below.
-- ==========================================================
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

  insert into public.user_daily_activity as activity
    (user_id, date, ai_input_tokens, ai_output_tokens)
  select p_actor, v_day, v_input, v_output
  on conflict (user_id, date) do update
    set ai_input_tokens = activity.ai_input_tokens + excluded.ai_input_tokens,
        ai_output_tokens = activity.ai_output_tokens + excluded.ai_output_tokens
  returning activity.ai_input_tokens, activity.ai_output_tokens into input_total, output_total;

  if not found then
    raise exception 'reserve_ai_tokens wrote no row' using errcode = 'P0001';
  end if;

  accepted := p_limit = -1 or input_total + output_total <= p_limit;

  -- The licence is derived from the actor's own membership and assignment,
  -- never from a caller-supplied pool or quota.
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
     and quota.limit_key = 'max_ai_tokens_per_month'
    where member.organization_id = p_org_id
      and member.user_id = p_actor
    limit 1;

    if v_pool_id is not null then
      v_increment := v_input + v_output;
      v_previous_total := input_total + output_total - v_increment;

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
-- 9. The hold against every window.
--
--    The member lock comes first and the pool lock second, and the settle takes
--    the same order, so there is no cycle. Under both locks the reserve reads
--    each active window's `used` and its open holds, and holds the least of the
--    per-request cap, every bounded window's remainder and the member's
--    per-pool capacity.
--
--    A refusal writes nothing: a spent window must not be opened by the request
--    that was refused. The prompt refusal is `P0002` (the route answers 422);
--    zero rows stay the spent-budget answer (429).
-- ==========================================================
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
  -- reserve, a 16 000-token output ceiling and margin.
  v_cap constant bigint := 32768;
  -- The smallest answer the clamp can produce; a hold that cannot pay for the
  -- prompt and this much output cannot bound the request.
  v_min_output constant integer := 256;
  -- Three open holds per member: a client that could create many small holds
  -- would amplify writes and pay a slow sum() on every read of a window.
  v_open_hold_cap constant integer := 3;
  -- A remainder under this is a refusal, not a 256-token answer the clamp would
  -- truncate anyway.
  v_min constant bigint := 1024;
  v_day date := (now() at time zone 'utc')::date;
  v_expires timestamptz := now() + interval '15 minutes';
  -- No prompt estimate is a caller fault, not a free hold: -1 fails closed.
  v_prompt integer := coalesce(p_prompt_tokens, -1);
  v_limit bigint := coalesce(p_limit, 0);
  v_share bigint;
  v_pool_id uuid;
  v_quota integer;
  v_pool_month bigint;
  -- The member's month anchor, and the member's own active rows.
  v_month_start timestamptz;
  v_month_end timestamptz;
  v_pool_month_start timestamptz;
  v_pool_month_end timestamptz;
  v_member_session_id uuid;
  v_member_session_end timestamptz;
  v_member_session_used bigint;
  v_member_week_id uuid;
  v_member_week_end timestamptz;
  v_member_week_used bigint;
  v_member_month_id uuid;
  v_member_month_anchor timestamptz;
  v_member_month_end timestamptz;
  v_member_month_used bigint;
  v_pool_session_id uuid;
  v_pool_session_used bigint;
  v_pool_week_id uuid;
  v_pool_week_used bigint;
  v_pool_month_id uuid;
  v_pool_month_anchor timestamptz;
  v_pool_month_used bigint;
  v_pool_month_end_row timestamptz;
  v_held bigint;
  v_open_holds integer;
  v_reserved bigint;
  v_hold_id uuid;
  -- The instant read after both locks. `now()` is the transaction start, which
  -- precedes a lock wait, so a waiter could miss a window a later transaction
  -- committed while it waited.
  v_now timestamptz;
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
    hashtextextended('ai_budget_user:' || p_actor::text, 0)
  );

  -- Under the member lock, so two reserves for one member cannot both pass.
  select count(*)::integer
    into v_open_holds
  from public.ai_token_reservations as hold
  where hold.user_id = p_actor
    and hold.expires_at > now();
  if v_open_holds >= v_open_hold_cap then
    return;
  end if;

  select allowance.pool_id, allowance.quota, allowance.month_limit
    into v_pool_id, v_quota, v_pool_month
  from public.ai_budget_allowance(p_actor, p_org_id, p_livemode) as allowance;

  select period.period_start, period.period_end
    into v_month_start, v_month_end
  from public.ai_month_period(p_actor, p_org_id, p_livemode) as period;

  if v_pool_id is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('ai_budget_pool:' || v_pool_id::text, 0)
    );

    select period.period_start, period.period_end
      into v_pool_month_start, v_pool_month_end
    from public.ai_pool_month_period(v_pool_id, p_livemode) as period;
  end if;

  -- Both locks are held now, so this instant orders every window a competing
  -- reserve committed before it released them. The transaction start would not:
  -- it is fixed at `BEGIN`, which can precede the wait for the lock.
  v_now := clock_timestamp();

  -- The active member rows and their open holds. The active test is strict at
  -- the end: a row that ends exactly at `v_now` is closed, so the next
  -- reservation opens a new window instead of straddling both.
  select usage_window.id, usage_window.used
    into v_member_session_id, v_member_session_used
  from public.ai_usage_windows as usage_window
  where usage_window.user_id = p_actor
    and usage_window.kind = 'session'
    and usage_window.anchor_start <= v_now
    and usage_window.anchor_end > v_now
  limit 1;
  select coalesce(sum(hold.reserved), 0)::bigint
    into v_held
  from public.ai_token_reservation_windows as hold
  where hold.window_id = v_member_session_id
    and hold.expires_at > now();
  v_member_session_used := coalesce(v_member_session_used, 0) + v_held;

  select usage_window.id, usage_window.used
    into v_member_week_id, v_member_week_used
  from public.ai_usage_windows as usage_window
  where usage_window.user_id = p_actor
    and usage_window.kind = 'week'
    and usage_window.anchor_start <= v_now
    and usage_window.anchor_end > v_now
  limit 1;
  select coalesce(sum(hold.reserved), 0)::bigint
    into v_held
  from public.ai_token_reservation_windows as hold
  where hold.window_id = v_member_week_id
    and hold.expires_at > now();
  v_member_week_used := coalesce(v_member_week_used, 0) + v_held;

  select usage_window.id, usage_window.anchor_start, usage_window.used
    into v_member_month_id, v_member_month_anchor, v_member_month_used
  from public.ai_usage_windows as usage_window
  where usage_window.user_id = p_actor
    and usage_window.kind = 'month'
    and usage_window.anchor_start <= v_now
    and usage_window.anchor_end > v_now
  limit 1;
  select coalesce(sum(hold.reserved), 0)::bigint
    into v_held
  from public.ai_token_reservation_windows as hold
  where hold.window_id = v_member_month_id
    and hold.expires_at > now();
  v_member_month_used := coalesce(v_member_month_used, 0) + v_held;

  -- The per-request cap bounds one request whatever the plan.
  v_reserved := v_cap;

  -- The member's own month. `-1` is unlimited and drops the term.
  if v_limit <> -1 then
    v_reserved := least(v_reserved, greatest(v_limit - v_member_month_used, 0));
  end if;

  v_share := public.ai_window_limit(v_limit, 'session');
  if v_share <> -1 then
    v_reserved := least(v_reserved, greatest(v_share - v_member_session_used, 0));
  end if;

  v_share := public.ai_window_limit(v_limit, 'week');
  if v_share <> -1 then
    v_reserved := least(v_reserved, greatest(v_share - v_member_week_used, 0));
  end if;

  if v_pool_id is not null then
    select usage_window.id, usage_window.used
      into v_pool_session_id, v_pool_session_used
    from public.ai_usage_windows as usage_window
    where usage_window.pool_id = v_pool_id
      and usage_window.kind = 'session'
      and usage_window.anchor_start <= v_now
      and usage_window.anchor_end > v_now
    limit 1;
    select coalesce(sum(hold.reserved), 0)::bigint
      into v_held
    from public.ai_token_reservation_windows as hold
    where hold.window_id = v_pool_session_id
      and hold.expires_at > now();
    v_pool_session_used := coalesce(v_pool_session_used, 0) + v_held;

    select usage_window.id, usage_window.used
      into v_pool_week_id, v_pool_week_used
    from public.ai_usage_windows as usage_window
    where usage_window.pool_id = v_pool_id
      and usage_window.kind = 'week'
      and usage_window.anchor_start <= v_now
      and usage_window.anchor_end > v_now
    limit 1;
    select coalesce(sum(hold.reserved), 0)::bigint
      into v_held
    from public.ai_token_reservation_windows as hold
    where hold.window_id = v_pool_week_id
      and hold.expires_at > now();
    v_pool_week_used := coalesce(v_pool_week_used, 0) + v_held;

    select usage_window.id, usage_window.anchor_start, usage_window.used
      into v_pool_month_id, v_pool_month_anchor, v_pool_month_used
    from public.ai_usage_windows as usage_window
    where usage_window.pool_id = v_pool_id
      and usage_window.kind = 'month'
      and usage_window.anchor_start <= v_now
      and usage_window.anchor_end > v_now
    limit 1;
    select coalesce(sum(hold.reserved), 0)::bigint
      into v_held
    from public.ai_token_reservation_windows as hold
    where hold.window_id = v_pool_month_id
      and hold.expires_at > now();
    v_pool_month_used := coalesce(v_pool_month_used, 0) + v_held;

    -- The licence's own month: the paid seats times the tier's monthly quota.
    if v_pool_month <> -1 then
      v_reserved := least(v_reserved, greatest(v_pool_month - v_pool_month_used, 0));
    end if;

    v_share := public.ai_window_limit(v_pool_month, 'session');
    if v_share <> -1 then
      v_reserved := least(v_reserved, greatest(v_share - v_pool_session_used, 0));
    end if;

    v_share := public.ai_window_limit(v_pool_month, 'week');
    if v_share <> -1 then
      v_reserved := least(v_reserved, greatest(v_share - v_pool_week_used, 0));
    end if;

    -- At most one tier quota per member per month on this pool: a larger
    -- personal plan cannot reserve more than the licence tier. The month total
    -- already carries the member's open holds, so this term subtracts it once.
    if v_quota <> -1 then
      v_reserved := least(
        v_reserved,
        greatest(v_quota - least(v_member_month_used, v_quota), 0)
      );
    end if;
  end if;

  -- Nothing useful to hold: the caller is refused without a window and without
  -- a hold. A remainder under the minimum is a refusal, not a tiny reservation.
  if v_reserved < v_min then
    return;
  end if;

  -- The hold must pay for the prompt and the smallest answer (#1712 F3).
  if v_prompt + v_min_output > v_reserved then
    raise exception 'reserve_ai_budget: the prompt does not fit the remaining budget'
      using errcode = 'P0002';
  end if;

  -- The member's month row. A new period that starts later than the active row
  -- closes the older one at that start; the older row keeps its `used`, and the
  -- holds that name it still charge it. A period that moves backwards keeps the
  -- active row: one row is active at a time, and a retracted anchor never opens
  -- a second window over the same instant.
  if v_member_month_id is null then
    insert into public.ai_usage_windows (user_id, kind, anchor_start, anchor_end)
    values (p_actor, 'month', v_month_start, v_month_end)
    on conflict (user_id, kind, anchor_start) where user_id is not null do nothing;
    select usage_window.id, usage_window.anchor_end
      into v_member_month_id, v_member_month_end
    from public.ai_usage_windows as usage_window
    where usage_window.user_id = p_actor
      and usage_window.kind = 'month'
      and usage_window.anchor_start = v_month_start;
    -- A row left closed by an earlier rollover at the same anchor reopens
    -- instead of blocking the month, because no other month row is active here.
    if v_member_month_end <= now() then
      update public.ai_usage_windows
      set anchor_end = v_month_end
      where id = v_member_month_id;
    end if;
  elsif v_month_start > v_member_month_anchor then
    update public.ai_usage_windows as usage_window
    set anchor_end = least(usage_window.anchor_end, v_month_start)
    where usage_window.id = v_member_month_id
      and usage_window.anchor_end > v_month_start;
    insert into public.ai_usage_windows (user_id, kind, anchor_start, anchor_end)
    values (p_actor, 'month', v_month_start, v_month_end)
    on conflict (user_id, kind, anchor_start) where user_id is not null do nothing;
    select usage_window.id, usage_window.anchor_end
      into v_member_month_id, v_member_month_end
    from public.ai_usage_windows as usage_window
    where usage_window.user_id = p_actor
      and usage_window.kind = 'month'
      and usage_window.anchor_start = v_month_start;
    if v_member_month_end <= now() then
      update public.ai_usage_windows
      set anchor_end = v_month_end
      where id = v_member_month_id;
    end if;
  end if;

  if v_member_session_id is null then
    insert into public.ai_usage_windows (user_id, kind, anchor_start, anchor_end)
    values (p_actor, 'session', v_now, v_now + interval '5 hours')
    on conflict (user_id, kind, anchor_start) where user_id is not null do nothing;
    select usage_window.id into v_member_session_id
    from public.ai_usage_windows as usage_window
    where usage_window.user_id = p_actor
      and usage_window.kind = 'session'
      and usage_window.anchor_start = v_now;
  end if;

  if v_member_week_id is null then
    insert into public.ai_usage_windows (user_id, kind, anchor_start, anchor_end)
    values (p_actor, 'week', v_now, v_now + interval '7 days')
    on conflict (user_id, kind, anchor_start) where user_id is not null do nothing;
    select usage_window.id into v_member_week_id
    from public.ai_usage_windows as usage_window
    where usage_window.user_id = p_actor
      and usage_window.kind = 'week'
      and usage_window.anchor_start = v_now;
  end if;

  if v_pool_id is not null then
    if v_pool_month_id is null then
      insert into public.ai_usage_windows (pool_id, kind, anchor_start, anchor_end)
      values (v_pool_id, 'month', v_pool_month_start, v_pool_month_end)
      on conflict (pool_id, kind, anchor_start) where pool_id is not null do nothing;
      select usage_window.id, usage_window.anchor_end
        into v_pool_month_id, v_pool_month_end_row
      from public.ai_usage_windows as usage_window
      where usage_window.pool_id = v_pool_id
        and usage_window.kind = 'month'
        and usage_window.anchor_start = v_pool_month_start;
      if v_pool_month_end_row <= now() then
        update public.ai_usage_windows
        set anchor_end = v_pool_month_end
        where id = v_pool_month_id;
      end if;
    elsif v_pool_month_start > v_pool_month_anchor then
      update public.ai_usage_windows as usage_window
      set anchor_end = least(usage_window.anchor_end, v_pool_month_start)
      where usage_window.id = v_pool_month_id
        and usage_window.anchor_end > v_pool_month_start;
      insert into public.ai_usage_windows (pool_id, kind, anchor_start, anchor_end)
      values (v_pool_id, 'month', v_pool_month_start, v_pool_month_end)
      on conflict (pool_id, kind, anchor_start) where pool_id is not null do nothing;
      select usage_window.id, usage_window.anchor_end
        into v_pool_month_id, v_pool_month_end_row
      from public.ai_usage_windows as usage_window
      where usage_window.pool_id = v_pool_id
        and usage_window.kind = 'month'
        and usage_window.anchor_start = v_pool_month_start;
      if v_pool_month_end_row <= now() then
        update public.ai_usage_windows
        set anchor_end = v_pool_month_end
        where id = v_pool_month_id;
      end if;
    end if;

    if v_pool_session_id is null then
      insert into public.ai_usage_windows (pool_id, kind, anchor_start, anchor_end)
      values (v_pool_id, 'session', v_now, v_now + interval '5 hours')
      on conflict (pool_id, kind, anchor_start) where pool_id is not null do nothing;
      select usage_window.id into v_pool_session_id
      from public.ai_usage_windows as usage_window
      where usage_window.pool_id = v_pool_id
        and usage_window.kind = 'session'
        and usage_window.anchor_start = v_now;
    end if;

    if v_pool_week_id is null then
      insert into public.ai_usage_windows (pool_id, kind, anchor_start, anchor_end)
      values (v_pool_id, 'week', v_now, v_now + interval '7 days')
      on conflict (pool_id, kind, anchor_start) where pool_id is not null do nothing;
      select usage_window.id into v_pool_week_id
      from public.ai_usage_windows as usage_window
      where usage_window.pool_id = v_pool_id
        and usage_window.kind = 'week'
        and usage_window.anchor_start = v_now;
    end if;
  end if;

  insert into public.ai_token_reservations
    (user_id, organization_id, pool_id, day, reserved, expires_at)
  values (
    p_actor,
    case when v_pool_id is null then null else p_org_id end,
    v_pool_id,
    v_day,
    v_reserved,
    v_expires
  )
  returning id into v_hold_id;

  insert into public.ai_token_reservation_windows
    (reservation_id, window_id, reserved, expires_at)
  values
    (v_hold_id, v_member_session_id, v_reserved, v_expires),
    (v_hold_id, v_member_week_id, v_reserved, v_expires),
    (v_hold_id, v_member_month_id, v_reserved, v_expires);

  if v_pool_id is not null then
    insert into public.ai_token_reservation_windows
      (reservation_id, window_id, reserved, expires_at)
    values
      (v_hold_id, v_pool_session_id, v_reserved, v_expires),
      (v_hold_id, v_pool_week_id, v_reserved, v_expires),
      (v_hold_id, v_pool_month_id, v_reserved, v_expires);
  end if;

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
-- 10. The settle charges the windows the hold names.
--
--     Order: the member advisory lock, the pool lock, then the reservation row.
--     The locks come first so the stale delete cannot deadlock with another
--     settle that already holds a reservation row lock, and so no reserve can
--     read headroom this settle is about to consume. The window ids are captured
--     before the cascade removes the hold rows.
--
--     A settle after a session reset, a week reset or a period rollover still
--     charges the window that paid for the stream, because it names the row.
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
  v_pool_id uuid;
  v_user_id uuid;
  v_day date;
  v_reserved bigint;
  v_window_ids uuid[];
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

  -- The pool id comes from a plain read, so the locks can follow the reserve's
  -- member-then-pool order before this transaction touches another row.
  select hold.pool_id
    into v_pool_id
  from public.ai_token_reservations as hold
  where hold.id = p_reservation_id
    and hold.user_id = p_actor;

  perform pg_advisory_xact_lock(
    hashtextextended('ai_budget_user:' || p_actor::text, 0)
  );
  if v_pool_id is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('ai_budget_pool:' || v_pool_id::text, 0)
    );
  end if;

  -- The scoped delete is the idempotency: a second call, or another actor's id,
  -- matches no row and charges nothing.
  select coalesce(array_agg(hold.window_id), '{}'::uuid[])
    into v_window_ids
  from public.ai_token_reservation_windows as hold
  where hold.reservation_id = p_reservation_id;

  delete from public.ai_token_reservations as hold
  where hold.id = p_reservation_id
    and hold.user_id = p_actor
  returning hold.user_id, hold.day, hold.reserved
  into v_user_id, v_day, v_reserved;

  -- A crashed stream leaves an inert row. The next settle by the same actor
  -- clears it; the TTL filter already keeps it out of every read.
  delete from public.ai_token_reservations as stale
  where stale.user_id = p_actor
    and stale.expires_at <= now();

  if v_user_id is null then
    return;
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

    -- Every window the hold names grows by the same charge: the reservation
    -- held the same amount against each of them.
    update public.ai_usage_windows as usage_window
    set used = usage_window.used + v_charge
    where usage_window.id = any(v_window_ids);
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

  -- The daily pool record stays as the raw history; nothing reads it for
  -- enforcement after #1721 (the windows bound the pool).
  if v_pool_id is not null and v_charge > 0 then
    select coalesce(licence_limit.limit_value, 0)
      into v_quota
    from public.org_seat_pools as pool
    left join public.plan_limits as licence_limit
      on licence_limit.plan_key = pool.plan_key
     and licence_limit.limit_key = 'max_ai_tokens_per_month'
    where pool.id = v_pool_id;

    v_previous_total := input_total + output_total - v_input_charge - v_output_charge;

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
-- 11. The read: every window for the member, and for the pool when seated.
--
--     `used` is the charged total plus the open holds, so the chat badge, the
--     seats card and the reserve agree while a stream is in flight. Three member
--     rows always come back; a window with no active row reports `used = 0` and
--     no reset time (the month still reports the period end). The function
--     writes nothing and takes the actor explicitly.
-- ==========================================================
create or replace function public.read_ai_usage_windows(
  p_actor uuid,
  p_org_id uuid,
  p_livemode boolean,
  p_limit integer
)
returns table (
  scope_kind text,
  scope_id uuid,
  kind text,
  used bigint,
  limit_value bigint,
  resets_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_scope_id uuid;
  v_limit bigint;
  v_month_start timestamptz;
  v_month_end timestamptz;
  v_pool_id uuid;
  v_quota integer;
  v_pool_month bigint;
  v_pool_month_start timestamptz;
  v_pool_month_end timestamptz;
  v_row_id uuid;
  v_row_used bigint;
  v_row_end timestamptz;
  v_held bigint;
begin
  if p_actor is null then
    raise exception 'read_ai_usage_windows requires an explicit actor'
      using errcode = '28000';
  end if;

  select period.period_start, period.period_end
    into v_month_start, v_month_end
  from public.ai_month_period(p_actor, p_org_id, p_livemode) as period;

  foreach v_kind in array array['session', 'week', 'month'] loop
    v_row_id := null;
    v_row_used := null;
    v_row_end := null;
    v_held := 0;

    select usage_window.id, usage_window.used, usage_window.anchor_end
      into v_row_id, v_row_used, v_row_end
    from public.ai_usage_windows as usage_window
    where usage_window.user_id = p_actor
      and usage_window.kind = v_kind
      and usage_window.anchor_start <= now()
      and usage_window.anchor_end > now()
    limit 1;

    if v_row_id is not null then
      select coalesce(sum(hold.reserved), 0)::bigint
        into v_held
      from public.ai_token_reservation_windows as hold
      where hold.window_id = v_row_id
        and hold.expires_at > now();
    end if;

    scope_kind := 'member';
    scope_id := p_actor;
    kind := v_kind;
    used := coalesce(v_row_used, 0) + v_held;
    limit_value := public.ai_window_limit(p_limit::bigint, v_kind);
    if v_kind = 'month' then
      resets_at := v_month_end;
    else
      resets_at := v_row_end;
    end if;
    return next;
  end loop;

  select allowance.pool_id, allowance.quota, allowance.month_limit
    into v_pool_id, v_quota, v_pool_month
  from public.ai_budget_allowance(p_actor, p_org_id, p_livemode) as allowance;

  if v_pool_id is null then
    return;
  end if;

  select period.period_start, period.period_end
    into v_pool_month_start, v_pool_month_end
  from public.ai_pool_month_period(v_pool_id, p_livemode) as period;

  foreach v_kind in array array['session', 'week', 'month'] loop
    v_row_id := null;
    v_row_used := null;
    v_row_end := null;
    v_held := 0;

    select usage_window.id, usage_window.used, usage_window.anchor_end
      into v_row_id, v_row_used, v_row_end
    from public.ai_usage_windows as usage_window
    where usage_window.pool_id = v_pool_id
      and usage_window.kind = v_kind
      and usage_window.anchor_start <= now()
      and usage_window.anchor_end > now()
    limit 1;

    if v_row_id is not null then
      select coalesce(sum(hold.reserved), 0)::bigint
        into v_held
      from public.ai_token_reservation_windows as hold
      where hold.window_id = v_row_id
        and hold.expires_at > now();
    end if;

    scope_kind := 'pool';
    scope_id := v_pool_id;
    kind := v_kind;
    used := coalesce(v_row_used, 0) + v_held;
    limit_value := public.ai_window_limit(v_pool_month, v_kind);
    if v_kind = 'month' then
      resets_at := v_pool_month_end;
    else
      resets_at := v_row_end;
    end if;
    return next;
  end loop;
end;
$$;

revoke all on function public.read_ai_usage_windows(uuid, uuid, boolean, integer) from public;
revoke all on function public.read_ai_usage_windows(uuid, uuid, boolean, integer) from anon;
revoke all on function public.read_ai_usage_windows(uuid, uuid, boolean, integer) from authenticated;
revoke all on function public.read_ai_usage_windows(uuid, uuid, boolean, integer) from service_role;
grant execute on function public.read_ai_usage_windows(uuid, uuid, boolean, integer) to service_role;

-- ==========================================================
-- 12. The old pre-stream read is gone: `read_ai_usage_windows` replaces it, and
--     a client-callable daily read beside it would be a second, stale truth.
-- ==========================================================
drop function if exists public.seat_pool_token_usage(uuid, boolean);

-- ==========================================================
-- 13. Closing guard: the shapes, the grants and the properties the services
--     rely on. Behaviour lives in the integration suite.
-- ==========================================================
do $$
declare
  v_proc pg_proc;
  v_body text;
  v_count integer;
  v_def text;
  v_value bigint;
  v_pool_scope uuid;
begin
  -- The two tables and their scope rules.
  if to_regclass('public.ai_usage_windows') is null then
    raise exception 'guard: ai_usage_windows is missing';
  end if;
  if to_regclass('public.ai_token_reservation_windows') is null then
    raise exception 'guard: ai_token_reservation_windows is missing';
  end if;

  select count(*) into v_count
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'ai_usage_windows'
    and (column_name, data_type, is_nullable) in (
      ('id', 'uuid', 'NO'),
      ('user_id', 'uuid', 'YES'),
      ('pool_id', 'uuid', 'YES'),
      ('kind', 'text', 'NO'),
      ('anchor_start', 'timestamp with time zone', 'NO'),
      ('anchor_end', 'timestamp with time zone', 'NO'),
      ('used', 'bigint', 'NO')
    );
  if v_count <> 7 then
    raise exception 'guard: ai_usage_windows lost a column or its NOT NULL';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ai_usage_windows'::regclass
      and contype = 'c'
      and conname = 'ai_usage_windows_one_scope'
  ) then
    raise exception 'guard: ai_usage_windows does not require exactly one scope';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ai_usage_windows'::regclass
      and contype = 'c'
      and conname = 'ai_usage_windows_forward'
  ) then
    raise exception 'guard: ai_usage_windows does not require a forward window';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ai_usage_windows'::regclass
      and contype = 'f'
      and confrelid = 'public.profiles'::regclass
      and confdeltype = 'c'
  ) then
    raise exception 'guard: ai_usage_windows is not on delete cascade from profiles';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ai_usage_windows'::regclass
      and contype = 'f'
      and confrelid = 'public.org_seat_pools'::regclass
      and confdeltype = 'c'
  ) then
    raise exception 'guard: ai_usage_windows is not on delete cascade from the pool';
  end if;

  select pg_get_indexdef(indexrelid) into v_def
  from pg_index
  where indexrelid = to_regclass('public.ai_usage_windows_user_anchor');
  if v_def is null or position('(user_id, kind, anchor_start)' in v_def) = 0 then
    raise exception 'guard: ai_usage_windows_user_anchor is missing or wrong';
  end if;
  select pg_get_indexdef(indexrelid) into v_def
  from pg_index
  where indexrelid = to_regclass('public.ai_usage_windows_pool_anchor');
  if v_def is null or position('(pool_id, kind, anchor_start)' in v_def) = 0 then
    raise exception 'guard: ai_usage_windows_pool_anchor is missing or wrong';
  end if;

  select count(*) into v_count
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'ai_token_reservation_windows'
    and (column_name, data_type, is_nullable) in (
      ('reservation_id', 'uuid', 'NO'),
      ('window_id', 'uuid', 'NO'),
      ('reserved', 'bigint', 'NO'),
      ('expires_at', 'timestamp with time zone', 'NO')
    );
  if v_count <> 4 then
    raise exception 'guard: ai_token_reservation_windows lost a column or its NOT NULL';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ai_token_reservation_windows'::regclass
      and contype = 'p'
      and position('(reservation_id, window_id)' in pg_get_constraintdef(oid)) > 0
  ) then
    raise exception 'guard: ai_token_reservation_windows primary key is wrong';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ai_token_reservation_windows'::regclass
      and contype = 'f'
      and confrelid = 'public.ai_token_reservations'::regclass
      and confdeltype = 'c'
  ) then
    raise exception 'guard: the hold rows are not on delete cascade from the reservation';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ai_token_reservation_windows'::regclass
      and contype = 'f'
      and confrelid = 'public.ai_usage_windows'::regclass
      and confdeltype = 'c'
  ) then
    raise exception 'guard: the hold rows are not on delete cascade from the window';
  end if;
  if to_regclass('public.ai_token_reservation_windows_window') is null then
    raise exception 'guard: ai_token_reservation_windows_window is missing';
  end if;

  -- No client role touches either table; service_role reads only.
  if (select relrowsecurity from pg_class where oid = 'public.ai_usage_windows'::regclass) is not true then
    raise exception 'guard: ai_usage_windows must enable RLS';
  end if;
  if (select relrowsecurity from pg_class where oid = 'public.ai_token_reservation_windows'::regclass) is not true then
    raise exception 'guard: ai_token_reservation_windows must enable RLS';
  end if;
  if exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename in ('ai_usage_windows', 'ai_token_reservation_windows')
  ) then
    raise exception 'guard: the window tables must have no policy';
  end if;
  if has_table_privilege('authenticated', 'public.ai_usage_windows', 'SELECT')
     or has_table_privilege('authenticated', 'public.ai_token_reservation_windows', 'SELECT') then
    raise exception 'guard: authenticated can read the window tables';
  end if;
  if has_table_privilege('anon', 'public.ai_usage_windows', 'SELECT')
     or has_table_privilege('anon', 'public.ai_token_reservation_windows', 'SELECT') then
    raise exception 'guard: anon can read the window tables';
  end if;
  if not has_table_privilege('service_role', 'public.ai_usage_windows', 'SELECT')
     or not has_table_privilege('service_role', 'public.ai_token_reservation_windows', 'SELECT') then
    raise exception 'guard: service_role lost SELECT on the window tables';
  end if;
  if has_table_privilege('service_role', 'public.ai_usage_windows', 'INSERT')
     or has_table_privilege('service_role', 'public.ai_usage_windows', 'UPDATE')
     or has_table_privilege('service_role', 'public.ai_usage_windows', 'DELETE')
     or has_table_privilege('service_role', 'public.ai_token_reservation_windows', 'INSERT')
     or has_table_privilege('service_role', 'public.ai_token_reservation_windows', 'UPDATE')
     or has_table_privilege('service_role', 'public.ai_token_reservation_windows', 'DELETE') then
    raise exception 'guard: service_role must only read the window tables';
  end if;

  -- The share derivation.
  if to_regprocedure('public.ai_window_limit(bigint, text)') is null then
    raise exception 'guard: ai_window_limit is missing';
  end if;
  select * into v_proc from pg_proc where oid = 'public.ai_window_limit(bigint, text)'::regprocedure;
  if v_proc.provolatile <> 'i' then
    raise exception 'guard: ai_window_limit must be immutable';
  end if;
  if public.ai_window_limit(3000000, 'session') <> 150000
     or public.ai_window_limit(3000000, 'week') <> 900000
     or public.ai_window_limit(3000000, 'month') <> 3000000
     or public.ai_window_limit(-1, 'week') <> -1
     or public.ai_window_limit(0, 'session') <> 0 then
    raise exception 'guard: ai_window_limit returns the wrong share';
  end if;

  -- The month anchor and the read are definer functions with an empty
  -- search_path, and the read is service_role only.
  if to_regprocedure('public.ai_month_period(uuid, uuid, boolean)') is null then
    raise exception 'guard: ai_month_period is missing';
  end if;
  if to_regprocedure('public.ai_pool_month_period(uuid, boolean)') is null then
    raise exception 'guard: ai_pool_month_period is missing';
  end if;
  if to_regprocedure('public.read_ai_usage_windows(uuid, uuid, boolean, integer)') is null then
    raise exception 'guard: read_ai_usage_windows is missing';
  end if;
  select * into v_proc
  from pg_proc
  where oid = 'public.read_ai_usage_windows(uuid, uuid, boolean, integer)'::regprocedure;
  if not v_proc.prosecdef then
    raise exception 'guard: read_ai_usage_windows must be security definer';
  end if;
  if not exists (
    select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
  ) then
    raise exception 'guard: read_ai_usage_windows must pin an empty search_path';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.read_ai_usage_windows(uuid, uuid, boolean, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: service_role cannot execute read_ai_usage_windows';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.read_ai_usage_windows(uuid, uuid, boolean, integer)',
    'EXECUTE'
  ) or has_function_privilege(
    'anon',
    'public.read_ai_usage_windows(uuid, uuid, boolean, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: a client role can execute read_ai_usage_windows';
  end if;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('ai_usage_windows' in v_body) = 0
     or position('ai_token_reservation_windows' in v_body) = 0
     or position('expires_at > now()' in v_body) = 0 then
    raise exception 'guard: read_ai_usage_windows does not add the open holds';
  end if;
  if position('ai_month_period' in v_body) = 0
     or position('ai_pool_month_period' in v_body) = 0
     or position('ai_window_limit' in v_body) = 0 then
    raise exception 'guard: read_ai_usage_windows does not derive the period and the limits';
  end if;

  -- A member with no subscription and no seat still gets the three member rows.
  v_pool_scope := gen_random_uuid();
  select count(*) into v_count
  from public.read_ai_usage_windows(v_pool_scope, null, false, 3000000) as usage;
  if v_count <> 3 then
    raise exception 'guard: read_ai_usage_windows did not answer three member rows';
  end if;
  select usage.limit_value into v_value
  from public.read_ai_usage_windows(v_pool_scope, null, false, 3000000) as usage
  where usage.kind = 'session';
  if v_value <> 150000 then
    raise exception 'guard: the read does not derive the session share';
  end if;

  -- The reserve: service_role only, the actor explicit, the lock order, every
  -- window, the strict active test, the caps and the prompt refusal.
  select * into v_proc
  from pg_proc
  where oid = 'public.reserve_ai_budget(uuid, uuid, boolean, integer, integer)'::regprocedure;
  if not v_proc.prosecdef then
    raise exception 'guard: reserve_ai_budget must be security definer';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.reserve_ai_budget(uuid, uuid, boolean, integer, integer)',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated must not execute reserve_ai_budget';
  end if;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('ai_usage_windows' in v_body) = 0
     or position('ai_token_reservation_windows' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget does not hold against the windows';
  end if;
  if position('v_now timestamptz;' in v_body) = 0
     or position('v_now := clock_timestamp();' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget does not capture the clock after its locks';
  end if;
  if position('anchor_end > v_now' in v_body) = 0
     or position('anchor_start <= v_now' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget lost the strict active test';
  end if;
  if position('ai_month_period' in v_body) = 0
     or position('ai_pool_month_period' in v_body) = 0
     or position('ai_window_limit' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget does not derive the windows';
  end if;
  if position('ai_budget_user:' in v_body) = 0
     or position('ai_budget_pool:' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget lost its lock order';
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
  if position('v_min_output constant integer := 256' in v_body) = 0
     or position('errcode = ''p0002''' in v_body) = 0 then
    raise exception 'guard: reserve_ai_budget lost the prompt refusal';
  end if;

  -- The settle: locks first, then the hold, and the charge names the window.
  select * into v_proc
  from pg_proc
  where oid = 'public.settle_ai_budget(uuid, uuid, integer, integer)'::regprocedure;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('ai_token_reservation_windows' in v_body) = 0
     or position('any(v_window_ids)' in v_body) = 0 then
    raise exception 'guard: settle_ai_budget does not charge the hold''s windows';
  end if;
  if position('pg_advisory_xact_lock' in v_body) = 0
     or position('ai_budget_user:' in v_body) = 0
     or position('ai_budget_pool:' in v_body) = 0 then
    raise exception 'guard: settle_ai_budget lost the lock order';
  end if;
  if position('seat_pool_token_usage' in v_body) > 0 then
    raise exception 'guard: settle_ai_budget still reads the old daily bound';
  end if;

  -- The allowance answers the month, not the day.
  select * into v_proc
  from pg_proc
  where oid = 'public.ai_budget_allowance(uuid, uuid, boolean)'::regprocedure;
  v_body := regexp_replace(lower(v_proc.prosrc), '\s+', ' ', 'g');
  if position('max_ai_tokens_per_month' in v_body) = 0 then
    raise exception 'guard: ai_budget_allowance still names the daily key';
  end if;
  if position('month_limit' in v_body) = 0 then
    raise exception 'guard: ai_budget_allowance does not answer the month';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'ai_token_reservations'
      and column_name = 'daily_limit'
  ) then
    raise exception 'guard: a daily limit column survived';
  end if;

  -- The old client-callable read is gone.
  if to_regprocedure('public.seat_pool_token_usage(uuid, boolean)') is not null then
    raise exception 'guard: seat_pool_token_usage still exists';
  end if;

  -- The catalogue moved, and the seven monthly values are exact.
  if exists (select 1 from public.limit_catalog where key = 'max_ai_tokens_per_day') then
    raise exception 'guard: limit_catalog still carries the daily key';
  end if;
  if not exists (select 1 from public.limit_catalog where key = 'max_ai_tokens_per_month') then
    raise exception 'guard: limit_catalog lost the monthly key';
  end if;
  if exists (
    select 1 from public.plan_limits where limit_key = 'max_ai_tokens_per_day'
  ) then
    raise exception 'guard: plan_limits still carries the daily key';
  end if;
  if exists (
    select 1 from public.entitlement_catalog where quota_limit_key = 'max_ai_tokens_per_day'
  ) then
    raise exception 'guard: entitlement_catalog still carries the daily key';
  end if;

  if (select limit_value from public.plan_limits where plan_key = 'free' and limit_key = 'max_ai_tokens_per_month') is distinct from 0
     or (select limit_value from public.plan_limits where plan_key = 'plus' and limit_key = 'max_ai_tokens_per_month') is distinct from 3000000
     or (select limit_value from public.plan_limits where plan_key = 'pro' and limit_key = 'max_ai_tokens_per_month') is distinct from 7500000
     or (select limit_value from public.plan_limits where plan_key = 'max' and limit_key = 'max_ai_tokens_per_month') is distinct from 15000000
     or (select limit_value from public.plan_limits where plan_key = 'ai_lite' and limit_key = 'max_ai_tokens_per_month') is distinct from 3000000
     or (select limit_value from public.plan_limits where plan_key = 'ai_pro' and limit_key = 'max_ai_tokens_per_month') is distinct from 9000000
     or (select limit_value from public.plan_limits where plan_key = 'ai_max' and limit_key = 'max_ai_tokens_per_month') is distinct from 30000000 then
    raise exception 'guard: a monthly plan value is wrong';
  end if;
end;
$$;
