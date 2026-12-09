-- ==========================================================
-- ADR-0016 §4.3: a row written before the claim columns existed is an answer.
--
-- 20261209120000 added `status` with a `pending` default, so every row the
-- previous design wrote (only after its action had run) became `pending` and its
-- key answers 409 for ever. This migration runs immediately after the column
-- exists, before the new finalize path is deployed, so every row it sees is such
-- a legacy answer. A fresh database has no row here.
-- ==========================================================

update public.setup_finalizations
   set status = 'complete',
       updated_at = now()
 where status = 'pending';
