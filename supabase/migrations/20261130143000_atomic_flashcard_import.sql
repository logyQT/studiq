-- ==========================================================
-- #1516: one CSV import is one transaction.
--
-- The service used five separate PostgREST requests (default deck, topics,
-- decks from the per-card column, cards, topic links). A late failure left the
-- earlier rows behind: a failed card insert kept the decks and topics, a failed
-- topic-link insert kept the cards.
--
-- The writes now happen inside one function, so the database commits all rows
-- or none. `SECURITY INVOKER` keeps RLS as the floor and `auth.uid()` is the
-- owner of every row. The service-role fallback exists for the backend/tests
-- (`get_student_insights`, `get_teacher_stats` use the same shape): an
-- authenticated caller's `p_user_id` is ignored, so a client can never write as
-- another user.
--
-- Behaviour is the import's, unchanged: case-insensitive topic/deck matching
-- scoped to the owner, the first resolved deck for every card, and the same
-- columns on every insert.
-- ==========================================================

CREATE OR REPLACE FUNCTION public.import_flashcards(
  p_cards jsonb,
  p_deck_id uuid DEFAULT NULL,
  p_default_deck_name text DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL,
  p_user_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_card record;
  v_card_id uuid;
  v_imported integer := 0;
  v_topic_names text[];
  v_deck_names text[];
  v_topic_name text;
  v_topic_id uuid;
  v_deck_name text;
  v_default_deck_id uuid;
  v_first_deck_id uuid;
  v_has_deck boolean;
BEGIN
  IF auth.role() = 'service_role' THEN
    v_user_id := COALESCE(p_user_id, auth.uid());
  ELSE
    v_user_id := auth.uid();
  END IF;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'import_flashcards requires an authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF p_cards IS NULL OR jsonb_array_length(p_cards) = 0 THEN
    RETURN 0;
  END IF;

  -- First appearance order, one name per case-insensitive spelling.
  SELECT COALESCE(array_agg(name ORDER BY first_ord), '{}')
  INTO v_topic_names
  FROM (
    SELECT DISTINCT ON (lower(name)) name, first_ord
    FROM (
      SELECT nullif(trim(c->>'topic'), '') AS name, ord AS first_ord
      FROM jsonb_array_elements(p_cards) WITH ORDINALITY AS t(c, ord)
    ) names
    WHERE name IS NOT NULL
    ORDER BY lower(name), first_ord
  ) first_names;

  SELECT COALESCE(array_agg(name ORDER BY first_ord), '{}')
  INTO v_deck_names
  FROM (
    SELECT DISTINCT ON (lower(name)) name, first_ord
    FROM (
      SELECT nullif(trim(c->>'deck'), '') AS name, ord AS first_ord
      FROM jsonb_array_elements(p_cards) WITH ORDINALITY AS t(c, ord)
    ) names
    WHERE name IS NOT NULL
    ORDER BY lower(name), first_ord
  ) first_names;

  v_has_deck := COALESCE(array_length(v_deck_names, 1), 0) > 0;

  -- No destination column means the caller's default deck is the destination.
  IF p_deck_id IS NULL AND NOT v_has_deck THEN
    INSERT INTO public.flashcard_decks (name, created_by, organization_id)
    VALUES (
      COALESCE(p_default_deck_name, 'Imported Flashcards'),
      v_user_id,
      p_organization_id
    )
    RETURNING id INTO v_default_deck_id;
  END IF;

  FOREACH v_topic_name IN ARRAY v_topic_names LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM public.topics
      WHERE created_by = v_user_id AND lower(name) = lower(v_topic_name)
    ) THEN
      INSERT INTO public.topics (name, created_by, organization_id, visibility)
      VALUES (v_topic_name, v_user_id, p_organization_id, 'personal');
    END IF;
  END LOOP;

  FOREACH v_deck_name IN ARRAY v_deck_names LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM public.flashcard_decks
      WHERE created_by = v_user_id AND lower(name) = lower(v_deck_name)
    ) THEN
      INSERT INTO public.flashcard_decks (name, description, created_by, organization_id, visibility)
      VALUES (
        v_deck_name,
        'Auto-created from CSV import',
        v_user_id,
        p_organization_id,
        'personal'
      );
    END IF;
  END LOOP;

  -- Every card goes to the first resolved deck: the explicit destination, the
  -- default deck, or the first deck named in the file.
  v_first_deck_id := p_deck_id;

  IF v_first_deck_id IS NULL THEN
    IF NOT v_has_deck THEN
      v_first_deck_id := v_default_deck_id;
    ELSE
      SELECT id
      INTO v_first_deck_id
      FROM public.flashcard_decks
      WHERE created_by = v_user_id AND lower(name) = lower(v_deck_names[1])
      ORDER BY created_at, id
      LIMIT 1;
    END IF;
  END IF;

  IF v_first_deck_id IS NULL THEN
    RAISE EXCEPTION 'import_flashcards could not resolve a deck'
      USING ERRCODE = '23502';
  END IF;

  FOR v_card IN
    SELECT c
    FROM jsonb_array_elements(p_cards) WITH ORDINALITY AS t(c, ord)
    ORDER BY ord
  LOOP
    INSERT INTO public.flashcards (front, back, created_by, organization_id, visibility, deck_id)
    VALUES (
      v_card.c->>'front',
      v_card.c->>'back',
      v_user_id,
      p_organization_id,
      'personal',
      v_first_deck_id
    )
    RETURNING id INTO v_card_id;

    v_imported := v_imported + 1;

    v_topic_name := nullif(trim(v_card.c->>'topic'), '');

    IF v_topic_name IS NOT NULL THEN
      SELECT id
      INTO v_topic_id
      FROM public.topics
      WHERE created_by = v_user_id AND lower(name) = lower(v_topic_name)
      ORDER BY created_at, id
      LIMIT 1;

      IF v_topic_id IS NOT NULL THEN
        INSERT INTO public.flashcard_topic_assignments (flashcard_id, topic_id)
        VALUES (v_card_id, v_topic_id);
      END IF;
    END IF;
  END LOOP;

  RETURN v_imported;
END;
$$;

REVOKE ALL ON FUNCTION public.import_flashcards(jsonb, uuid, text, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_flashcards(jsonb, uuid, text, uuid, uuid)
  TO authenticated, service_role;
