-- ==========================================================
-- ADR-0016 §4.3/§4.7, slice 4: one idempotent finalize packet.
--
-- The client sends the whole first run in one request. A retried packet must
-- return the first answer and create no second space or membership, so the key
-- and its answer are stored per user. The row is claimed before the action by
-- 20261209120000_setup_finalization_claim.sql, which adds the status, persona,
-- action and resume columns.
--
-- Rows are read and written by the service role only: RLS is enabled with no
-- policy, so the anon and authenticated roles see nothing even if a grant is
-- ever added by default.
-- ==========================================================

create table public.setup_finalizations (
  user_id uuid not null references auth.users (id) on delete cascade,
  idempotency_key text not null,
  destination text not null,
  organization_id uuid references public.organizations (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, idempotency_key),
  constraint setup_finalizations_key_length
    check (char_length(idempotency_key) between 8 and 128),
  constraint setup_finalizations_destination
    check (destination in ('/app', '/edu', '/manage'))
);

comment on table public.setup_finalizations is
  'ADR-0016 §4.3: the stored answer of a finalize packet, keyed per user.';

alter table public.setup_finalizations enable row level security;

revoke all on table public.setup_finalizations from anon, authenticated;
grant select, insert on table public.setup_finalizations to service_role;
