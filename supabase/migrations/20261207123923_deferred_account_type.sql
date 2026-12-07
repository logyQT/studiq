-- ==========================================================
-- ADR-0016 §4.4: an untyped account is a first-class state.
--
-- `profiles.account_type` loses NOT NULL and its `student`
-- default, and `profiles.setup_completed_at` records the
-- first-run completion. `personal_plan_key` stays nullable
-- with no default (20261126170000), so an untyped account
-- holds no plan. There is no `pending` catalogue row: a
-- missing personal plan already composes to a zero layer.
--
-- `handle_new_user()` splits "no answer" from "typo": an
-- absent (or JSON-null) app-metadata type inserts NULL for
-- both the persona and the plan and omits the app-metadata
-- key; a present but unknown type still raises. The
-- client-supplied `raw_user_meta_data` fallback goes: with
-- the public anon key any visitor could otherwise
-- self-declare `manager` at GoTrue signup.
--
-- GoTrue writes `app_metadata` in a second statement for its
-- Admin API (the INSERT carries the provider keys only), so
-- the trigger also runs on that update. Without the second
-- arm those accounts keep a `null` row beside a claim that
-- names a type — the divergence decision 6 forbids.
--
-- Replay-safe: every DDL is IF EXISTS / IF NOT EXISTS, and a
-- CREATE OR REPLACE of the trigger function is idempotent.
-- ==========================================================

-- ==========================================================
-- 1. The persona and the completion fact
-- ==========================================================
alter table public.profiles
  alter column account_type drop not null;
alter table public.profiles
  alter column account_type drop default;

alter table public.profiles
  add column if not exists setup_completed_at timestamptz;

-- The held plan is the absent key, never a `pending` catalogue row.
alter table public.profiles
  alter column personal_plan_key drop not null;
alter table public.profiles
  alter column personal_plan_key drop default;

-- ==========================================================
-- 2. handle_new_user(): absent is untyped, invalid still raises
--    The only persona input is server-controlled app metadata
--    (seed and admin APIs, the service role). `->>` answers SQL
--    NULL for an absent key and for a JSON null, so both mean
--    "not chosen" here.
-- ==========================================================
create or replace function public.handle_new_user()
returns trigger as $$
declare
  acct_type    text;
  plan_key_val text;
  existing     public.account_type;
begin
  acct_type := NEW.raw_app_meta_data->>'account_type';

  if acct_type is not null and acct_type not in ('student', 'educator', 'manager') then
    raise exception 'Invalid account_type: %. Allowed: student, educator, manager', acct_type;
  end if;

  -- The Admin API's app-metadata write lands after the row already exists, so
  -- this arm types that profile from the claim. It never retypes an account
  -- that already has a persona, and it does nothing while the claim is absent.
  if TG_OP = 'UPDATE' then
    select p.account_type into existing from public.profiles p where p.id = NEW.id;
    if existing is not null or acct_type is null then
      return NEW;
    end if;
  end if;

  if acct_type is null or acct_type = 'manager' then
    plan_key_val := null;
  else
    plan_key_val := 'free';
  end if;

  if TG_OP = 'INSERT' then
    insert into public.profiles (id, email, full_name, personal_plan_key, account_type)
    values (NEW.id, NEW.email, NEW.raw_user_meta_data->>'name', plan_key_val, acct_type::public.account_type);

    -- An untyped account keeps the key absent rather than writing
    -- `{"account_type": null}`; `withAuth` reads a missing claim as untyped.
    if acct_type is not null then
      update auth.users
      set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
        || jsonb_build_object('account_type', acct_type)
      where id = NEW.id;
    end if;
  else
    update public.profiles
    set account_type = acct_type::public.account_type,
        personal_plan_key = plan_key_val
    where id = NEW.id;
  end if;

  return NEW;
end;
$$ language plpgsql security definer;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_user();

drop trigger if exists on_auth_user_metadata_changed on auth.users;
create trigger on_auth_user_metadata_changed
  after update of raw_app_meta_data on auth.users
  for each row
  when (old.raw_app_meta_data is distinct from new.raw_app_meta_data)
  execute function public.handle_new_user();

-- ==========================================================
-- 3. Closing guard: assert the schema and the function body this
--    file owns, not the tables it just wrote.
-- ==========================================================
do $$
declare
  v_fn text;
begin
  if exists (
    select 1 from pg_attribute
    where attrelid = 'public.profiles'::regclass
      and attname = 'account_type'
      and (attnotnull or atthasdef)
  ) then
    raise exception 'guard: profiles.account_type is still NOT NULL or defaulted'
      using errcode = '23514';
  end if;

  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.profiles'::regclass
      and attname = 'setup_completed_at'
      and not attnotnull
      and not attisdropped
  ) then
    raise exception 'guard: profiles.setup_completed_at is missing or NOT NULL'
      using errcode = '23514';
  end if;

  if exists (
    select 1 from pg_attribute
    where attrelid = 'public.profiles'::regclass
      and attname = 'personal_plan_key'
      and (attnotnull or atthasdef)
  ) then
    raise exception 'guard: profiles.personal_plan_key is NOT NULL or defaulted'
      using errcode = '23514';
  end if;

  select pg_get_functiondef('public.handle_new_user()'::regprocedure) into v_fn;

  if position('raw_user_meta_data->>''account_type''' in v_fn) > 0 then
    raise exception 'guard: handle_new_user() still trusts the client-supplied account type'
      using errcode = '23514';
  end if;

  if position('raw_app_meta_data->>''account_type''' in v_fn) = 0 then
    raise exception 'guard: handle_new_user() does not read the server-controlled account type'
      using errcode = '23514';
  end if;

  if position('TG_OP = ''UPDATE''' in v_fn) = 0 then
    raise exception 'guard: handle_new_user() has no arm for the Admin API app-metadata write'
      using errcode = '23514';
  end if;

  if position('Invalid account_type' in v_fn) = 0 then
    raise exception 'guard: handle_new_user() no longer rejects an unknown account type'
      using errcode = '23514';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'auth.users'::regclass
      and tgname in ('on_auth_user_created', 'on_auth_user_metadata_changed')
      and tgenabled <> 'D'
    group by tgrelid
    having count(*) = 2
  ) then
    raise exception 'guard: auth.users is missing the insert or app-metadata trigger'
      using errcode = '23514';
  end if;
end $$;
