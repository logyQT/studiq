-- ==========================================================
-- #1511 PR4: a mirror write and a pool revoke serialise on the pool row.
--
-- `20261129130000_seat_pool_quantity_functions.sql` made the revoke check the
-- replacement subscription, delete the assignments and zero `total` in one
-- transaction under a `for update` lock on `org_seat_pools`. That header and
-- the function say the replacement cannot start paying between the guard and
-- the delete. That claim was false: the replacement path (`writeMirror`, then
-- `upsertSeatPool`) inserts/updates a live `billing_subscriptions` row without
-- touching the pool row, so an insert that commits after the revoke's guard
-- statement is invisible to it. The revoke then empties the pool and the
-- replacement restores `total`, leaving assignments gone under a live paid
-- subscription (PR3 follow-up 3). The applied migration is not edited.
--
-- This migration closes the gap from the other side: every mirror write that
-- names a pool takes the same row lock first. Then:
--
--   * replacement insert commits first → the revoke's `for update` waits, and
--     its next statement (a fresh READ COMMITTED snapshot) sees the live row
--     and answers `false` without deleting anything;
--   * revoke commits first → the replacement proceeds afterwards. That is the
--     documented "cancellation before the replacement started paying" case,
--     not a lost seat.
--
-- A true concurrent race is not reproducible deterministically in this suite:
-- the integration test pins the observable half (a committed replacement live
-- row makes `revoke_seat_pool` answer `false` and keep the assignments), and
-- the closing guard pins the trigger that makes the serialisation possible.
-- ==========================================================

-- ==========================================================
-- 1. The trigger function. It locks the pool row the mirror names and lets the
--    write proceed; it never changes NEW. Empty `search_path` and
--    `security definer` follow the revoke/apply functions' pattern.
-- ==========================================================
create or replace function public.lock_seat_pool_on_mirror_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.licence_pool_id is not null then
    perform 1
      from public.org_seat_pools
     where id = new.licence_pool_id
       for update;
  end if;
  return new;
end;
$$;

create trigger billing_subscriptions_lock_seat_pool
before insert or update on public.billing_subscriptions
for each row execute function public.lock_seat_pool_on_mirror_write();

-- A trigger function cannot be called through PostgREST, but the grant is
-- withdrawn anyway so no client role can invoke it directly.
revoke execute on function public.lock_seat_pool_on_mirror_write()
  from public, anon, authenticated;

-- ==========================================================
-- 2. Closing guard (R26): the trigger and its function exist, the function
--    pins an empty search_path, and no client role may execute it.
-- ==========================================================
do $$
declare
  v_proc pg_proc;
begin
  if to_regprocedure('public.lock_seat_pool_on_mirror_write()') is null then
    raise exception 'lock_seat_pool_on_mirror_write is missing';
  end if;

  if not exists (
    select 1
    from pg_trigger
    where tgrelid = 'public.billing_subscriptions'::regclass
      and tgname = 'billing_subscriptions_lock_seat_pool'
      and not tgisinternal
  ) then
    raise exception 'billing_subscriptions lost its seat-pool lock trigger';
  end if;

  select p.* into v_proc
  from pg_proc p
  where p.oid = 'public.lock_seat_pool_on_mirror_write()'::regprocedure;

  if not v_proc.prosecdef then
    raise exception 'lock_seat_pool_on_mirror_write must be security definer';
  end if;
  if not exists (
    select 1 from unnest(v_proc.proconfig) as setting where setting = 'search_path=""'
  ) then
    raise exception 'lock_seat_pool_on_mirror_write must pin an empty search_path';
  end if;

  if has_function_privilege(
    'authenticated',
    'public.lock_seat_pool_on_mirror_write()',
    'EXECUTE'
  ) then
    raise exception 'authenticated must not execute lock_seat_pool_on_mirror_write';
  end if;
  if has_function_privilege('anon', 'public.lock_seat_pool_on_mirror_write()', 'EXECUTE') then
    raise exception 'anon must not execute lock_seat_pool_on_mirror_write';
  end if;
end $$;
