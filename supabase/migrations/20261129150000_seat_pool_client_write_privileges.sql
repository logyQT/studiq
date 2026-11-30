-- ==========================================================
-- #1511 PR4: the paid seat count is written only through the API.
--
-- `20261128092000_seat_assigned_column_privileges.sql` left `update (total)` on
-- `org_seat_pools` with `authenticated`, because the seats page wrote the paid
-- count directly. Its RLS policy is `org.seat.manage`, not
-- `org.billing.manage`, so a seat manager without the billing key could PATCH
-- `/rest/v1/org_seat_pools` and change what the provider bills with no provider
-- call. PR4 moves every write of the paid count behind
-- `org.billing.manage` and the provider/mirror path, so the client grant is
-- withdrawn:
--
--   * `SeatService.addPool` and the mock quantity arm now write `total` on the
--     service client (`apps/web` API routes; the service role keeps its grant);
--   * `authenticated`/`anon` keep `select` only — the pool read the seats page
--     and the resolver rely on, filtered by the existing RLS policies;
--   * assignment writes are untouched: a seat assignment is not money, and its
--     `org.seat.manage` policy and trigger still own it.
--
-- The column-level grant from the earlier migration survives a table-level
-- REVOKE, so it is revoked explicitly.
-- ==========================================================

revoke insert, update, delete on public.org_seat_pools from authenticated, anon;
revoke update (total) on public.org_seat_pools from authenticated;

-- ==========================================================
-- Closing guard (R26): no client role writes the pool, every client role reads
-- it, and the service role still writes it.
-- ==========================================================
do $$
begin
  if has_table_privilege('authenticated', 'public.org_seat_pools', 'INSERT') then
    raise exception 'guard: authenticated can still INSERT org_seat_pools';
  end if;
  if has_table_privilege('authenticated', 'public.org_seat_pools', 'UPDATE') then
    raise exception 'guard: authenticated can still UPDATE org_seat_pools';
  end if;
  if has_table_privilege('authenticated', 'public.org_seat_pools', 'DELETE') then
    raise exception 'guard: authenticated can still DELETE org_seat_pools';
  end if;
  if has_column_privilege('authenticated', 'public.org_seat_pools', 'total', 'UPDATE') then
    raise exception 'guard: authenticated can still UPDATE org_seat_pools.total';
  end if;

  if has_table_privilege('anon', 'public.org_seat_pools', 'INSERT') then
    raise exception 'guard: anon can still INSERT org_seat_pools';
  end if;
  if has_table_privilege('anon', 'public.org_seat_pools', 'UPDATE') then
    raise exception 'guard: anon can still UPDATE org_seat_pools';
  end if;
  if has_table_privilege('anon', 'public.org_seat_pools', 'DELETE') then
    raise exception 'guard: anon can still DELETE org_seat_pools';
  end if;

  if not has_table_privilege('authenticated', 'public.org_seat_pools', 'SELECT') then
    raise exception 'guard: authenticated lost SELECT on org_seat_pools';
  end if;
  if not has_table_privilege('service_role', 'public.org_seat_pools', 'INSERT')
     or not has_table_privilege('service_role', 'public.org_seat_pools', 'UPDATE')
     or not has_table_privilege('service_role', 'public.org_seat_pools', 'DELETE') then
    raise exception 'guard: service_role lost its org_seat_pools writes';
  end if;
end $$;
