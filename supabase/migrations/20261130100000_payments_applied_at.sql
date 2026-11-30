-- ==========================================================
-- #1610: a plan-upgrade Checkout records when its price update applied.
--
-- An upgrade pays the prorated difference in a one-off Checkout Session
-- (`mode: 'payment'`) and the completion path then moves the subscription item
-- to the target price. Two paid sessions can exist for the same change (an
-- abandoned return, a double-click that crossed the idempotency window), and a
-- retry of a delivery that already applied the price must not refund itself.
--
-- `applied_at` is the answer: the completion marks the row as its LAST write,
-- so a later delivery can tell
--   * this session applied            -> local write only, no refund;
--   * a different session applied     -> refund this payment;
--   * neither (the local write failed) -> local write only, no refund.
--
-- Writes stay service-role only, like the rest of `payments`: `authenticated`
-- keeps SELECT (own rows through RLS) and nothing else.
-- ==========================================================

alter table public.payments
  add column applied_at timestamptz;

-- The completion looks up applied sessions by subscription when it decides
-- whether a second paid session lost the race, so keep that lookup small: only
-- rows that applied are ever read.
create index payments_subscription_applied_idx
  on public.payments (stripe_subscription_id)
  where applied_at is not null;

-- ==========================================================
-- Closing guard (R26): the column exists with the right type, a client role
-- cannot write it, and the service role still can. Behaviour lives in
-- `__tests__/unit/services/stripe-webhook.service.test.ts`.
-- ==========================================================
do $$
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'payments'
      and column_name = 'applied_at'
      and data_type = 'timestamp with time zone'
  ) then
    raise exception 'payments.applied_at is missing or not timestamptz';
  end if;

  if has_column_privilege('authenticated', 'public.payments', 'applied_at', 'UPDATE') then
    raise exception 'guard: authenticated can update payments.applied_at';
  end if;

  if not has_column_privilege('service_role', 'public.payments', 'applied_at', 'UPDATE') then
    raise exception 'guard: service_role lost payments.applied_at';
  end if;
  if not has_column_privilege('authenticated', 'public.payments', 'applied_at', 'SELECT') then
    raise exception 'guard: authenticated lost payments.applied_at SELECT';
  end if;

  if not exists (
    select 1
    from pg_indexes
    where schemaname = 'public'
      and indexname = 'payments_subscription_applied_idx'
  ) then
    raise exception 'guard: payments_subscription_applied_idx is missing';
  end if;
end $$;
