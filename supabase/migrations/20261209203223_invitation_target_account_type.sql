-- ==========================================================
-- ADR-0016 §4.5, slice 5: the invitation names the persona.
--
-- An organization invitation carries the account type its invitee becomes, so
-- an untyped caller who accepts it is typed in the same transaction as the
-- membership instead of being asked a question the invitation already answers.
-- A class invitation never creates an account, so it carries no type (the CHECK
-- below makes that a schema invariant, not a convention).
--
-- The column is nullable on purpose: existing rows have no recorded intent, and
-- a role does not map 1:1 to a persona. `InvitationService` requires a resolved
-- type on every NEW organization invitation and writes null for a class one, so
-- the nullability is a migration/legacy fact, not a write path. A follow-up
-- tightens the column once no nulls remain outside class invites.
--
-- Re-runnable: `add column if not exists`, a guarded constraint DO block and a
-- `create or replace` of the accept RPC all end in the same state.
-- ==========================================================

alter table public.invitations
  add column if not exists target_account_type public.account_type;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.invitations'::regclass
      and conname = 'invitations_class_target_type_check'
  ) then
    alter table public.invitations
      add constraint invitations_class_target_type_check
      check (group_id is null or target_account_type is null);
  end if;
end;
$$;

-- ==========================================================
-- Backfill: an existing pending row has no recorded intent, so only the
-- unambiguous mapping is applied (`teacher`/`admin` → educator, `member` →
-- student). `admin` is deliberately included: the persona a role invites is the
-- role's shape, and an org admin who must be a manager can be edited later.
-- A custom role name says nothing, so its row stays null — and a null row types
-- nobody: the accept refuses it with a bounded 422 before any write
-- (ADR-0016 §4.1, §4.5).
-- ==========================================================
update public.invitations i
set target_account_type = case r.name
  when 'teacher' then 'educator'::public.account_type
  when 'admin' then 'educator'::public.account_type
  else 'student'::public.account_type
end
from public.org_roles r
where i.target_org_role_id = r.id
  and i.target_account_type is null
  and i.group_id is null
  and r.name in ('teacher', 'admin', 'member');

-- ==========================================================
-- The accept RPC types an untyped caller from the invitation row, in the same
-- transaction as the claim and the membership, before the membership is
-- applied. It reuses `_apply_account_type` (the one writer from slice 2), so the
-- row, the plan key and the claim still move together and there is no second
-- writer to drift. A typed account answers `conflict` there, so an invitation
-- never retypes an existing persona and a mismatch is ignored, not refused.
--
-- Nothing reads `raw_user_meta_data`: a forged `user_metadata.account_type` at
-- signup has no path into the type. Everything else is the slice-2b class-invite
-- body, unchanged.
-- ==========================================================
create or replace function public.accept_org_invitation(p_token text, p_user_id uuid)
returns table (organization_id uuid, organization_name text, org_role_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite   public.invitations%rowtype;
  v_org_name text;
  v_group_id uuid;
begin
  select i.* into v_invite
  from public.invitations i
  where i.token = p_token
  for update;

  if not found then
    return;
  end if;

  -- `IS TRUE` (not `<> false`) is null-safe: a legacy NULL row is still claimable
  -- and a claimed one is not.
  if v_invite.is_accepted is true then
    return;
  end if;

  if v_invite.expires_at < now() then
    return;
  end if;

  if v_invite.organization_id is null then
    return;
  end if;

  -- A target role from another organization would grant that tenant's scopes.
  if not exists (
    select 1
    from public.org_roles r
    where r.id = v_invite.target_org_role_id
      and r.organization_id = v_invite.organization_id
  ) then
    return;
  end if;

  -- A class invite's group must belong to the invitation's organization (the
  -- write trigger enforces the same on insert/update; re-checked here as the
  -- accept-side backstop).
  if v_invite.group_id is not null and not exists (
    select 1
    from public.groups g
    where g.id = v_invite.group_id
      and g.organization_id = v_invite.organization_id
  ) then
    return;
  end if;

  select o.name into v_org_name
  from public.organizations o
  where o.id = v_invite.organization_id;

  if v_org_name is null then
    return;
  end if;

  -- Class invite (D7): the invitee must already be an org member. Checked
  -- BEFORE the claim so a refused accept leaves the token usable, and so a
  -- class invite can never create an org membership or grant an org role.
  if v_invite.group_id is not null and not exists (
    select 1
    from public.org_members m
    where m.organization_id = v_invite.organization_id
      and m.user_id = p_user_id
  ) then
    return;
  end if;

  -- ADR-0016 §4.5: the invitation row types an untyped caller, before the
  -- membership. `complete` types only an untyped row, answers `unchanged` for
  -- the same value and `conflict` for a different one, so a typed account keeps
  -- the persona it already has.
  if v_invite.group_id is null and v_invite.target_account_type is not null then
    perform public._apply_account_type(p_user_id, v_invite.target_account_type::text, 'complete');
  end if;

  update public.invitations
  set is_accepted = true
  where id = v_invite.id;

  if v_invite.group_id is not null then
    -- Class invite: the org-membership write is a no-op for the existing
    -- member (DO NOTHING keeps their current org role), the target group is
    -- joined with the invited role (idempotent upsert), and the default group
    -- join matches the org path. The org_members insert is SELF-GUARDING: the
    -- membership row must exist in this statement's own snapshot, so a row
    -- deleted between the D7 pre-check above and this statement (READ
    -- COMMITTED re-snapshots every statement) inserts nothing.
    insert into public.org_members (organization_id, user_id, org_role_id)
    select v_invite.organization_id, p_user_id, v_invite.target_org_role_id
    where exists (
      select 1
      from public.org_members m
      where m.organization_id = v_invite.organization_id
        and m.user_id = p_user_id
    )
    on conflict on constraint org_members_organization_id_user_id_key
    do nothing;

    insert into public.group_members (group_id, user_id, role)
    values (v_invite.group_id, p_user_id, v_invite.target_group_role)
    on conflict on constraint group_members_group_id_user_id_key
    do update set role = excluded.role;

    select g.id into v_group_id
    from public.groups g
    where g.organization_id = v_invite.organization_id
      and g.is_default;

    if v_group_id is not null then
      insert into public.group_members (group_id, user_id, role)
      values (v_group_id, p_user_id, 'member')
      on conflict on constraint group_members_group_id_user_id_key do nothing;
    end if;
  else
    -- Org invite: re-accepting an existing member updates their `org_role_id`
    -- instead of failing on `UNIQUE(organization_id, user_id)`; an existing
    -- `group_members` row is left alone (DO NOTHING), so a re-accept cannot
    -- downgrade a member's group role.
    insert into public.org_members (organization_id, user_id, org_role_id)
    values (v_invite.organization_id, p_user_id, v_invite.target_org_role_id)
    on conflict on constraint org_members_organization_id_user_id_key
    do update set org_role_id = excluded.org_role_id;

    select g.id into v_group_id
    from public.groups g
    where g.organization_id = v_invite.organization_id
      and g.is_default;

    if v_group_id is not null then
      insert into public.group_members (group_id, user_id, role)
      values (v_group_id, p_user_id, 'member')
      on conflict on constraint group_members_group_id_user_id_key do nothing;
    end if;
  end if;

  return query select v_invite.organization_id, v_org_name, v_invite.target_org_role_id;
end;
$$;

revoke all on function public.accept_org_invitation(text, uuid) from public, anon, authenticated;
grant execute on function public.accept_org_invitation(text, uuid) to service_role;

-- ==========================================================
-- Closing guard: the column, its nullability, the class CHECK and the RPC
-- body this file owns. Behaviour lives in
-- `__tests__/integration/invitation-account-type.test.ts`, which replays this
-- file, so a mutation of it is what the assertions measure.
-- ==========================================================
do $$
declare
  v_fn text;
begin
  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.invitations'::regclass
      and attname = 'target_account_type'
      and not attisdropped
      and not attnotnull
  ) then
    raise exception 'guard: invitations.target_account_type is missing or NOT NULL'
      using errcode = '23514';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.invitations'::regclass
      and conname = 'invitations_class_target_type_check'
  ) then
    raise exception 'guard: a class invitation can carry a target account type'
      using errcode = '23514';
  end if;

  select pg_get_functiondef('public.accept_org_invitation(text, uuid)'::regprocedure) into v_fn;

  if position('v_invite.target_account_type' in v_fn) = 0 then
    raise exception 'guard: accept_org_invitation no longer types the caller from the invitation'
      using errcode = '23514';
  end if;

  if position('_apply_account_type' in v_fn) = 0 then
    raise exception 'guard: accept_org_invitation no longer uses the one account-type writer'
      using errcode = '23514';
  end if;

  if position('raw_user_meta_data' in v_fn) > 0 then
    raise exception 'guard: accept_org_invitation trusts client-supplied metadata'
      using errcode = '23514';
  end if;

  if exists (
    select 1 from public.invitations
    where group_id is not null
      and target_account_type is not null
  ) then
    raise exception 'guard: a class invitation carries a target account type'
      using errcode = '23514';
  end if;
end;
$$;
