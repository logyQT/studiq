-- ==========================================================
-- #1511 PR4: a paid seat reduction takes effect at the renewal.
--
-- The M365 model: adding seats is paid today, reducing them keeps the higher
-- paid count until `current_period_end`, and the subscription drops to the new
-- quantity at that boundary with no refund and no credit. The provider schedule
-- owns that boundary; the two columns here are a display marker only, so the
-- seats page can name the date and the target without reading Stripe.
--
-- `org_seat_pools.total` stays at the higher count until the webhook reports
-- the provider's new quantity, so the seats remain assignable until the
-- renewal. The marker is written when the schedule is created and cleared when
-- the mirror's quantity reaches it (`clearPendingQuantityIfApplied`).
--
-- Writes stay service-role only, like the rest of `billing_subscriptions`: the
-- client roles keep SELECT and nothing else.
-- ==========================================================

alter table public.billing_subscriptions
  add column pending_quantity integer,
  add column pending_quantity_at timestamptz;

-- A pending reduction is a paid count, so it is positive; and the pair moves
-- together, because a target with no date would render as "until null".
alter table public.billing_subscriptions
  add constraint billing_subscriptions_pending_quantity_positive
  check (pending_quantity is null or pending_quantity > 0);

alter table public.billing_subscriptions
  add constraint billing_subscriptions_pending_quantity_pair
  check ((pending_quantity is null) = (pending_quantity_at is null));

-- ==========================================================
-- Closing guard (R26): the marker exists with the right shape, a client role
-- cannot write it, and the service role still can. Behaviour — the schedule
-- keeps the total until the renewal — lives in
-- `__tests__/integration/ai-seat-right-size.test.ts`.
-- ==========================================================
do $$
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'billing_subscriptions'
      and column_name = 'pending_quantity'
      and data_type = 'integer'
  ) then
    raise exception 'billing_subscriptions.pending_quantity is missing or not integer';
  end if;
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'billing_subscriptions'
      and column_name = 'pending_quantity_at'
      and data_type = 'timestamp with time zone'
  ) then
    raise exception 'billing_subscriptions.pending_quantity_at is missing or not timestamptz';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.billing_subscriptions'::regclass
      and conname = 'billing_subscriptions_pending_quantity_positive'
  ) then
    raise exception 'billing_subscriptions lost its pending quantity check';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.billing_subscriptions'::regclass
      and conname = 'billing_subscriptions_pending_quantity_pair'
  ) then
    raise exception 'billing_subscriptions lost its pending quantity pair check';
  end if;

  if has_column_privilege(
    'authenticated',
    'public.billing_subscriptions',
    'pending_quantity',
    'UPDATE'
  ) then
    raise exception 'guard: authenticated can update billing_subscriptions.pending_quantity';
  end if;
  if has_column_privilege(
    'authenticated',
    'public.billing_subscriptions',
    'pending_quantity_at',
    'UPDATE'
  ) then
    raise exception 'guard: authenticated can update billing_subscriptions.pending_quantity_at';
  end if;

  if not has_column_privilege(
    'service_role',
    'public.billing_subscriptions',
    'pending_quantity',
    'UPDATE'
  ) then
    raise exception 'guard: service_role lost billing_subscriptions.pending_quantity';
  end if;
  if not has_column_privilege(
    'service_role',
    'public.billing_subscriptions',
    'pending_quantity_at',
    'UPDATE'
  ) then
    raise exception 'guard: service_role lost billing_subscriptions.pending_quantity_at';
  end if;
end $$;
