-- ==========================================================
-- #1865 slice 3: bounded, atomic batch practice writes.
--
-- `batch()` previously looped per item: one card read, one practice insert,
-- one review-state read/upsert, an optional suspension insert and a settings
-- update. The query count grew with the item count, and a mid-batch failure left
-- partial rows that the session client then retried as duplicates.
--
-- `get_review_load_counts` aggregates the load-balance window counts in SQL for
-- every base date in one call, using the same `Math.round` offset
-- (`floor(epoch offset / day + 0.5)`) as the client previously computed.
-- `save_practice_batch` writes the practice rows, deduplicated review states,
-- stage-3 leech suspensions and the new-card counter in one transaction, so any
-- error rolls the whole batch back.
--
-- Every public RPC is SECURITY INVOKER with `auth.uid()` as the actor and an
-- empty `search_path`. RLS remains the tenant boundary; the explicit scope
-- predicate applies `accessibleFilter`.
-- ==========================================================

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.get_review_load_counts(
  p_bases timestamptz[] DEFAULT '{}',
  p_fuzz integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH params AS (
    SELECT LEAST(GREATEST(COALESCE(p_fuzz, 0), 0), 3) AS fuzz
  ),
  bases AS (
    SELECT DISTINCT b.base, params.fuzz
    FROM unnest(COALESCE(p_bases, '{}'::timestamptz[])) AS b(base)
    CROSS JOIN params
  ),
  grid AS (
    SELECT b.base, gs.day_offset
    FROM bases b
    CROSS JOIN LATERAL generate_series(-b.fuzz, b.fuzz) AS gs(day_offset)
  ),
  row_offsets AS (
    SELECT
      b.base,
      floor(extract(epoch FROM (rs.next_review_at - b.base)) / 86400.0 + 0.5)::int AS day_offset
    FROM bases b
    JOIN public.flashcard_review_state rs
      ON rs.user_id = auth.uid()
     AND rs.next_review_at >= b.base - make_interval(days => b.fuzz)
     AND rs.next_review_at < b.base + make_interval(days => b.fuzz + 1)
  ),
  counted AS (
    SELECT base, day_offset, COUNT(*)::int AS count
    FROM row_offsets
    GROUP BY base, day_offset
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'base', g.base,
        'offset', g.day_offset,
        'count', COALESCE(c.count, 0)
      )
      ORDER BY g.base, g.day_offset
    ),
    '[]'::jsonb
  )
  FROM grid g
  LEFT JOIN counted c ON c.base = g.base AND c.day_offset = g.day_offset
$$;

REVOKE ALL ON FUNCTION public.get_review_load_counts(timestamptz[], integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_review_load_counts(timestamptz[], integer)
  TO authenticated, service_role;

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.save_practice_batch(
  p_practice jsonb,
  p_states jsonb,
  p_filter_type text DEFAULT 'own',
  p_organization_id uuid DEFAULT NULL,
  p_personal_only boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_personal_only boolean := COALESCE(p_personal_only, false);
  v_new_count integer;
  v_results jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'practice batch requires an authenticated caller'
      USING ERRCODE = '42501';
  END IF;

  IF p_practice IS NULL OR jsonb_typeof(p_practice) <> 'array'
     OR p_states IS NULL OR jsonb_typeof(p_states) <> 'array' THEN
    RAISE EXCEPTION 'practice batch payloads must be arrays'
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_practice) > 100 OR jsonb_array_length(p_states) > 100 THEN
    RAISE EXCEPTION 'practice batch exceeds 100 items'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.flashcard_practice (
    user_id,
    flashcard_id,
    was_correct,
    confidence_level,
    session_id
  )
  SELECT
    v_user,
    p.flashcard_id,
    p.was_correct,
    p.confidence_level,
    p.session_id
  FROM jsonb_to_recordset(p_practice) AS p(
    flashcard_id uuid,
    was_correct boolean,
    confidence_level integer,
    session_id uuid
  )
  JOIN public.flashcards f ON f.id = p.flashcard_id
  WHERE private.practice_card_in_scope(
    f, p_filter_type, p_organization_id, v_personal_only
  );

  INSERT INTO public.flashcard_review_state (
    user_id,
    flashcard_id,
    easiness_factor,
    interval_days,
    interval_unit,
    repetitions,
    next_review_at,
    last_reviewed_at,
    last_quality,
    learning_state,
    learning_step,
    sm2_lapse_count,
    is_leech,
    leech_stage,
    leech_rest_until
  )
  SELECT
    v_user,
    s.flashcard_id,
    s.easiness_factor,
    s.interval_days,
    s.interval_unit,
    s.repetitions,
    s.next_review_at,
    s.last_reviewed_at,
    s.last_quality,
    s.learning_state,
    s.learning_step,
    s.sm2_lapse_count,
    s.is_leech,
    s.leech_stage,
    s.leech_rest_until
  FROM jsonb_to_recordset(p_states) AS s(
    flashcard_id uuid,
    easiness_factor real,
    interval_days integer,
    interval_unit text,
    repetitions integer,
    next_review_at timestamptz,
    last_reviewed_at timestamptz,
    last_quality smallint,
    learning_state text,
    learning_step integer,
    sm2_lapse_count integer,
    is_leech boolean,
    leech_stage smallint,
    leech_rest_until timestamptz
  )
  JOIN public.flashcards f ON f.id = s.flashcard_id
  WHERE private.practice_card_in_scope(
    f, p_filter_type, p_organization_id, v_personal_only
  )
  ON CONFLICT (user_id, flashcard_id) DO UPDATE
  SET
    easiness_factor = EXCLUDED.easiness_factor,
    interval_days = EXCLUDED.interval_days,
    interval_unit = EXCLUDED.interval_unit,
    repetitions = EXCLUDED.repetitions,
    next_review_at = EXCLUDED.next_review_at,
    last_reviewed_at = EXCLUDED.last_reviewed_at,
    last_quality = EXCLUDED.last_quality,
    learning_state = EXCLUDED.learning_state,
    learning_step = EXCLUDED.learning_step,
    sm2_lapse_count = EXCLUDED.sm2_lapse_count,
    is_leech = EXCLUDED.is_leech,
    leech_stage = EXCLUDED.leech_stage,
    leech_rest_until = EXCLUDED.leech_rest_until;

  INSERT INTO public.suspended_cards (user_id, flashcard_id, reason)
  SELECT v_user, s.flashcard_id, 'leech'
  FROM jsonb_to_recordset(p_states) AS s(
    flashcard_id uuid,
    suspend boolean
  )
  JOIN public.flashcards f ON f.id = s.flashcard_id
  WHERE COALESCE(s.suspend, false)
    AND private.practice_card_in_scope(
      f, p_filter_type, p_organization_id, v_personal_only
    )
  ON CONFLICT (user_id, flashcard_id) DO NOTHING;

  SELECT COUNT(*)::int
  INTO v_new_count
  FROM jsonb_to_recordset(p_states) AS s(
    flashcard_id uuid,
    is_new boolean
  )
  JOIN public.flashcards f ON f.id = s.flashcard_id
  WHERE COALESCE(s.is_new, false)
    AND private.practice_card_in_scope(
      f, p_filter_type, p_organization_id, v_personal_only
    );

  IF v_new_count > 0 THEN
    UPDATE public.user_study_settings
    SET new_cards_introduced = new_cards_introduced + v_new_count
    WHERE user_id = v_user;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'flashcardId', p.item->>'flashcard_id',
        'isLeech', COALESCE(s.is_leech, false),
        'leechStage', COALESCE(s.leech_stage, 0),
        'leechRestUntil', s.leech_rest_until,
        'suspended', COALESCE(s.leech_stage, 0) = 3
      )
      ORDER BY p.ord
    ),
    '[]'::jsonb
  )
  INTO v_results
  FROM jsonb_array_elements(p_practice) WITH ORDINALITY AS p(item, ord)
  JOIN public.flashcards f ON f.id = (p.item->>'flashcard_id')::uuid
  JOIN jsonb_to_recordset(p_states) AS s(
    flashcard_id uuid,
    is_leech boolean,
    leech_stage smallint,
    leech_rest_until timestamptz
  ) ON s.flashcard_id = f.id
  WHERE private.practice_card_in_scope(
    f, p_filter_type, p_organization_id, v_personal_only
  );

  RETURN jsonb_build_object('results', v_results);
END;
$$;

REVOKE ALL ON FUNCTION public.save_practice_batch(jsonb, jsonb, text, uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_practice_batch(jsonb, jsonb, text, uuid, boolean)
  TO authenticated, service_role;
