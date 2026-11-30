-- ==========================================================
-- #1511 PR4: the paid seat count and its provider mirror move together.
--
-- PR3 wrote `org_seat_pools.total` from the webhook only, and its revoke asked
-- "does another live subscription pay for this pool?" in JavaScript before it
-- deleted the assignments. Between that read and the delete, a replacement
-- subscription could start paying, and the revoke would empty a pool it no
-- longer owned (PR3 follow-up 3).
--
-- The right-size action has the same shape: the provider is changed first, then
-- the product row and the mirror's `quantity` must move as one step, fenced on
-- the mirror generation the caller read before the provider call.
--
-- Two functions own those two writes. Both are `security definer` with an empty
-- `search_path`, and only `service_role` may execute them: a signed-in user must
-- not be able to move a paid seat count through PostgREST.
-- ==========================================================

-- ==========================================================
-- 1. Right-size apply. One statement: the mirror row's quantity and generation
--    move, and the pool total moves only when that mirror write matched the
--    expected generation. A stale generation (a webhook already wrote a newer
--    snapshot) leaves both rows untouched and returns false, so the caller
--    reports the change as unsettled instead of overwriting newer provider
--    truth.
-- ==========================================================
create or replace function public.apply_seat_pool_quantity(
  p_pool_id uuid,
  p_subscription_id text,
  p_expected_generation bigint,
  p_quantity integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_applied boolean;
begin
  with mirror as (
    update public.billing_subscriptions
       set quantity = p_quantity,
           snapshot_generation = snapshot_generation + 1
     where licence_pool_id = p_pool_id
       and stripe_subscription_id = p_subscription_id
       and snapshot_generation = p_expected_generation
       and status in ('active', 'trialing', 'past_due')
    returning 1
  )
  update public.org_seat_pools
     set total = p_quantity
   where id = p_pool_id
     and exists (select 1 from mirror);

  v_applied := found;
  return v_applied;
end;
$$;

-- ==========================================================
-- 2. Revoke. The replacement guard, the assignment delete and `total = 0` share
--    one transaction, and the pool row lock serialises two concurrent revokes.
--    The delete runs before the zero: the assignment trigger decrements
--    `assigned`, and `org_seat_pools_total_not_below_assigned` refuses a zero
--    total while an assignment remains.
-- ==========================================================
create or replace function public.revoke_seat_pool(
  p_pool_id uuid,
  p_subscription_id text,
  p_livemode boolean
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pool_id uuid;
begin
  select id into v_pool_id
  from public.org_seat_pools
  where id = p_pool_id
  for update;

  if v_pool_id is null then
    return false;
  end if;

  if exists (
    select 1
    from public.billing_subscriptions
    where licence_pool_id = p_pool_id
      and stripe_subscription_id <> p_subscription_id
      and livemode = p_livemode
      and status in ('active', 'trialing', 'past_due')
  ) then
    return false;
  end if;

  delete from public.org_seat_assignments where pool_id = p_pool_id;
  update public.org_seat_pools set total = 0 where id = p_pool_id;

  return true;
end;
$$;

-- ==========================================================
-- 3. Execute grant is the gate. `public` holds the default EXECUTE, so it is
--    withdrawn from every role and given back to `service_role` only.
-- ==========================================================
revoke execute on function public.apply_seat_pool_quantity(uuid, text, bigint, integer)
  from public, anon, authenticated;
revoke execute on function public.revoke_seat_pool(uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.apply_seat_pool_quantity(uuid, text, bigint, integer)
  to service_role;
grant execute on function public.revoke_seat_pool(uuid, text, boolean)
  to service_role;

-- ==========================================================
-- 4. Closing guard (R26): pins the shape and the grant, so a later migration
--    that weakens either cannot leave the suite green. Behaviour — a stale
--    generation writes nothing, a replacement subscription keeps its pool, a
--    signed-in caller is refused — lives in
--    `__tests__/integration/ai-seat-right-size.test.ts` and
--    `__tests__/integration/seat-pool-checkout.test.ts`.
-- ==========================================================
do $$
declare
  v_proc pg_proc;
begin
  if to_regprocedure(
    'public.apply_seat_pool_quantity(uuid,text,bigint,integer)'
  ) is null then
    raise exception 'apply_seat_pool_quantity is missing';
  end if;
  if to_regprocedure('public.revoke_seat_pool(uuid,text,boolean)') is null then
    raise exception 'revoke_seat_pool is missing';
  end if;

  for v_proc in
    select p.*
    from pg_proc p
    where p.oid in (
      'public.apply_seat_pool_quantity(uuid,text,bigint,integer)'::regprocedure,
      'public.revoke_seat_pool(uuid,text,boolean)'::regprocedure
    )
    order by p.proname
  loop
    if not v_proc.prosecdef then
      raise exception '% must be security definer', v_proc.proname;
    end if;
    if not exists (
      select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
    ) then
      raise exception '% must pin an empty search_path', v_proc.proname;
    end if;
  end loop;

  if has_function_privilege(
    'authenticated',
    'public.apply_seat_pool_quantity(uuid,text,bigint,integer)',
    'EXECUTE'
  ) then
    raise exception 'authenticated must not execute apply_seat_pool_quantity';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.revoke_seat_pool(uuid,text,boolean)',
    'EXECUTE'
  ) then
    raise exception 'authenticated must not execute revoke_seat_pool';
  end if;
  if has_function_privilege(
    'anon',
    'public.apply_seat_pool_quantity(uuid,text,bigint,integer)',
    'EXECUTE'
  ) then
    raise exception 'anon must not execute apply_seat_pool_quantity';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.apply_seat_pool_quantity(uuid,text,bigint,integer)',
    'EXECUTE'
  ) then
    raise exception 'service_role lost apply_seat_pool_quantity';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.revoke_seat_pool(uuid,text,boolean)',
    'EXECUTE'
  ) then
    raise exception 'service_role lost revoke_seat_pool';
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
