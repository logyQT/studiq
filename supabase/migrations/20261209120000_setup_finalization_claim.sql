-- ==========================================================
-- ADR-0016 §4.3/§4.7, slice 4 fixer round 1: claim the key first.
--
-- The first design inserted the answer after the action, so two packets with
-- the same key could both run the action before one insert lost the race. The
-- row now exists before the packet writes anything: a `pending` row decides the
-- winner, a `complete` row is the replay answer, and a `failed` row is the
-- resume point. `account_type` and `action` make the stored row authoritative
-- on a replay, and `organization_id` is written as soon as the created space is
-- known so a retry repairs membership instead of creating a second space.
--
-- Rows are still read and written by the service role only: RLS is enabled with
-- no policy, so anon and authenticated see nothing even with a grant.
-- ==========================================================

alter table public.setup_finalizations
  add column status text not null default 'pending',
  add column account_type text not null default 'student',
  add column action text not null default 'skip',
  add column updated_at timestamptz not null default now();

alter table public.setup_finalizations
  add constraint setup_finalizations_status
    check (status in ('pending', 'complete', 'failed')),
  add constraint setup_finalizations_account_type
    check (account_type in ('student', 'educator', 'manager')),
  add constraint setup_finalizations_action
    check (action in ('join', 'create', 'skip'));

comment on column public.setup_finalizations.status is
  'pending: a request owns the key; complete: the stored answer; failed: a retry resumes from organization_id.';

grant update on table public.setup_finalizations to service_role;
