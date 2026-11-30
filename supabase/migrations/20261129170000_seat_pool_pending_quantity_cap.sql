-- ==========================================================
-- #1511 PR4: a scheduled reduction caps the assignable seats.
--
-- `check_seat_available` only compared `assigned` with `total`. A pool scheduled
-- from 5 to 3 still accepted a 4th assignment, so the renewal then billed 3
-- while 4 seats were served, and `overAssigned` (`quantity < assigned`) became
-- reachable through the product itself.
--
-- The cap is `least(total, coalesce(pending_quantity, total))` of the pool's
-- live mirror row: the scheduled count is the number the provider will bill
-- after the renewal, so no seat beyond it may be assigned. The `SEAT_POOL_FULL`
-- detail names that scheduled count.
-- ==========================================================

CREATE OR REPLACE FUNCTION public.check_seat_available()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  pool_record record;
  scheduled integer;
  capacity integer;
BEGIN
  SELECT total, assigned INTO pool_record
  FROM public.org_seat_pools
  WHERE id = NEW.pool_id
  FOR UPDATE;

  SELECT pending_quantity INTO scheduled
  FROM public.billing_subscriptions
  WHERE licence_pool_id = NEW.pool_id
    AND status IN ('active', 'trialing', 'past_due')
    AND pending_quantity IS NOT NULL
  ORDER BY snapshot_generation DESC
  LIMIT 1;

  capacity := least(pool_record.total, coalesce(scheduled, pool_record.total));

  IF pool_record.assigned >= capacity THEN
    RAISE EXCEPTION 'SEAT_POOL_FULL'
      USING DETAIL = format(
        'Pool %s is full (%s/%s assigned, %s scheduled)',
        NEW.pool_id,
        pool_record.assigned,
        pool_record.total,
        capacity
      );
  END IF;

  RETURN NEW;
END;
$$;

-- ==========================================================
-- Closing guard (R26): the function still runs on INSERT, its cap reads the
-- pending marker and clamps it below `total`, and a client role cannot call it
-- directly. Behaviour — the 4th assignment is refused, unassigning frees the
-- seat — lives in `__tests__/integration/ai-seat-right-size.test.ts`.
-- ==========================================================
-- A trigger function needs no client EXECUTE privilege; the function runs as
-- its owner when the trigger fires.
revoke all on function public.check_seat_available() from public, anon, authenticated;
grant execute on function public.check_seat_available() to service_role;

do $$
declare
  body text;
begin
  if not exists (
    select 1
    from pg_trigger
    where tgrelid = 'public.org_seat_assignments'::regclass
      and tgname = 'check_seat_available'
      and not tgisinternal
  ) then
    raise exception 'check_seat_available trigger is missing on org_seat_assignments';
  end if;

  body := pg_get_functiondef('public.check_seat_available()'::regprocedure);

  if position('pending_quantity' in body) = 0 then
    raise exception 'guard: check_seat_available no longer reads the pending quantity marker';
  end if;
  if position('least(' in body) = 0 then
    raise exception 'guard: check_seat_available no longer clamps the cap below total';
  end if;

  if has_function_privilege(
    'authenticated',
    'public.check_seat_available()',
    'EXECUTE'
  ) then
    raise exception 'guard: authenticated can execute check_seat_available';
  end if;
end $$;
