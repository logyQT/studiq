-- Deck search (#1327). The access rule has no "no filter" branch (#947): with an
-- organisation it reads the caller's decks and the decks shared to their groups
-- there; without one it reads only the caller's personal decks.
CREATE OR REPLACE FUNCTION public.search_decks(
  search_query text,
  result_limit int DEFAULT 3,
  p_user_id uuid DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL
)
RETURNS TABLE (id uuid, name text, shared boolean, card_count int, rank real)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH q AS (
    SELECT
      pg_catalog.plainto_tsquery('pg_catalog.english', search_query) AS en,
      -- Every word is a prefix, so "anat" finds "Anatomia".
      (
        SELECT pg_catalog.to_tsquery('public.polish', pg_catalog.string_agg(word || ':*', ' & '))
        FROM pg_catalog.regexp_split_to_table(search_query, '[^[:alnum:]]+') AS word
        WHERE word <> ''
      ) AS prefix
  )
  SELECT
    d.id,
    d.name,
    d.visibility = 'group',
    (SELECT COUNT(*)::int FROM public.flashcards f WHERE f.deck_id = d.id),
    pg_catalog.ts_rank(d.search_vector, q.prefix) AS rank
  FROM public.flashcard_decks d CROSS JOIN q
  WHERE (d.search_vector @@ q.prefix OR d.search_vector @@ q.en)
    AND CASE
      WHEN p_organization_id IS NULL
        THEN d.organization_id IS NULL AND d.created_by = p_user_id
      ELSE d.organization_id = p_organization_id AND (
        d.created_by = p_user_id
        OR (d.visibility = 'group' AND EXISTS (
          SELECT 1 FROM public.deck_groups dg
          JOIN public.group_members gm ON gm.group_id = dg.group_id
          WHERE dg.deck_id = d.id AND gm.user_id = p_user_id
        ))
      )
    END
  ORDER BY rank DESC, d.name
  LIMIT result_limit
$$;

REVOKE ALL ON FUNCTION public.search_decks(text, integer, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_decks(text, integer, uuid, uuid)
  TO service_role, authenticated;
