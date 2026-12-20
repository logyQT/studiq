-- Topic search (#1327). Same access rule as `search_decks`, with no "no filter"
-- branch (#947): with an organisation it reads the caller's topics and the topics
-- shared to their groups there; without one it reads only the caller's personal
-- topics. The card count stays inside the same organisation bound. The caller is
-- `auth.uid()`, never an argument (ADR-0021).
-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.search_topics(
  search_query text,
  result_limit int DEFAULT 3,
  p_organization_id uuid DEFAULT NULL
)
RETURNS TABLE (id uuid, name text, card_count int, rank real)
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
    t.id,
    t.name,
    (
      SELECT COUNT(*)::int
      FROM public.flashcard_topic_assignments a
      JOIN public.flashcards f ON f.id = a.flashcard_id
      WHERE a.topic_id = t.id
        AND f.organization_id IS NOT DISTINCT FROM p_organization_id
        AND (p_organization_id IS NOT NULL OR f.created_by = auth.uid())
    ),
    pg_catalog.ts_rank(t.search_vector, q.prefix) AS rank
  FROM public.topics t CROSS JOIN q
  WHERE (t.search_vector @@ q.prefix OR t.search_vector @@ q.en)
    AND CASE
      WHEN p_organization_id IS NULL
        THEN t.organization_id IS NULL AND t.created_by = auth.uid()
      ELSE t.organization_id = p_organization_id AND (
        t.created_by = auth.uid()
        OR (t.visibility = 'group' AND EXISTS (
          SELECT 1 FROM public.topic_groups tg
          JOIN public.group_members gm ON gm.group_id = tg.group_id
          WHERE tg.topic_id = t.id AND gm.user_id = auth.uid()
        ))
      )
    END
  ORDER BY rank DESC, t.name
  LIMIT result_limit
$$;

REVOKE ALL ON FUNCTION public.search_topics(text, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_topics(text, integer, uuid)
  TO service_role, authenticated;
