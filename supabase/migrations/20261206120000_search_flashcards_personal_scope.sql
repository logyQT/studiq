-- ==========================================
-- search_flashcards: an explicit personal flag (#1711).
--
-- A NULL `p_organization_id` means "any org", so the RPC cannot express the
-- personal scope's `organization_id IS NULL` conjunct. Without the flag a
-- personal caller who also owns many org cards could fill `result_limit` with
-- org rows and see an empty answer for cards they own.
--
-- `p_personal_only` applies the conjunct inside the same call and keeps the
-- ranking. It reads rows only: no row, policy, plan, limit or catalogue entry
-- changes. A new parameter is a new signature, so this migration drops the old
-- function. The default (`false`) keeps every existing caller's answer.
-- ==========================================

DROP FUNCTION IF EXISTS public.search_flashcards(text, integer, uuid, uuid);

CREATE OR REPLACE FUNCTION public.search_flashcards(
  search_query text,
  result_limit int DEFAULT 10,
  p_user_id uuid DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL,
  p_personal_only boolean DEFAULT false
)
RETURNS TABLE(
  id uuid,
  front text,
  back text,
  rank real,
  deck_id uuid,
  deck_name text
)
LANGUAGE plpgsql STABLE
AS $$
DECLARE
  en_query tsquery;
  pl_query tsquery;
BEGIN
  IF search_query IS NULL OR trim(search_query) = '' THEN
    RETURN;
  END IF;

  en_query := plainto_tsquery('english', search_query);
  pl_query := plainto_tsquery('polish', search_query);

  RETURN QUERY
  SELECT
    f.id,
    f.front,
    f.back,
    ts_rank(f.search_vector, en_query) + ts_rank(f.search_vector, pl_query) AS rank,
    d.id,
    d.name
  FROM public.flashcards f
  LEFT JOIN public.flashcard_decks d ON d.id = f.deck_id
  WHERE (f.search_vector @@ en_query OR f.search_vector @@ pl_query)
    AND (
      CASE
        WHEN p_personal_only
          -- A NULL `p_user_id` matches no row, so a personal call without a
          -- caller fails closed.
          THEN f.organization_id IS NULL AND f.created_by = p_user_id
        ELSE (p_organization_id IS NULL OR f.organization_id = p_organization_id)
          AND (p_user_id IS NULL OR f.created_by = p_user_id)
      END
    )
  ORDER BY rank DESC
  LIMIT result_limit;
END;
$$;

-- A new signature comes back with the platform's default EXECUTE grant to
-- PUBLIC and anon, which the hardening migration's `ALTER DEFAULT PRIVILEGES`
-- does not cover (observed on this function in the integration job). Revoke it
-- explicitly, then grant the backend and the web app's user session.
-- `grant-parity.test.ts` fails on a public function anon can execute.
REVOKE ALL ON FUNCTION public.search_flashcards(text, integer, uuid, uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_flashcards(text, integer, uuid, uuid, boolean)
  TO service_role, authenticated;
