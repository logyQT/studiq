-- ==========================================
-- Practice RPCs: an explicit personal scope (#1785).
--
-- A NULL `p_organization_id` means "any org" in these functions, so a personal
-- caller cannot express `organization_id IS NULL`. The practice surfaces passed
-- `ctx.activeOrgId` (NULL in the personal scope), and the RPCs read that NULL as
-- "no org restriction". The personal answer therefore counted every org card the
-- caller created (#1711).
--
-- `p_personal_only` is the same explicit flag `search_flashcards` took in
-- 20261207100000_search_flashcards_personal_scope.sql. When it is true the
-- function reads only `organization_id IS NULL AND created_by = p_user_id`.
-- When it is false every existing branch, and therefore every org-scope answer,
-- is unchanged. The default (`false`) keeps every caller that omits the flag.
--
-- A new parameter is a new signature, so each function is dropped and recreated
-- with the platform's default EXECUTE grant revoked and the backend and user
-- session granted explicitly. `grant-parity.test.ts` fails on a public function
-- anon can execute.
-- ==========================================

-- ── get_due_flashcards ─────────────────────────────────────────────────────

DROP FUNCTION IF EXISTS public.get_due_flashcards(
  uuid, text, uuid, integer, uuid[], uuid[], integer, boolean
);

CREATE OR REPLACE FUNCTION public.get_due_flashcards(
  p_user_id UUID,
  p_filter_type TEXT DEFAULT 'own',
  p_organization_id UUID DEFAULT NULL,
  p_limit INTEGER DEFAULT 20,
  p_deck_ids UUID[] DEFAULT NULL,
  p_topic_ids UUID[] DEFAULT NULL,
  p_new_card_limit INTEGER DEFAULT 5,
  p_new_only BOOLEAN DEFAULT false,
  p_personal_only BOOLEAN DEFAULT false
)
RETURNS JSON
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_result JSON;
BEGIN
  WITH matching AS (
    SELECT f.id, f.front, f.back, f.created_at
    FROM flashcards f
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
                SELECT 1 FROM deck_groups dg
                JOIN group_members gm ON gm.group_id = dg.group_id
                WHERE dg.deck_id = f.deck_id AND gm.user_id = p_user_id
              )
            )
          )
        ELSE FALSE
      END
      AND (p_deck_ids IS NULL OR f.deck_id = ANY(p_deck_ids))
      AND (p_topic_ids IS NULL OR f.id IN (
        SELECT flashcard_id FROM flashcard_topic_assignments WHERE topic_id = ANY(p_topic_ids)
      ))
      AND NOT EXISTS (
        SELECT 1 FROM suspended_decks sd
        WHERE sd.deck_id = f.deck_id AND sd.user_id = p_user_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM suspended_cards sc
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
    LEFT JOIN flashcard_review_state rs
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
      'deckName', (SELECT fd.name FROM flashcard_decks fd WHERE fd.id = f.deck_id),
      'topicNames', COALESCE(
        (SELECT array_agg(DISTINCT t.name)
         FROM flashcard_topic_assignments fta
         JOIN topics t ON t.id = fta.topic_id
         WHERE fta.flashcard_id = c.id),
        '{}'
      )
    )) FROM combined c LEFT JOIN flashcards f ON f.id = c.id),
    '[]'::json
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- ── get_due_breakdown ──────────────────────────────────────────────────────

DROP FUNCTION IF EXISTS public.get_due_breakdown(uuid, uuid, uuid, uuid[], uuid[]);

CREATE OR REPLACE FUNCTION public.get_due_breakdown(
  p_user_id uuid,
  p_created_by uuid DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL,
  p_topic_ids uuid[] DEFAULT NULL,
  p_deck_ids uuid[] DEFAULT NULL,
  p_personal_only boolean DEFAULT false
)
RETURNS json
LANGUAGE plpgsql
AS $$
DECLARE
  total int;
  next_review_at timestamptz;
  by_topic json;
  by_deck json;
BEGIN
  CREATE TEMP TABLE _due ON COMMIT DROP AS
  SELECT f.id
  FROM public.flashcards f
  JOIN public.flashcard_review_state rs ON rs.flashcard_id = f.id AND rs.user_id = p_user_id
  WHERE rs.next_review_at <= NOW()
    AND (rs.leech_rest_until IS NULL OR rs.leech_rest_until <= NOW())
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
        OR (p_created_by IS NOT NULL AND p_organization_id IS NOT NULL AND f.created_by = p_created_by AND f.organization_id = p_organization_id)
        OR (p_created_by IS NULL AND p_organization_id IS NOT NULL AND f.organization_id = p_organization_id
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
            ))
        OR (p_created_by IS NOT NULL AND p_organization_id IS NULL AND f.created_by = p_created_by)
      ))
    );

  CREATE TEMP TABLE _filtered ON COMMIT DROP AS
  SELECT d.id FROM _due d
  WHERE (p_topic_ids IS NULL OR EXISTS (
    SELECT 1 FROM public.flashcard_topic_assignments WHERE flashcard_id = d.id AND topic_id = ANY(p_topic_ids)
  ))
  AND (p_deck_ids IS NULL OR EXISTS (
    SELECT 1 FROM public.flashcards WHERE id = d.id AND deck_id = ANY(p_deck_ids)
  ));

  SELECT COUNT(*) INTO total FROM _filtered;

  CREATE TEMP TABLE _accessible ON COMMIT DROP AS
  SELECT f.id
  FROM public.flashcards f
  WHERE (
      (p_personal_only AND f.organization_id IS NULL AND f.created_by = p_user_id)
      OR (NOT p_personal_only AND (
        (p_created_by IS NULL AND p_organization_id IS NULL)
        OR (p_created_by IS NOT NULL AND p_organization_id IS NOT NULL AND f.created_by = p_created_by AND f.organization_id = p_organization_id)
        OR (p_created_by IS NULL AND p_organization_id IS NOT NULL AND f.organization_id = p_organization_id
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
            ))
        OR (p_created_by IS NOT NULL AND p_organization_id IS NULL AND f.created_by = p_created_by)
      ))
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.suspended_decks sd
      WHERE sd.deck_id = f.deck_id AND sd.user_id = p_user_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.suspended_cards sc
      WHERE sc.flashcard_id = f.id AND sc.user_id = p_user_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.flashcard_review_state rs
      WHERE rs.flashcard_id = f.id AND rs.user_id = p_user_id
        AND rs.leech_rest_until IS NOT NULL AND rs.leech_rest_until > NOW()
    );

  SELECT MIN(rs.next_review_at) INTO next_review_at
  FROM _accessible a
  JOIN public.flashcard_review_state rs ON rs.flashcard_id = a.id AND rs.user_id = p_user_id
  WHERE rs.next_review_at > NOW();

  SELECT COALESCE(json_agg(json_build_object('topic_id', t.topic_id, 'count', t.cnt)), '[]'::json)
  INTO by_topic
  FROM (
    SELECT fta.topic_id, COUNT(*)::int as cnt
    FROM public.flashcard_topic_assignments fta
    JOIN _filtered d ON d.id = fta.flashcard_id
    GROUP BY fta.topic_id
  ) t;

  SELECT COALESCE(json_agg(json_build_object('deck_id', d.deck_id, 'count', d.cnt)), '[]'::json)
  INTO by_deck
  FROM (
    SELECT f.deck_id, COUNT(*)::int as cnt
    FROM public.flashcards f
    JOIN _filtered d ON d.id = f.id
    WHERE f.deck_id IS NOT NULL
    GROUP BY f.deck_id
  ) d;

  RETURN json_build_object(
    'total', total,
    'nextReviewAt', next_review_at,
    'byTopic', by_topic,
    'byDeck', by_deck
  );
END;
$$;

-- ── get_practice_state_breakdown ───────────────────────────────────────────

DROP FUNCTION IF EXISTS public.get_practice_state_breakdown(uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION public.get_practice_state_breakdown(
  p_user_id uuid,
  p_created_by uuid DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL,
  p_personal_only boolean DEFAULT false
)
RETURNS json
LANGUAGE sql
STABLE
AS $$
  WITH scoped AS (
    SELECT f.id
    FROM public.flashcards f
    WHERE (
        (p_personal_only AND f.organization_id IS NULL AND f.created_by = p_user_id)
        OR (NOT p_personal_only AND (
          (p_created_by IS NULL OR f.created_by = p_created_by)
          AND (p_organization_id IS NULL OR f.organization_id = p_organization_id)
          AND (
            p_organization_id IS NULL           -- created_by-only scope: no org restriction
            OR p_created_by IS NOT NULL         -- own cards inside the org
            OR f.created_by = p_user_id         -- group scope: own
            OR EXISTS (                          -- group scope: deck shared with one of my groups
              SELECT 1
              FROM public.deck_groups dg
              JOIN public.group_members gm ON gm.group_id = dg.group_id
              WHERE dg.deck_id = f.deck_id AND gm.user_id = p_user_id
            )
          )
        ))
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.suspended_decks sd
        WHERE sd.deck_id = f.deck_id AND sd.user_id = p_user_id
      )
  ),
  card_state AS (
    SELECT s.id, rs.flashcard_id, rs.learning_state, rs.is_leech, rs.easiness_factor,
           EXISTS (
             SELECT 1 FROM public.suspended_cards sc
             WHERE sc.flashcard_id = s.id AND sc.user_id = p_user_id
           ) AS is_suspended
    FROM scoped s
    LEFT JOIN public.flashcard_review_state rs
      ON rs.flashcard_id = s.id AND rs.user_id = p_user_id
  ),
  card_practice AS (
    SELECT p.flashcard_id,
           COUNT(*) AS attempts,
           COUNT(*) FILTER (WHERE p.was_correct) AS correct
    FROM public.flashcard_practice p
    JOIN scoped s ON s.id = p.flashcard_id
    WHERE p.user_id = p_user_id
    GROUP BY p.flashcard_id
  )
  SELECT json_build_object(
    'totalCards', (SELECT COUNT(*) FROM scoped)::int,
    'neverPracticed', COUNT(*) FILTER (WHERE cs.flashcard_id IS NULL AND NOT cs.is_suspended)::int,
    'learning', COUNT(*) FILTER (WHERE cs.learning_state = 'learning' AND NOT cs.is_leech AND NOT cs.is_suspended)::int,
    'review', COUNT(*) FILTER (WHERE cs.learning_state = 'review' AND NOT cs.is_leech AND NOT cs.is_suspended)::int,
    'relearning', COUNT(*) FILTER (WHERE cs.learning_state = 'relearning' AND NOT cs.is_leech AND NOT cs.is_suspended)::int,
    'leeched', COUNT(*) FILTER (WHERE cs.is_leech AND NOT cs.is_suspended)::int,
    'suspended', COUNT(*) FILTER (WHERE cs.is_suspended)::int,
    'practicedCards', COUNT(*) FILTER (WHERE cp.attempts > 0)::int,
    'averageAccuracy', COALESCE(
      ROUND(AVG(CASE WHEN cp.attempts > 0
        THEN ROUND(cp.correct * 100.0 / cp.attempts)   -- per-card %, matches the UI's correctRate
      END)), 0
    )::int,
    'averageEasinessFactor', COALESCE(ROUND(AVG(cs.easiness_factor)::numeric, 2), 0)
  )
  FROM scoped s
  LEFT JOIN card_state cs ON cs.id = s.id
  LEFT JOIN card_practice cp ON cp.flashcard_id = s.id;
$$;

-- ── count_new_cards ────────────────────────────────────────────────────────

DROP FUNCTION IF EXISTS public.count_new_cards(uuid, text, uuid);

CREATE OR REPLACE FUNCTION public.count_new_cards(
  p_user_id UUID,
  p_filter_type TEXT DEFAULT 'own',
  p_organization_id UUID DEFAULT NULL,
  p_personal_only BOOLEAN DEFAULT false
)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_count
  FROM flashcards f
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
              SELECT 1 FROM deck_groups dg
              JOIN group_members gm ON gm.group_id = dg.group_id
              WHERE dg.deck_id = f.deck_id AND gm.user_id = p_user_id
            )
          )
        )
      ELSE FALSE
    END
    AND NOT EXISTS (
      SELECT 1 FROM flashcard_review_state rs
      WHERE rs.flashcard_id = f.id AND rs.user_id = p_user_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM suspended_decks sd
      WHERE sd.deck_id = f.deck_id AND sd.user_id = p_user_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM suspended_cards sc
      WHERE sc.flashcard_id = f.id AND sc.user_id = p_user_id
    );

  RETURN v_count;
END;
$$;

-- Every signature above is new to the catalogue: revoke the platform's default
-- EXECUTE grant to PUBLIC and anon, then grant the backend and the user session.
REVOKE ALL ON FUNCTION public.get_due_flashcards(
  uuid, text, uuid, integer, uuid[], uuid[], integer, boolean, boolean
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_due_flashcards(
  uuid, text, uuid, integer, uuid[], uuid[], integer, boolean, boolean
) TO service_role, authenticated;

REVOKE ALL ON FUNCTION public.get_due_breakdown(uuid, uuid, uuid, uuid[], uuid[], boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_due_breakdown(uuid, uuid, uuid, uuid[], uuid[], boolean)
  TO service_role, authenticated;

REVOKE ALL ON FUNCTION public.get_practice_state_breakdown(uuid, uuid, uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_practice_state_breakdown(uuid, uuid, uuid, boolean)
  TO service_role, authenticated;

REVOKE ALL ON FUNCTION public.count_new_cards(uuid, text, uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.count_new_cards(uuid, text, uuid, boolean)
  TO service_role, authenticated;
