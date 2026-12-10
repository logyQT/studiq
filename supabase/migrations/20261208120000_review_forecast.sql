-- Review forecast (#1325): reviews that come due per UTC day, for the caller.
-- The access, suspension and leech rules are those of get_due_breakdown, so the
-- forecast counts the cards that the review session serves.
CREATE OR REPLACE FUNCTION public.get_review_forecast(
  p_user_id uuid,
  p_days integer,
  p_created_by uuid DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL,
  p_personal_only boolean DEFAULT false
)
RETURNS TABLE (day date, due integer, overdue integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH bounds AS (
    SELECT (NOW() AT TIME ZONE 'UTC')::date AS today
  ),
  scheduled AS (
    -- A resting leech comes back when its rest ends, not before.
    SELECT (GREATEST(rs.next_review_at, rs.leech_rest_until) AT TIME ZONE 'UTC')::date AS on_day
    FROM public.flashcards f
    JOIN public.flashcard_review_state rs ON rs.flashcard_id = f.id AND rs.user_id = p_user_id
    WHERE rs.next_review_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.suspended_decks sd
        WHERE sd.deck_id = f.deck_id AND sd.user_id = p_user_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.suspended_cards sc
        WHERE sc.flashcard_id = f.id AND sc.user_id = p_user_id
      )
      AND (
        (p_personal_only AND f.organization_id IS NULL AND f.created_by = p_user_id)
        OR (NOT p_personal_only AND (
          (p_created_by IS NULL AND p_organization_id IS NULL)
          OR (p_created_by IS NOT NULL AND p_organization_id IS NOT NULL
              AND f.created_by = p_created_by AND f.organization_id = p_organization_id)
          OR (p_created_by IS NULL AND p_organization_id IS NOT NULL
              AND f.organization_id = p_organization_id
              AND (
                f.created_by = p_user_id
                OR (f.visibility = 'group' AND EXISTS (
                  SELECT 1 FROM public.deck_groups dg
                  JOIN public.group_members gm ON gm.group_id = dg.group_id
                  WHERE dg.deck_id = f.deck_id AND gm.user_id = p_user_id
                ))
              ))
          OR (p_created_by IS NOT NULL AND p_organization_id IS NULL AND f.created_by = p_created_by)
        ))
      )
  )
  SELECT GREATEST(s.on_day, b.today),
         (COUNT(*) FILTER (WHERE s.on_day >= b.today))::int,
         (COUNT(*) FILTER (WHERE s.on_day < b.today))::int
  FROM scheduled s CROSS JOIN bounds b
  WHERE s.on_day < b.today + p_days
  GROUP BY 1
$$;

REVOKE ALL ON FUNCTION public.get_review_forecast(uuid, integer, uuid, uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_review_forecast(uuid, integer, uuid, uuid, boolean)
  TO service_role, authenticated;
