-- ==========================================================
-- #1511 PR5: a seat pool moves to another licence tier in place.
--
-- A tier move rekeys the pool row (`org_seat_pools.plan_key`); it never creates
-- a second row and never changes `total` or `assigned`. The paid count and the
-- assignments stay, and only the per-seat daily quota and the provider price
-- change with the key.
--
-- The provider is moved first (a paid delta, or a schedule at the period end),
-- so the product row and the mirror must move together afterwards. One function
-- owns that write, fenced on the mirror generation the caller read before the
-- provider call:
--
--   * `missing`: the pool row no longer exists;
--   * `taken`: another pool of the organization already holds the target key,
--     so the `(organization_id, plan_key)` unique key would collide;
--   * `quantity_mismatch`: the caller's paid count differs from the pool's
--     total, which a tier move never changes, so both rows keep their values;
--   * `stale`: a webhook wrote a newer mirror snapshot while the change was in
--     flight, so nothing is written;
--   * `applied`: the mirror and the pool now name the target tier.
--
-- `security definer` with an empty `search_path`, and only `service_role` may
-- execute it: a signed-in user must not move a paid licence tier through
-- PostgREST.
-- ==========================================================

create or replace function public.apply_seat_pool_tier(
  p_pool_id uuid,
  p_subscription_id text,
  p_expected_generation bigint,
  p_target_plan_key text,
  p_target_price_id text,
  p_total integer
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pool_id uuid;
  v_organization_id uuid;
  v_total integer;
  v_mirror_id text;
begin
  -- The pool row lock serialises two tier moves of the same pool and the
  -- assignment trigger's capacity check.
  select id, organization_id, total
    into v_pool_id, v_organization_id, v_total
  from public.org_seat_pools
  where id = p_pool_id
  for update;

  if v_pool_id is null then
    return 'missing';
  end if;

  -- The row lock serialises the moves of this pool only. Two different pools of
  -- one organization can move to the same target, pass the check below one after
  -- the other and leave the second to raise the unique key. The advisory lock is
  -- keyed on the organization and the target, so the check and the rekey are
  -- atomic across pools; it is taken after the pool row lock so the two orders
  -- cannot deadlock.
  perform pg_advisory_xact_lock(
    hashtext(v_organization_id::text),
    hashtext(p_target_plan_key)
  );

  -- One pool per (organization, plan key). Answer the collision instead of
  -- letting the unique key raise, so the caller can log a guarded race.
  if exists (
    select 1
    from public.org_seat_pools
    where organization_id = v_organization_id
      and plan_key = p_target_plan_key
      and id <> p_pool_id
  ) then
    return 'taken';
  end if;

  -- A tier move never changes the paid count. A provider quantity that
  -- disagrees with the pool total is drift, not a move, so answer it before any
  -- write and let the caller log it for support.
  if p_total <> v_total then
    return 'quantity_mismatch';
  end if;

  -- The mirror moves only while it still carries the generation the caller
  -- read. A newer snapshot owns the row and this call writes nothing.
  update public.billing_subscriptions
     set plan_key = p_target_plan_key,
         price_id = p_target_price_id,
         snapshot_generation = snapshot_generation + 1
   where licence_pool_id = p_pool_id
     and stripe_subscription_id = p_subscription_id
     and snapshot_generation = p_expected_generation
     and status in ('active', 'trialing', 'past_due')
  returning stripe_subscription_id into v_mirror_id;

  if v_mirror_id is null then
    return 'stale';
  end if;

  -- Only after the fenced mirror write applied: the pool takes the target key
  -- and the live provider quantity. `total >= assigned` still holds because a
  -- tier move never changes the paid count.
  update public.org_seat_pools
     set plan_key = p_target_plan_key,
         total = p_total
   where id = p_pool_id;

  return 'applied';
end;
$$;

-- ==========================================================
-- The grant is the gate: `public` holds EXECUTE by default, so it is withdrawn
-- from every role and given back to `service_role` only.
-- ==========================================================
revoke execute on function public.apply_seat_pool_tier(uuid, text, bigint, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.apply_seat_pool_tier(uuid, text, bigint, text, text, integer)
  to service_role;

-- ==========================================================
-- Closing guard (R26): the shape, the lock, the fence, the collision answer, the
-- paid-count guard and the grant cannot drift. Behaviour — both rows rekey, a
-- stale generation, a taken target and a paid-count mismatch write nothing —
-- lives in `__tests__/integration/seat-pool-tier.test.ts`.
-- ==========================================================
do $$
declare
  v_definition text;
begin
  if to_regprocedure(
    'public.apply_seat_pool_tier(uuid,text,bigint,text,text,integer)'
  ) is null then
    raise exception 'apply_seat_pool_tier is missing';
  end if;

  if not (
    select p.prosecdef
    from pg_proc p
    where p.oid = 'public.apply_seat_pool_tier(uuid,text,bigint,text,text,integer)'::regprocedure
  ) then
    raise exception 'apply_seat_pool_tier must be security definer';
  end if;

  if not exists (
    select 1
    from pg_proc p
    cross join unnest(p.proconfig) as setting
    where p.oid = 'public.apply_seat_pool_tier(uuid,text,bigint,text,text,integer)'::regprocedure
      and setting = 'search_path=""'
  ) then
    raise exception 'apply_seat_pool_tier must pin an empty search_path';
  end if;

  v_definition := lower(
    pg_get_functiondef(
      'public.apply_seat_pool_tier(uuid,text,bigint,text,text,integer)'::regprocedure
    )
  );
  if position('for update' in v_definition) = 0 then
    raise exception 'apply_seat_pool_tier no longer locks the pool row';
  end if;
  if position('pg_advisory_xact_lock' in v_definition) = 0 then
    raise exception 'apply_seat_pool_tier lost its organization/target serialisation';
  end if;
  if position('snapshot_generation = p_expected_generation' in v_definition) = 0 then
    raise exception 'apply_seat_pool_tier lost its mirror generation fence';
  end if;
  if position('''taken''' in v_definition) = 0 then
    raise exception 'apply_seat_pool_tier lost its target-tier collision answer';
  end if;
  if position('''quantity_mismatch''' in v_definition) = 0 then
    raise exception 'apply_seat_pool_tier lost its paid-count mismatch guard';
  end if;

  if has_function_privilege(
    'authenticated',
    'public.apply_seat_pool_tier(uuid,text,bigint,text,text,integer)',
    'EXECUTE'
  ) then
    raise exception 'authenticated must not execute apply_seat_pool_tier';
  end if;
  if has_function_privilege(
    'anon',
    'public.apply_seat_pool_tier(uuid,text,bigint,text,text,integer)',
    'EXECUTE'
  ) then
    raise exception 'anon must not execute apply_seat_pool_tier';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.apply_seat_pool_tier(uuid,text,bigint,text,text,integer)',
    'EXECUTE'
  ) then
    raise exception 'service_role lost apply_seat_pool_tier';
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.org_seat_pools'::regclass
      and contype = 'u'
      and pg_get_constraintdef(oid) like '%(organization_id, plan_key)%'
  ) then
    raise exception 'org_seat_pools lost its (organization_id, plan_key) unique key';
  end if;
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.org_seat_pools'::regclass
      and conname = 'org_seat_pools_total_not_below_assigned'
  ) then
    raise exception 'org_seat_pools lost its total >= assigned check';
  end if;
end $$;
