-- ==========================================================
-- #1610: one plan-change completion may move a subscription at a time.
--
-- A paid upgrade's completion updates the subscription item, then writes the
-- plan locally. Two paid sessions for different targets can interleave: both
-- read the from price, both pass their own fence, and both update the item, so
-- one charge buys a plan the other overwrote (or vice versa).
--
-- `plan_change_claim_session_id` serialises that section: a delivery writes its
-- Checkout Session id here in a conditional UPDATE (only when the claim is
-- empty, already its own, or older than the stale window) and only the winner
-- calls the provider. The claim is released in a `finally`, and a crash that
-- skips the release is recovered by the stale window on the next retry.
--
-- Writes stay service-role only, like the rest of `billing_subscriptions`:
-- `authenticated` keeps SELECT and nothing else.
-- ==========================================================

alter table public.billing_subscriptions
  add column plan_change_claim_session_id text,
  add column plan_change_claim_at timestamptz;

-- The pair moves together: a claimed session with no timestamp could never go
-- stale, so a crashed delivery would block the subscription forever.
alter table public.billing_subscriptions
  add constraint billing_subscriptions_plan_change_claim_pair
  check (
    (plan_change_claim_session_id is null) = (plan_change_claim_at is null)
  );

-- ==========================================================
-- Closing guard (R26): both columns exist with the right types, a client role
-- cannot write them, and the service role still can. Behaviour lives in
-- `__tests__/unit/services/stripe-webhook.service.test.ts`.
-- ==========================================================
do $$
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'billing_subscriptions'
      and column_name = 'plan_change_claim_session_id'
      and data_type = 'text'
  ) then
    raise exception 'billing_subscriptions.plan_change_claim_session_id is missing or not text';
  end if;
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'billing_subscriptions'
      and column_name = 'plan_change_claim_at'
      and data_type = 'timestamp with time zone'
  ) then
    raise exception 'billing_subscriptions.plan_change_claim_at is missing or not timestamptz';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.billing_subscriptions'::regclass
      and conname = 'billing_subscriptions_plan_change_claim_pair'
  ) then
    raise exception 'billing_subscriptions lost its plan change claim pair check';
  end if;

  if has_column_privilege(
    'authenticated',
    'public.billing_subscriptions',
    'plan_change_claim_session_id',
    'UPDATE'
  ) then
    raise exception 'guard: authenticated can update billing_subscriptions.plan_change_claim_session_id';
  end if;
  if has_column_privilege(
    'authenticated',
    'public.billing_subscriptions',
    'plan_change_claim_at',
    'UPDATE'
  ) then
    raise exception 'guard: authenticated can update billing_subscriptions.plan_change_claim_at';
  end if;

  if not has_column_privilege(
    'service_role',
    'public.billing_subscriptions',
    'plan_change_claim_session_id',
    'UPDATE'
  ) then
    raise exception 'guard: service_role lost billing_subscriptions.plan_change_claim_session_id';
  end if;
  if not has_column_privilege(
    'service_role',
    'public.billing_subscriptions',
    'plan_change_claim_at',
    'UPDATE'
  ) then
    raise exception 'guard: service_role lost billing_subscriptions.plan_change_claim_at';
  end if;
  if not has_column_privilege(
    'authenticated',
    'public.billing_subscriptions',
    'plan_change_claim_session_id',
    'SELECT'
  ) then
    raise exception 'guard: authenticated lost billing_subscriptions.plan_change_claim_session_id SELECT';
  end if;
end $$;
