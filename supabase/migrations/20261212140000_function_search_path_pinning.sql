-- Pin the search_path on the 14 functions that the database linter reports as
-- `function_search_path_mutable`.
--
-- With no search_path, PostgreSQL resolves an unqualified name through the
-- schemas of the caller's search_path. `handle_new_user` is SECURITY DEFINER:
-- it runs with the owner's rights, so a caller who can create an object in a
-- schema that resolves first can make the function read or write that object
-- instead of the intended one, with the owner's privileges. An empty
-- search_path forces every name in the body to resolve explicitly.
--
-- Three bodies name an object that an empty search_path cannot resolve: two use
-- unqualified table names, and `search_flashcards` uses the unqualified text
-- search configuration `polish` (it lives in `public`). They are recreated here
-- with the same body and schema-qualified names, then pinned like the other
-- eleven. `CREATE OR REPLACE` clears the function's settings, so every pin
-- comes after the recreations.

CREATE OR REPLACE FUNCTION public.count_new_cards(p_user_id uuid, p_filter_type text DEFAULT 'own'::text, p_organization_id uuid DEFAULT NULL::uuid, p_personal_only boolean DEFAULT false)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_count
  FROM public.flashcards f
  WHERE
    CASE
      WHEN p_personal_only THEN f.organization_id IS NULL AND f.created_by = p_user_id
      WHEN p_filter_type = 'impossible' THEN FALSE
      WHEN p_filter_type = 'any' THEN TRUE
      WHEN p_filter_type = 'own' THEN f.created_by = p_user_id
        AND (p_organization_id IS NULL OR f.organization_id = p_organization_id)
      WHEN p_filter_type = 'university' THEN f.organization_id = p_organization_id
        AND (
          f.created_by = p_user_id
          OR (
            f.visibility = 'group'
            AND EXISTS (
              SELECT 1 FROM public.deck_groups dg
              JOIN public.group_members gm ON gm.group_id = dg.group_id
              WHERE dg.deck_id = f.deck_id AND gm.user_id = p_user_id
            )
          )
        )
      ELSE FALSE
    END
    AND NOT EXISTS (
      SELECT 1 FROM public.flashcard_review_state rs
      WHERE rs.flashcard_id = f.id AND rs.user_id = p_user_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.suspended_decks sd
      WHERE sd.deck_id = f.deck_id AND sd.user_id = p_user_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.suspended_cards sc
      WHERE sc.flashcard_id = f.id AND sc.user_id = p_user_id
    );

  RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_due_flashcards(p_user_id uuid, p_filter_type text DEFAULT 'own'::text, p_organization_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20, p_deck_ids uuid[] DEFAULT NULL::uuid[], p_topic_ids uuid[] DEFAULT NULL::uuid[], p_new_card_limit integer DEFAULT 5, p_new_only boolean DEFAULT false, p_personal_only boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_result JSON;
BEGIN
  WITH matching AS (
    SELECT f.id, f.front, f.back, f.created_at
    FROM public.flashcards f
    WHERE
      CASE
        WHEN p_personal_only THEN f.organization_id IS NULL AND f.created_by = p_user_id
        WHEN p_filter_type = 'impossible' THEN FALSE
        WHEN p_filter_type = 'any' THEN TRUE
        WHEN p_filter_type = 'own' THEN f.created_by = p_user_id
          AND (p_organization_id IS NULL OR f.organization_id = p_organization_id)
        WHEN p_filter_type = 'university' THEN f.organization_id = p_organization_id
          AND (
            f.created_by = p_user_id
            OR (
              f.visibility = 'group'
              AND EXISTS (
                SELECT 1 FROM public.deck_groups dg
                JOIN public.group_members gm ON gm.group_id = dg.group_id
                WHERE dg.deck_id = f.deck_id AND gm.user_id = p_user_id
              )
            )
          )
        ELSE FALSE
      END
      AND (p_deck_ids IS NULL OR f.deck_id = ANY(p_deck_ids))
      AND (p_topic_ids IS NULL OR f.id IN (
        SELECT flashcard_id FROM public.flashcard_topic_assignments WHERE topic_id = ANY(p_topic_ids)
      ))
      AND NOT EXISTS (
        SELECT 1 FROM public.suspended_decks sd
        WHERE sd.deck_id = f.deck_id AND sd.user_id = p_user_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.suspended_cards sc
        WHERE sc.flashcard_id = f.id AND sc.user_id = p_user_id
      )
  ),
  with_state AS (
    SELECT
      m.id, m.front, m.back, m.created_at,
      rs.easiness_factor, rs.interval_days, rs.interval_unit, rs.repetitions,
      rs.next_review_at, rs.last_reviewed_at, rs.last_quality,
      rs.learning_state, rs.learning_step, rs.sm2_lapse_count, rs.is_leech,
      rs.leech_stage, rs.leech_rest_until
    FROM matching m
    LEFT JOIN public.flashcard_review_state rs
      ON rs.flashcard_id = m.id AND rs.user_id = p_user_id
  ),
  due_cards AS (
    SELECT * FROM with_state
    WHERE easiness_factor IS NOT NULL
      AND next_review_at <= NOW()
      AND (leech_rest_until IS NULL OR leech_rest_until <= NOW())
    ORDER BY next_review_at ASC
    LIMIT p_limit
  ),
  new_cards AS (
    SELECT * FROM with_state
    WHERE easiness_factor IS NULL
    ORDER BY created_at ASC
    LIMIT p_new_card_limit
  ),
  combined AS (
    SELECT * FROM due_cards WHERE NOT p_new_only
    UNION ALL
    SELECT * FROM new_cards WHERE p_new_only
    LIMIT p_limit
  )
  SELECT COALESCE(
    (SELECT json_agg(json_build_object(
      'id', c.id,
      'front', c.front,
      'back', c.back,
      'createdAt', c.created_at,
      'reviewState', CASE WHEN c.easiness_factor IS NOT NULL THEN
        json_build_object(
          'easinessFactor', c.easiness_factor,
          'intervalValue', c.interval_days,
          'intervalUnit', c.interval_unit,
          'repetitions', c.repetitions,
          'nextReviewAt', c.next_review_at,
          'lastReviewedAt', c.last_reviewed_at,
          'lastQuality', c.last_quality,
          'learningState', c.learning_state,
          'learningStep', c.learning_step,
          'sm2LapseCount', c.sm2_lapse_count,
          'isLeech', c.is_leech,
          'leechStage', c.leech_stage,
          'leechRestUntil', c.leech_rest_until
        )
      ELSE NULL END,
      'deckName', (SELECT fd.name FROM public.flashcard_decks fd WHERE fd.id = f.deck_id),
      'topicNames', COALESCE(
        (SELECT array_agg(DISTINCT t.name)
         FROM public.flashcard_topic_assignments fta
         JOIN public.topics t ON t.id = fta.topic_id
         WHERE fta.flashcard_id = c.id),
        '{}'
      )
    )) FROM combined c LEFT JOIN public.flashcards f ON f.id = c.id),
    '[]'::json
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_flashcards(search_query text, result_limit integer DEFAULT 10, p_user_id uuid DEFAULT NULL::uuid, p_organization_id uuid DEFAULT NULL::uuid, p_personal_only boolean DEFAULT false)
 RETURNS TABLE(id uuid, front text, back text, rank real, deck_id uuid, deck_name text)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  en_query tsquery;
  pl_query tsquery;
BEGIN
  IF search_query IS NULL OR trim(search_query) = '' THEN
    RETURN;
  END IF;

  en_query := plainto_tsquery('english', search_query);
  pl_query := plainto_tsquery('public.polish', search_query);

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
$function$;

ALTER FUNCTION public.update_updated_at_column() SET search_path = '';
ALTER FUNCTION public.update_deck_updated_at_on_flashcard_change() SET search_path = '';
ALTER FUNCTION public.get_user_group_ids(uuid, uuid) SET search_path = '';
ALTER FUNCTION public.handle_new_user() SET search_path = '';
ALTER FUNCTION public.get_accessible_flashcard_decks(uuid, uuid, uuid) SET search_path = '';
ALTER FUNCTION public.get_accessible_flashcards(uuid, uuid, uuid[], uuid[], uuid, uuid) SET search_path = '';
ALTER FUNCTION public.get_accessible_question_banks(uuid, uuid, uuid) SET search_path = '';
ALTER FUNCTION public.get_accessible_questions(uuid, uuid, text, uuid, uuid[], uuid[], text) SET search_path = '';
ALTER FUNCTION public.get_accessible_topics(uuid, uuid, uuid) SET search_path = '';
ALTER FUNCTION public.search_flashcards(text, integer, uuid, uuid, boolean) SET search_path = '';
ALTER FUNCTION public.get_due_flashcards(uuid, text, uuid, integer, uuid[], uuid[], integer, boolean, boolean) SET search_path = '';
ALTER FUNCTION public.get_due_breakdown(uuid, uuid, uuid, uuid[], uuid[], boolean) SET search_path = '';
ALTER FUNCTION public.get_practice_state_breakdown(uuid, uuid, uuid, boolean) SET search_path = '';
ALTER FUNCTION public.count_new_cards(uuid, text, uuid, boolean) SET search_path = '';
