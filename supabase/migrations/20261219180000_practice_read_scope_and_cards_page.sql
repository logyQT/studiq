-- ==========================================================
-- #1865 slice 1: bounded practice card reads.
--
-- Practice reads of the app previously ran through PostgREST with unbounded id
-- lists: the topic filter loaded `flashcard_topic_assignments` in one capped
-- read and sent the card ids through `.in`, `getCardsForPractice` loaded every
-- matching card in parallel id chunks, and `getMatchingFlashcardIds` paged with
-- `.range()` offsets, so a concurrent insert or delete skipped or repeated rows.
--
-- The helper in the non-exposed `private` schema reproduces the row predicate of
-- `accessibleFilter` for `buildQueryFilter` (impossible, own, own-personal,
-- organization, group) and the legacy unscoped `any` branch. Every public RPC is
-- SECURITY INVOKER with `auth.uid()` as the actor and an empty `search_path`.
-- RLS remains the tenant boundary; the explicit predicate applies the scope.
-- ==========================================================

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

-- Scope parity with `accessibleFilter` in packages/server/src/lib/authz.ts.
CREATE OR REPLACE FUNCTION private.practice_card_in_scope(
  p_card public.flashcards,
  p_filter_type text,
  p_organization_id uuid,
  p_personal_only boolean
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_filter_type = 'impossible' THEN FALSE
    WHEN p_filter_type = 'own' AND p_personal_only THEN
      p_card.organization_id IS NULL AND p_card.created_by = auth.uid()
    WHEN p_filter_type = 'own' THEN
      p_card.created_by = auth.uid()
      AND p_card.organization_id IS NOT DISTINCT FROM p_organization_id
    WHEN p_filter_type = 'organization' THEN
      p_card.organization_id = p_organization_id
    WHEN p_filter_type = 'group' THEN
      p_card.organization_id = p_organization_id
      AND (
        p_card.created_by = auth.uid()
        OR EXISTS (
          SELECT 1
          FROM public.deck_groups dg
          JOIN public.flashcard_decks d ON d.id = dg.deck_id
          JOIN public.groups g
            ON g.id = dg.group_id
           AND g.organization_id = p_organization_id
          JOIN public.group_members gm ON gm.group_id = dg.group_id
          WHERE dg.deck_id = p_card.deck_id
            AND d.visibility = 'group'
            AND gm.user_id = auth.uid()
        )
      )
    WHEN p_filter_type = 'any' THEN TRUE
    ELSE FALSE
  END
$$;

REVOKE ALL ON FUNCTION private.practice_card_in_scope(public.flashcards, text, uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.practice_card_in_scope(public.flashcards, text, uuid, boolean)
  TO authenticated, service_role;

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.get_practice_cards_page(
  p_filter_type text DEFAULT 'own',
  p_organization_id uuid DEFAULT NULL,
  p_personal_only boolean DEFAULT false,
  p_deck_ids uuid[] DEFAULT NULL,
  p_topic_ids uuid[] DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
  v_count integer;
  v_last_id text;
  v_items jsonb;
  v_has_more boolean;
  v_next_cursor text;
BEGIN
  WITH page AS (
    SELECT f.id, f.front, f.back, f.created_at
    FROM public.flashcards f
    WHERE private.practice_card_in_scope(
        f, p_filter_type, p_organization_id, p_personal_only
      )
      AND (p_deck_ids IS NULL OR f.deck_id = ANY(p_deck_ids))
      AND (
        p_topic_ids IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.flashcard_topic_assignments a
          WHERE a.flashcard_id = f.id
            AND a.topic_id = ANY(p_topic_ids)
        )
      )
      AND (p_after_id IS NULL OR f.id > p_after_id)
    ORDER BY f.id
    LIMIT v_limit + 1
  ),
  limited AS (
    SELECT * FROM page ORDER BY id LIMIT v_limit
  )
  SELECT
    (SELECT COUNT(*)::int FROM page),
    (SELECT l.id::text FROM limited l ORDER BY l.id DESC LIMIT 1),
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', l.id,
            'front', l.front,
            'back', l.back,
            'createdAt', l.created_at,
            'deckName', NULL,
            'topicNames', COALESCE(
              (
                SELECT jsonb_agg(t.name ORDER BY t.name)
                FROM public.flashcard_topic_assignments a
                JOIN public.topics t ON t.id = a.topic_id
                WHERE a.flashcard_id = l.id
              ),
              '[]'::jsonb
            ),
            'reviewState', CASE
              WHEN rs.flashcard_id IS NULL THEN NULL
              ELSE jsonb_build_object(
                'easinessFactor', rs.easiness_factor,
                'intervalValue', rs.interval_days,
                'intervalUnit', CASE
                  WHEN rs.interval_unit IN ('minutes', 'days') THEN rs.interval_unit
                  ELSE NULL
                END,
                'repetitions', rs.repetitions,
                'nextReviewAt', rs.next_review_at,
                'lastReviewedAt', rs.last_reviewed_at,
                'lastQuality', rs.last_quality,
                'learningState', rs.learning_state,
                'learningStep', rs.learning_step,
                'sm2LapseCount', rs.sm2_lapse_count,
                'isLeech', rs.is_leech,
                'leechStage', rs.leech_stage,
                'leechRestUntil', rs.leech_rest_until
              )
            END
          )
          ORDER BY l.id
        )
        FROM limited l
        LEFT JOIN public.flashcard_review_state rs
          ON rs.flashcard_id = l.id AND rs.user_id = auth.uid()
      ),
      '[]'::jsonb
    )
  INTO v_count, v_last_id, v_items;

  v_has_more := v_count > v_limit;
  v_next_cursor := CASE WHEN v_has_more THEN v_last_id ELSE NULL END;

  RETURN jsonb_build_object(
    'items', v_items,
    'nextCursor', v_next_cursor,
    'hasMore', v_has_more
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_practice_cards_page(text, uuid, boolean, uuid[], uuid[], uuid, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_practice_cards_page(text, uuid, boolean, uuid[], uuid[], uuid, integer)
  TO authenticated, service_role;

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.get_practice_matching_flashcard_ids(
  p_filter_type text DEFAULT 'own',
  p_organization_id uuid DEFAULT NULL,
  p_personal_only boolean DEFAULT false,
  p_deck_ids uuid[] DEFAULT NULL,
  p_topic_ids uuid[] DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 1000
)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(f.id ORDER BY f.id), '{}'::uuid[])
  FROM (
    SELECT c.id
    FROM public.flashcards c
    WHERE private.practice_card_in_scope(
        c, p_filter_type, p_organization_id, p_personal_only
      )
      AND (p_deck_ids IS NULL OR c.deck_id = ANY(p_deck_ids))
      AND (
        p_topic_ids IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.flashcard_topic_assignments a
          WHERE a.flashcard_id = c.id
            AND a.topic_id = ANY(p_topic_ids)
        )
      )
      AND (p_after_id IS NULL OR c.id > p_after_id)
    ORDER BY c.id
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 1000)
  ) f
$$;

REVOKE ALL ON FUNCTION public.get_practice_matching_flashcard_ids(
  text, uuid, boolean, uuid[], uuid[], uuid, integer
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_practice_matching_flashcard_ids(
  text, uuid, boolean, uuid[], uuid[], uuid, integer
) TO authenticated, service_role;
