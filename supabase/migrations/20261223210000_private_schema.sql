-- ==========================================
-- A schema outside the API surface (#1947, ADR-0021).
--
-- `private` is not in `api.schemas` and not in `extra_search_path`, so PostgREST
-- serves nothing from it. A function that is not a client RPC belongs here.
-- USAGE lets a policy call `private.fn()` as the querying role; `anon` gets none.
-- ==========================================

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;
