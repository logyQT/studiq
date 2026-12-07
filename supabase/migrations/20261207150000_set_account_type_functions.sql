-- ==========================================================
-- ADR-0016 §4.2/§4.3, slice 2: writing the first persona.
--
-- One private writer, `_apply_account_type(user_id, type, mode)`, moves three
-- values in one transaction: `profiles.account_type`,
-- `profiles.personal_plan_key` and `auth.users.raw_app_meta_data.account_type`.
-- The row and the token claim cannot diverge, which is the failure this slice
-- exists to prevent.
--
-- Two `security definer` wrappers serve it:
--
--   * `set_account_type_self(type, mode)` is bound to `auth.uid()` and granted
--     to `authenticated`. It has no user-id parameter, so a caller cannot type
--     another account through PostgREST.
--   * `set_account_type_for_user(user_id, type)` is granted to `service_role`
--     only, for activation, where `auth.uid()` is null.
--
-- `mode = 'complete'` is the onboarding path: it types only while the row is
-- untyped, answers `unchanged` for the same value (a retry) and `conflict` for a
-- different one (another tab). `mode = 'change'` is the settings path: it needs
-- an already typed row and is refused while a paid personal plan or an assigned
-- organization seat depends on the current persona.
--
-- The catalogue has one personal ladder (`free` / `plus` / `pro` / `max`) and no
-- `audience` column since `20261126170000`, so the "new family's free plan" is
-- `free` for a student or an educator and `NULL` for a manager (ADR-0007: a
-- manager holds no personal plan).
-- ==========================================================

create or replace function public._apply_account_type(
  p_user_id uuid,
  p_type text,
  p_mode text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current      public.account_type;
  v_current_plan text;
  v_plan_key     text;
begin
  if p_type is null or p_type not in ('student', 'educator', 'manager') then
    raise exception 'Invalid account_type: %', p_type using errcode = '22023';
  end if;

  if p_mode is null or p_mode not in ('complete', 'change') then
    raise exception 'Invalid mode: %', p_mode using errcode = '22023';
  end if;

  -- The row lock serialises two tabs (and two wrappers) writing this account,
  -- so the second complete reads the first one's committed value.
  select p.account_type, p.personal_plan_key
    into v_current, v_current_plan
  from public.profiles p
  where p.id = p_user_id
  for update;

  if not found then
    return 'missing';
  end if;

  if p_mode = 'complete' then
    if v_current is not null then
      if v_current::text = p_type then
        return 'unchanged';
      end if;
      return 'conflict';
    end if;
  elsif v_current is null then
    -- Typing an untyped row is `complete`'s job. `change` has no persona to
    -- leave, and the complete path's unchanged/conflict rule is the only one
    -- that can answer a first write.
    return 'conflict';
  else
    -- A paid personal plan is bought for the current persona, and an
    -- organization seat supplies the person's plan; changing persona under
    -- either would leave the purchase describing someone else. The change is
    -- refused until the plan or the seat is released.
    if v_current_plan is not null and exists (
      select 1
      from public.subscription_plans sp
      where sp.key = v_current_plan
        and sp.scope = 'personal'
        and sp.price_monthly > 0
    ) then
      return 'refused';
    end if;

    -- ADR-0016 §4.3 says "under the current persona". `subscription_plans.audience`
    -- was dropped by 20261126170000, so no column records which persona a seat
    -- supplies and the check cannot be narrowed to the persona being left.
    -- Refusing any assigned seat is the stricter, safe superset; narrow it only
    -- when the seat records the persona it supplies.
    if exists (
      select 1
      from public.org_seat_assignments sa
      where sa.user_id = p_user_id
    ) then
      return 'refused';
    end if;
  end if;

  v_plan_key := case when p_type = 'manager' then null else 'free' end;

  -- The plan key is catalogue truth, not a literal: a renamed or deactivated
  -- free plan raises here instead of writing a key no reader can resolve.
  if v_plan_key is not null and not exists (
    select 1
    from public.subscription_plans sp
    where sp.key = v_plan_key
      and sp.scope = 'personal'
      and sp.is_active
  ) then
    raise exception 'Personal plan % is missing or inactive', v_plan_key
      using errcode = '22023';
  end if;

  update public.profiles
     set account_type = p_type::public.account_type,
         personal_plan_key = v_plan_key
   where id = p_user_id;

  -- The claim and the row move together. The app-metadata trigger sees the new
  -- row in this transaction and keeps it (its UPDATE arm only types an account
  -- that is still untyped), so it cannot overwrite the write.
  update auth.users
     set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
       || jsonb_build_object('account_type', p_type)
   where id = p_user_id;

  return 'applied';
end;
$$;

create or replace function public.set_account_type_self(
  p_type text,
  p_mode text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'set_account_type_self requires a session' using errcode = '42501';
  end if;

  return public._apply_account_type(v_user, p_type, p_mode);
end;
$$;

create or replace function public.set_account_type_for_user(
  p_user_id uuid,
  p_type text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Activation writes the persona from the invitation before the account has a
  -- claim; it can only type an untyped row, exactly like the self wrapper.
  return public._apply_account_type(p_user_id, p_type, 'complete');
end;
$$;

-- ==========================================================
-- Grants: `public` holds EXECUTE by default, so every role loses it and the two
-- wrappers get back exactly one caller each. The private writer keeps none.
-- ==========================================================
revoke execute on function public._apply_account_type(uuid, text, text)
  from public, anon, authenticated, service_role;
revoke execute on function public.set_account_type_self(text, text)
  from public, anon;
grant execute on function public.set_account_type_self(text, text)
  to authenticated;
revoke execute on function public.set_account_type_for_user(uuid, text)
  from public, anon, authenticated;
grant execute on function public.set_account_type_for_user(uuid, text)
  to service_role;

-- ==========================================================
-- Closing guard: the binding, the definer shape, the empty search_path and the
-- grant matrix cannot drift. Behaviour (all three values after each mode, the
-- 409 race, the two refusals) lives in
-- `__tests__/integration/set-account-type.test.ts`.
-- ==========================================================
do $$
declare
  v_self  text;
  v_apply text;
begin
  if to_regprocedure('public._apply_account_type(uuid,text,text)') is null
     or to_regprocedure('public.set_account_type_self(text,text)') is null
     or to_regprocedure('public.set_account_type_for_user(uuid,text)') is null then
    raise exception 'guard: an account-type function is missing' using errcode = '23514';
  end if;

  -- The self wrapper binds to the session: no user-id parameter exists to point
  -- at somebody else.
  if pg_get_function_identity_arguments('public.set_account_type_self(text,text)'::regprocedure)
     <> 'p_type text, p_mode text' then
    raise exception 'guard: set_account_type_self must take only the type and the mode'
      using errcode = '23514';
  end if;

  if pg_get_function_identity_arguments('public.set_account_type_for_user(uuid,text)'::regprocedure)
     <> 'p_user_id uuid, p_type text' then
    raise exception 'guard: set_account_type_for_user must take the user id and the type'
      using errcode = '23514';
  end if;

  if not (
    select bool_and(p.prosecdef)
    from pg_proc p
    where p.oid in (
      'public._apply_account_type(uuid,text,text)'::regprocedure,
      'public.set_account_type_self(text,text)'::regprocedure,
      'public.set_account_type_for_user(uuid,text)'::regprocedure
    )
  ) then
    raise exception 'guard: an account-type function is not security definer'
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from pg_proc p
    where p.oid in (
      'public._apply_account_type(uuid,text,text)'::regprocedure,
      'public.set_account_type_self(text,text)'::regprocedure,
      'public.set_account_type_for_user(uuid,text)'::regprocedure
    )
      and not exists (
        select 1
        from unnest(p.proconfig) as setting
        where setting = 'search_path=""'
      )
  ) then
    raise exception 'guard: an account-type function does not pin an empty search_path'
      using errcode = '23514';
  end if;

  v_self := lower(pg_get_functiondef('public.set_account_type_self(text,text)'::regprocedure));
  if position('auth.uid()' in v_self) = 0 then
    raise exception 'guard: set_account_type_self is no longer bound to auth.uid()'
      using errcode = '23514';
  end if;

  v_apply := lower(pg_get_functiondef('public._apply_account_type(uuid,text,text)'::regprocedure));
  if position('update auth.users' in v_apply) = 0
     or position('update public.profiles' in v_apply) = 0 then
    raise exception 'guard: _apply_account_type no longer writes the row and the claim together'
      using errcode = '23514';
  end if;
  if position('''conflict''' in v_apply) = 0
     or position('''refused''' in v_apply) = 0 then
    raise exception 'guard: _apply_account_type lost its conflict or refusal answer'
      using errcode = '23514';
  end if;
  if position('org_seat_assignments' in v_apply) = 0 then
    raise exception 'guard: _apply_account_type no longer refuses an assigned seat'
      using errcode = '23514';
  end if;
  if position('for update' in v_apply) = 0 then
    raise exception 'guard: _apply_account_type no longer locks the profile row'
      using errcode = '23514';
  end if;

  if has_function_privilege('anon', 'public.set_account_type_self(text,text)', 'EXECUTE') then
    raise exception 'guard: anon must not write an account type' using errcode = '23514';
  end if;
  if not has_function_privilege(
    'authenticated', 'public.set_account_type_self(text,text)', 'EXECUTE'
  ) then
    raise exception 'guard: authenticated lost set_account_type_self' using errcode = '23514';
  end if;
  if has_function_privilege(
    'authenticated', 'public.set_account_type_for_user(uuid,text)', 'EXECUTE'
  ) then
    raise exception 'guard: authenticated must not type another account' using errcode = '23514';
  end if;
  if not has_function_privilege(
    'service_role', 'public.set_account_type_for_user(uuid,text)', 'EXECUTE'
  ) then
    raise exception 'guard: service_role lost set_account_type_for_user' using errcode = '23514';
  end if;
  if has_function_privilege(
    'authenticated', 'public._apply_account_type(uuid,text,text)', 'EXECUTE'
  ) then
    raise exception 'guard: the private writer is executable by authenticated'
      using errcode = '23514';
  end if;
end $$;
