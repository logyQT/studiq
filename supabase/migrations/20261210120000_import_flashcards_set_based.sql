-- ==========================================================
-- #1790: the CSV import wrote one row per statement, so every row paid for the
-- policy of its table again.
--
-- A 100-row import sent about 210 statements (one INSERT per card, one SELECT and
-- one INSERT per topic link, one INSERT per topic). Each statement re-ran the RLS
-- policy of the target table, and the `flashcard_topic_assignments` policy scans
-- the caller's visible flashcards. The cost was therefore rows × visible cards:
-- 100 cards against 20,000 visible cards took about 4 s locally, and production
-- reached the 8 s statement timeout (`57014`) and returned a 500.
--
-- The writes are now four statements: the topics, the decks, the cards and the
-- links. Each policy runs once per statement, so the cost no longer multiplies
-- by the number of rows.
--
-- Behaviour is unchanged: case-insensitive matching scoped to the owner, the
-- first resolved deck for every card, the same columns on every insert, and the
-- same failure when a row cannot reach a text column.
--
-- The card insert generates its ids from one per-call salt, so the link insert
-- in the next statement can name the rows it just wrote without a temporary
-- table. The two writes stay separate statements on purpose: a data-modifying
-- CTE shares its snapshot with the link policy, which would not see the cards it
-- had just inserted.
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
    md5(v_salt::text || ':' || t.ord)::uuid,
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
      md5(v_salt::text || ':' || t.ord)::uuid AS card_id,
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

REVOKE ALL ON FUNCTION public.import_flashcards(jsonb, uuid, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_flashcards(jsonb, uuid, text, uuid, uuid)
  TO authenticated, service_role;
