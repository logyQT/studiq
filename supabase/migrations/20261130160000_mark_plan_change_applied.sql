-- ==========================================================
-- #1635: the claim check and the applied marker are one locked statement.
--
-- `20261130110000_billing_subscription_plan_change_claim.sql` serialises the
-- provider move, but the completion wrote `payments.applied_at` after a separate
-- read of `plan_change_claim_session_id`. A slow holder that outlived the
-- 10-minute stale window could read its own claim, lose it to a takeover, and
-- still write the marker: both deliveries applied.
--
-- This function holds the `billing_subscriptions` row with `for update`, checks
-- the claim inside that lock, and writes the marker in the same transaction.
-- A takeover cannot interleave between the check and the write. `false` means
-- the claim moved to another session; the caller refunds or retries and never
-- writes the marker itself.
-- ==========================================================

create or replace function public.mark_plan_change_applied(
  p_subscription_id text,
  p_session_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_holder text;
begin
  select plan_change_claim_session_id
    into v_holder
  from public.billing_subscriptions
  where stripe_subscription_id = p_subscription_id
  for update;

  if not found then
    return false;
  end if;

  if v_holder is distinct from p_session_id then
    return false;
  end if;

  update public.payments
     set applied_at = now()
   where stripe_checkout_session_id = p_session_id
     and applied_at is null;

  return true;
end;
$$;

-- ==========================================================
-- The grant is the gate: `public` holds EXECUTE by default, so it is withdrawn
-- from every role and given back to `service_role` only.
-- ==========================================================
revoke execute on function public.mark_plan_change_applied(text, text)
  from public, anon, authenticated;
grant execute on function public.mark_plan_change_applied(text, text)
  to service_role;

-- ==========================================================
-- Closing guard (R26): the shape and the grant cannot drift. Behaviour lives in
-- `__tests__/unit/services/stripe-webhook.service.test.ts` and
-- `__tests__/unit/lib/payment/plan-change-claim.repository.test.ts`.
-- ==========================================================
do $$
declare
  v_definition text;
begin
  if to_regprocedure('public.mark_plan_change_applied(text,text)') is null then
    raise exception 'mark_plan_change_applied is missing';
  end if;

  if not (
    select p.prosecdef
    from pg_proc p
    where p.oid = 'public.mark_plan_change_applied(text,text)'::regprocedure
  ) then
    raise exception 'mark_plan_change_applied must be security definer';
  end if;

  if not exists (
    select 1
    from pg_proc p
    cross join unnest(p.proconfig) as setting
    where p.oid = 'public.mark_plan_change_applied(text,text)'::regprocedure
      and setting = 'search_path=""'
  ) then
    raise exception 'mark_plan_change_applied must pin an empty search_path';
  end if;

  v_definition := pg_get_functiondef(
    'public.mark_plan_change_applied(text,text)'::regprocedure
  );
  if position('for update' in lower(v_definition)) = 0 then
    raise exception 'mark_plan_change_applied no longer locks the subscription row';
  end if;
  if position('v_holder is distinct from p_session_id' in v_definition) = 0 then
    raise exception 'mark_plan_change_applied no longer checks the claim holder';
  end if;

  if has_function_privilege(
    'authenticated',
    'public.mark_plan_change_applied(text,text)',
    'EXECUTE'
  ) then
    raise exception 'authenticated must not execute mark_plan_change_applied';
  end if;
  if has_function_privilege(
    'anon',
    'public.mark_plan_change_applied(text,text)',
    'EXECUTE'
  ) then
    raise exception 'anon must not execute mark_plan_change_applied';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.mark_plan_change_applied(text,text)',
    'EXECUTE'
  ) then
    raise exception 'service_role lost EXECUTE on mark_plan_change_applied';
  end if;
end $$;
