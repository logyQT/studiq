-- ==========================================================
-- #1865 slice 2: bounded practice stats reads.
--
-- `getStatsAll`, `getAllCardStats` and `getStatsForFlashcard` loaded practice
-- and review-state rows through PostgREST with the 1,000-row cap, and moved
-- suspension id sets through `in`/`not.in` URL filters. The functions below
-- aggregate in SQL, apply the suspension predicates before the page slice, and
-- use `private.practice_card_in_scope` (slice 1) for scope parity.
--
-- Every public RPC is SECURITY INVOKER with `auth.uid()` as the actor and an
-- empty `search_path`. RLS remains the tenant boundary.
-- ==========================================================

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.get_practice_stats_summary(
  p_personal_only boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_personal_only boolean := COALESCE(p_personal_only, false);
  v_total_practiced integer := 0;
  v_total_due integer := 0;
  v_total_reviewed integer := 0;
  v_average_ef numeric := 0;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object(
      'totalPracticed', 0,
      'totalDue', 0,
      'totalCardsReviewed', 0,
      'averageEasinessFactor', 0
    );
  END IF;

  SELECT COUNT(*)::int
  INTO v_total_practiced
  FROM public.flashcard_practice p
  JOIN public.flashcards f ON f.id = p.flashcard_id
  WHERE p.user_id = v_user
    AND NOT EXISTS (
      SELECT 1
      FROM public.suspended_decks sd
      WHERE sd.user_id = v_user
        AND sd.deck_id = f.deck_id
    )
    AND (
      NOT v_personal_only
      OR (f.organization_id IS NULL AND f.created_by = v_user)
    );

  SELECT
    COUNT(*)::int,
    COUNT(*) FILTER (WHERE rs.next_review_at <= NOW())::int,
    COALESCE(ROUND(AVG(rs.easiness_factor)::numeric, 2), 0)
  INTO v_total_reviewed, v_total_due, v_average_ef
  FROM public.flashcard_review_state rs
  JOIN public.flashcards f ON f.id = rs.flashcard_id
  WHERE rs.user_id = v_user
    AND NOT EXISTS (
      SELECT 1
      FROM public.suspended_decks sd
      WHERE sd.user_id = v_user
        AND sd.deck_id = f.deck_id
    )
    AND (
      NOT v_personal_only
      OR (f.organization_id IS NULL AND f.created_by = v_user)
    );

  RETURN jsonb_build_object(
    'totalPracticed', v_total_practiced,
    'totalDue', v_total_due,
    'totalCardsReviewed', v_total_reviewed,
    'averageEasinessFactor', v_average_ef
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_practice_stats_summary(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_practice_stats_summary(boolean)
  TO authenticated, service_role;

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.get_card_stats_page(
  p_filter_type text DEFAULT 'own',
  p_organization_id uuid DEFAULT NULL,
  p_personal_only boolean DEFAULT false,
  p_state text DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_count integer;
  v_items jsonb;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('items', '[]'::jsonb, 'hasMore', false);
  END IF;

  WITH page AS (
    SELECT f.id, f.front, f.back, f.created_at
    FROM public.flashcards f
    WHERE private.practice_card_in_scope(
        f, p_filter_type, p_organization_id, COALESCE(p_personal_only, false)
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.suspended_decks sd
        WHERE sd.user_id = v_user
          AND sd.deck_id = f.deck_id
      )
      AND (
        p_state IS DISTINCT FROM 'suspended'
        OR EXISTS (
          SELECT 1
          FROM public.suspended_cards sc
          WHERE sc.flashcard_id = f.id
            AND sc.user_id = v_user
        )
      )
      AND (p_after_id IS NULL OR f.id > p_after_id)
    ORDER BY f.id
    LIMIT v_limit + 1
  ),
  limited AS (
    SELECT * FROM page ORDER BY id LIMIT v_limit
  ),
  practice AS (
    SELECT
      p.flashcard_id,
      COUNT(*)::int AS total_attempts,
      COUNT(*) FILTER (WHERE p.was_correct)::int AS correct_attempts,
      COUNT(*) FILTER (WHERE NOT p.was_correct)::int AS wrong_attempts,
      MAX(p.practiced_at) AS last_practiced_at
    FROM public.flashcard_practice p
    JOIN limited l ON l.id = p.flashcard_id
    WHERE p.user_id = v_user
    GROUP BY p.flashcard_id
  )
  SELECT
    (SELECT COUNT(*)::int FROM page),
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', l.id,
            'front', l.front,
            'back', l.back,
            'createdAt', l.created_at,
            'state', CASE
              WHEN rs.flashcard_id IS NULL THEN 'new'
              WHEN COALESCE(rs.is_leech, false) THEN 'leech'
              ELSE COALESCE(rs.learning_state, 'new')
            END,
            'totalAttempts', COALESCE(p.total_attempts, 0),
            'correctRate', CASE
              WHEN COALESCE(p.total_attempts, 0) > 0
                THEN ROUND(p.correct_attempts * 100.0 / p.total_attempts)::int
              ELSE 0
            END,
            'lastPracticedAt', p.last_practiced_at,
            'easinessFactor', rs.easiness_factor,
            'intervalValue', rs.interval_days,
            'intervalUnit', CASE
              WHEN rs.interval_unit IN ('minutes', 'days') THEN rs.interval_unit
              ELSE NULL
            END,
            'nextReviewAt', rs.next_review_at,
            'repetitions', rs.repetitions,
            'isLeech', COALESCE(rs.is_leech, false),
            'suspended', EXISTS (
              SELECT 1
              FROM public.suspended_cards sc
              WHERE sc.flashcard_id = l.id
                AND sc.user_id = v_user
            ),
            'leechStage', COALESCE(rs.leech_stage, 0),
            'leechRestUntil', rs.leech_rest_until,
            'learningStep', rs.learning_step,
            'mistakeCount', COALESCE(p.wrong_attempts, 0)
          )
          ORDER BY l.id
        )
        FROM limited l
        LEFT JOIN public.flashcard_review_state rs
          ON rs.flashcard_id = l.id
         AND rs.user_id = v_user
        LEFT JOIN practice p ON p.flashcard_id = l.id
      ),
      '[]'::jsonb
    )
  INTO v_count, v_items;

  RETURN jsonb_build_object(
    'items', v_items,
    'hasMore', v_count > v_limit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_card_stats_page(text, uuid, boolean, text, uuid, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_card_stats_page(text, uuid, boolean, text, uuid, integer)
  TO authenticated, service_role;

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.get_flashcard_practice_aggregate(
  p_flashcard_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'totalAttempts', COUNT(*)::int,
    'correctAttempts', COUNT(*) FILTER (WHERE p.was_correct)::int,
    'responseTimeMsSum', COALESCE(SUM(p.response_time_ms), 0)::bigint
  )
  FROM public.flashcard_practice p
  WHERE p.user_id = auth.uid()
    AND p.flashcard_id = p_flashcard_id
$$;

REVOKE ALL ON FUNCTION public.get_flashcard_practice_aggregate(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_flashcard_practice_aggregate(uuid)
  TO authenticated, service_role;
