-- ==========================================================
-- #1511 PR4: the scheduled-reduction marker and `assigned` race.
--
-- `20261129170000_seat_pool_pending_quantity_cap.sql` clamps the assignment cap
-- to `least(total, pending_quantity)`. `SeatService.changePoolQuantity` created
-- the provider schedule and then wrote the marker with a plain UPDATE. An
-- assignment that committed between the two steps raised `assigned` above the
-- scheduled target, so the pool then held more seats than the provider will
-- bill after the renewal — the state `overAssigned` reports, reached by the
-- product itself.
--
-- This function takes the same `for update` lock on `org_seat_pools` that the
-- assignment trigger (`check_seat_available`) takes, so the two writers
-- serialise. It writes the marker only when `assigned <= target`; otherwise it
-- answers `below_assigned` and the caller releases the schedule it just created
-- (`SeatService.changePoolQuantity`). The applied migrations are not edited.
-- ==========================================================

create or replace function public.set_seat_pool_pending_quantity(
  p_pool_id uuid,
  p_subscription_id text,
  p_quantity integer,
  p_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assigned integer;
  v_updated text;
begin
  select assigned into v_assigned
  from public.org_seat_pools
  where id = p_pool_id
  for update;

  if not found then
    return 'missing';
  end if;

  if v_assigned > p_quantity then
    return 'below_assigned';
  end if;

  update public.billing_subscriptions
     set pending_quantity = p_quantity,
         pending_quantity_at = p_at
   where stripe_subscription_id = p_subscription_id
     and licence_pool_id = p_pool_id
  returning stripe_subscription_id into v_updated;

  if v_updated is null then
    return 'missing';
  end if;

  return 'applied';
end;
$$;

-- ==========================================================
-- The grant is the gate: `public` holds EXECUTE by default, so it is withdrawn
-- from every role and given back to `service_role` only.
-- ==========================================================
revoke execute on function public.set_seat_pool_pending_quantity(uuid, text, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.set_seat_pool_pending_quantity(uuid, text, integer, timestamptz)
  to service_role;

-- ==========================================================
-- Closing guard (R26): the shape and the grant cannot drift. Behaviour — an
-- assignment committed between the schedule and the marker makes the marker
-- refuse and the decrease answer 422 — lives in
-- `__tests__/integration/ai-seat-right-size.test.ts`.
-- ==========================================================
do $$
declare
  v_definition text;
begin
  if to_regprocedure(
    'public.set_seat_pool_pending_quantity(uuid,text,integer,timestamptz)'
  ) is null then
    raise exception 'set_seat_pool_pending_quantity is missing';
  end if;

  if not (
    select p.prosecdef
    from pg_proc p
    where p.oid = 'public.set_seat_pool_pending_quantity(uuid,text,integer,timestamptz)'::regprocedure
  ) then
    raise exception 'set_seat_pool_pending_quantity must be security definer';
  end if;

  if not exists (
    select 1
    from pg_proc p
    cross join unnest(p.proconfig) as setting
    where p.oid = 'public.set_seat_pool_pending_quantity(uuid,text,integer,timestamptz)'::regprocedure
      and setting = 'search_path=""'
  ) then
    raise exception 'set_seat_pool_pending_quantity must pin an empty search_path';
  end if;

  v_definition := pg_get_functiondef(
    'public.set_seat_pool_pending_quantity(uuid,text,integer,timestamptz)'::regprocedure
  );
  if position('for update' in lower(v_definition)) = 0 then
    raise exception 'set_seat_pool_pending_quantity no longer locks the pool row';
  end if;
  if position('v_assigned > p_quantity' in v_definition) = 0 then
    raise exception 'set_seat_pool_pending_quantity no longer re-checks assigned';
  end if;

  if has_function_privilege(
    'authenticated',
    'public.set_seat_pool_pending_quantity(uuid,text,integer,timestamptz)',
    'EXECUTE'
  ) then
    raise exception 'authenticated must not execute set_seat_pool_pending_quantity';
  end if;
  if has_function_privilege(
    'anon',
    'public.set_seat_pool_pending_quantity(uuid,text,integer,timestamptz)',
    'EXECUTE'
  ) then
    raise exception 'anon must not execute set_seat_pool_pending_quantity';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.set_seat_pool_pending_quantity(uuid,text,integer,timestamptz)',
    'EXECUTE'
  ) then
    raise exception 'service_role lost set_seat_pool_pending_quantity';
  end if;
end $$;
