-- Fix: the CSV import and the batch question copy generated ids with
-- `md5(...)::uuid`. An md5 digest puts random bits in the version nibble
-- (position 13) and the variant nibble (position 17), so most of those values
-- are not RFC 4122 UUIDs. PostgreSQL accepts them, but `z.uuid()` (Zod 4) does
-- not: every request that named an imported card failed with
-- `VALIDATION_UUID_INVALID`. A 100-card import made most of the deck
-- unpractisable, and the practice client only logged the 422.
--
-- The id stays deterministic (one salt per call, plus the row position), so the
-- child insert can still name the parent it just wrote. The version nibble is
-- now 4 and the variant nibble 'a', which is a valid v4 shape.
--
-- Rows written before this migration keep their md5 ids and still fail
-- `z.uuid()` until the repair migration (20261211093000) rewrites them.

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
  v_org uuid;
  v_salt uuid;
  v_imported integer := 0;
  v_topic_names text[];
  v_deck_names text[];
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

  -- Ownership guards: the caller cannot reach a deck, organization or topic
  -- that `can()` would refuse for the same write. Run before the first insert.
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    v_org := p_organization_id;

    -- The deck check mirrors can() for DECK_UPDATE. The creator needs the role
    -- to hold deck.update at own or wider while an organization is given; an
    -- org editor needs organization scope and the deck in that organization; a
    -- group editor needs group scope plus a group link and visibility = 'group'
    -- (inert while the catalogue refuses group for deck.update, #961). With no
    -- organization the personal fallback resolves deck.update at own.
    IF p_deck_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM public.flashcard_decks d
      WHERE d.id = p_deck_id
        AND (
          (
            d.created_by = v_user_id
            AND (
              v_org IS NULL
              OR public.rls_caller_covers_permission(v_org, 'deck.update', 'own')
            )
          )
          OR (
            v_org IS NOT NULL
            AND d.organization_id = v_org
            AND public.rls_caller_covers_permission(v_org, 'deck.update', 'organization')
          )
          OR (
            v_org IS NOT NULL
            AND d.organization_id = v_org
            AND d.visibility = 'group'
            AND public.rls_caller_covers_permission(v_org, 'deck.update', 'group')
            AND EXISTS (
              SELECT 1
              FROM public.deck_groups dg
              JOIN public.group_members gm ON gm.group_id = dg.group_id
              WHERE dg.deck_id = d.id
                AND gm.user_id = v_user_id
            )
          )
        )
    ) THEN
      RAISE EXCEPTION 'import_flashcards cannot write into deck %', p_deck_id
        USING ERRCODE = '42501';
    END IF;

    IF p_organization_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM public.rls_caller_org_ids() c
      WHERE c.organization_id = p_organization_id
    ) THEN
      RAISE EXCEPTION 'import_flashcards cannot write into organization %', p_organization_id
        USING ERRCODE = '42501';
    END IF;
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

  INSERT INTO public.topics (name, created_by, organization_id, visibility)
  SELECT wanted.name, v_user_id, p_organization_id, 'personal'
  FROM unnest(v_topic_names) AS wanted(name)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.topics t
    WHERE t.created_by = v_user_id AND lower(t.name) = lower(wanted.name)
  );

  INSERT INTO public.flashcard_decks (name, description, created_by, organization_id, visibility)
  SELECT wanted.name, 'Auto-created from CSV import', v_user_id, p_organization_id, 'personal'
  FROM unnest(v_deck_names) AS wanted(name)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.flashcard_decks d
    WHERE d.created_by = v_user_id AND lower(d.name) = lower(wanted.name)
  );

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

  -- One salt per call makes the id of each card a function of its position, so
  -- the link insert below can name the row without reading it back.
  v_salt := gen_random_uuid();

  INSERT INTO public.flashcards (id, front, back, created_by, organization_id, visibility, deck_id)
  SELECT
    (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid,
    t.c->>'front',
    t.c->>'back',
    v_user_id,
    p_organization_id,
    'personal',
    v_first_deck_id
  FROM jsonb_array_elements(p_cards) WITH ORDINALITY AS t(c, ord);

  GET DIAGNOSTICS v_imported = ROW_COUNT;

  INSERT INTO public.flashcard_topic_assignments (flashcard_id, topic_id)
  SELECT card.card_id, match.id
  FROM (
    SELECT
      (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid AS card_id,
      nullif(trim(t.c->>'topic'), '') AS topic_name
    FROM jsonb_array_elements(p_cards) WITH ORDINALITY AS t(c, ord)
  ) card
  JOIN LATERAL (
    SELECT t.id
    FROM public.topics t
    WHERE t.created_by = v_user_id AND lower(t.name) = lower(card.topic_name)
    ORDER BY t.created_at, t.id
    LIMIT 1
  ) match ON true
  WHERE card.topic_name IS NOT NULL;

  RETURN v_imported;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_questions_with_options(p_items jsonb)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_position integer := 0;
  v_salt uuid;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be an array' USING ERRCODE = '22023';
  END IF;

  -- Validation only; it writes nothing, so a pass per item costs nothing next
  -- to the statements it prevents.
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_position := v_position + 1;
    -- An absent key is SQL NULL, and `jsonb_array_elements_text(NULL)` yields no rows,
    -- so an unchecked `topic_ids` would silently copy the item without its topics.
    IF jsonb_typeof(v_item->'options') IS DISTINCT FROM 'array'
      OR jsonb_typeof(v_item->'topic_ids') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'item % needs an options array and a topic_ids array', v_position
        USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(v_item->'question') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'item % needs a question object', v_position
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF jsonb_array_length(p_items) = 0 THEN
    RETURN ARRAY[]::uuid[];
  END IF;

  v_salt := gen_random_uuid();

  INSERT INTO public.questions (
    id, type, content, explanation, model_answer,
    created_by, organization_id, visibility, bank_id
  )
  SELECT
    (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord::text) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid,
    (t.item->'question'->>'type')::public.question_type,
    t.item->'question'->>'content',
    t.item->'question'->>'explanation',
    t.item->'question'->>'model_answer',
    auth.uid(),
    (t.item->'question'->>'organization_id')::uuid,
    (t.item->'question'->>'visibility')::public.visibility_type,
    (t.item->'question'->>'bank_id')::uuid
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord);

  INSERT INTO public.question_options (
    question_id, content, is_correct, order_index, match_group, match_side
  )
  SELECT
    (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord::text) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid,
    o.content, o.is_correct, o.order_index, o.match_group, o.match_side
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
  CROSS JOIN LATERAL jsonb_to_recordset(t.item->'options')
    AS o(content text, is_correct boolean, order_index integer, match_group uuid, match_side text);

  INSERT INTO public.question_topic_assignments (question_id, topic_id)
  SELECT DISTINCT
    (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord::text) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid,
    wanted.topic_id
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
  CROSS JOIN LATERAL (
    SELECT value::uuid AS topic_id
    FROM jsonb_array_elements_text(t.item->'topic_ids')
  ) wanted;

  RETURN ARRAY(
    SELECT (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord::text) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
    ORDER BY t.ord
  );
END;
$$;

