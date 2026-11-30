-- ==========================================================
-- #1629: the flashcard write RPCs trust their arguments.
--
-- `import_flashcards` and `bulk_create_flashcards` are executable by
-- `authenticated`, so a client can call them through PostgREST and skip the
-- service's `check(ctx, Permission.DECK_UPDATE, deck)`:
--
--   * `p_deck_id` / `p_deck_ids[1]` could name another user's deck, so a caller
--     wrote cards into a deck they cannot read.
--   * `p_organization_id` could name any organization. RLS on `flashcards` and
--     `flashcard_decks` passes on `created_by = auth.uid()` alone (it is an OR),
--     so new rows were tagged with a foreign organization.
--   * `bulk_create_flashcards` also inserted `created_by = p_user_id`, so a
--     same-organization caller could write rows owned by another user.
--
-- Both functions now validate before the first write, for every caller except
-- `service_role` (the backend, the admin app and the tests):
--   1. A supplied deck must satisfy the mirror of `can()` / `DECK_UPDATE`, not
--      the broader RLS read floor: the creator holds `deck.update` at `own` or
--      wider while an organization is given, an org editor needs
--      `organization` scope and the deck in that organization, and a group
--      editor needs `group` scope, a `deck_groups` link and
--      `visibility = 'group'`. RLS visibility alone would let a same-org member
--      without org-wide `deck.update` write into another member's deck.
--   2. A supplied organization must be one of the caller's organizations
--      (`rls_caller_org_ids()`).
--   3. A supplied topic must be readable to the caller (`topic.read` floor:
--      own, same organization, or shared through `topic_groups`).
--   4. Ownership comes from `auth.uid()`. `p_user_id` is only a service-role
--      fallback, and a mismatch fails closed.
--
-- The bodies are otherwise unchanged, so behaviour on a legitimate call does
-- not change.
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

CREATE OR REPLACE FUNCTION public.bulk_create_flashcards(
  p_cards jsonb,
  p_user_id uuid,
  p_organization_id uuid DEFAULT NULL,
  p_visibility text DEFAULT 'personal',
  p_deck_ids uuid[] DEFAULT '{}',
  p_topic_ids uuid[] DEFAULT '{}'
)
RETURNS SETOF public.flashcards
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ids uuid[];
  v_deck_id uuid;
  v_user_id uuid;
  v_org uuid;
BEGIN
  -- A card belongs to one deck: only the first id is ever written.
  IF array_length(p_deck_ids, 1) > 0 THEN
    v_deck_id := p_deck_ids[1];
  END IF;

  IF auth.role() = 'service_role' THEN
    v_user_id := COALESCE(p_user_id, auth.uid());
  ELSE
    v_user_id := auth.uid();
    IF p_user_id IS NOT NULL AND p_user_id IS DISTINCT FROM v_user_id THEN
      RAISE EXCEPTION 'bulk_create_flashcards cannot write as another user'
        USING ERRCODE = '42501';
    END IF;

    v_org := p_organization_id;

    -- The deck check mirrors can() for DECK_UPDATE: own at a covering scope,
    -- organization scope with a matching organization, or group scope over a
    -- linked group-visible deck. RLS visibility alone is broader (see the
    -- header), so a same-org member without org-wide deck.update is refused.
    IF v_deck_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM public.flashcard_decks d
      WHERE d.id = v_deck_id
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
      RAISE EXCEPTION 'bulk_create_flashcards cannot write into deck %', v_deck_id
        USING ERRCODE = '42501';
    END IF;

    IF p_organization_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM public.rls_caller_org_ids() c
      WHERE c.organization_id = p_organization_id
    ) THEN
      RAISE EXCEPTION 'bulk_create_flashcards cannot write into organization %', p_organization_id
        USING ERRCODE = '42501';
    END IF;

    -- The topic guard mirrors the RLS read floor, not the caller's topic.read
    -- scope: the link tables do not enforce readability (#1515, #1541), so a
    -- cross-org topic id would link here.
    IF EXISTS (
      SELECT 1
      FROM unnest(p_topic_ids) AS requested(topic_id)
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.topics t
        WHERE t.id = requested.topic_id
          AND (
            t.created_by = v_user_id
            OR t.organization_id IN (SELECT c.organization_id FROM public.rls_caller_org_ids() c)
            OR EXISTS (
              SELECT 1
              FROM public.topic_groups tg
              JOIN public.group_members gm ON gm.group_id = tg.group_id
              WHERE tg.topic_id = t.id
                AND gm.user_id = v_user_id
            )
          )
      )
    ) THEN
      RAISE EXCEPTION 'bulk_create_flashcards cannot link an unreadable topic'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'bulk_create_flashcards requires an authenticated user'
      USING ERRCODE = '42501';
  END IF;

  WITH ins AS (
    INSERT INTO public.flashcards (front, back, created_by, organization_id, visibility, deck_id)
    SELECT
      c->>'front',
      c->>'back',
      v_user_id,
      p_organization_id,
      p_visibility::public.visibility_type,
      v_deck_id
    FROM jsonb_array_elements(p_cards) AS c
    RETURNING id
  )
  SELECT array_agg(id) INTO v_ids FROM ins;

  IF array_length(p_topic_ids, 1) > 0 THEN
    INSERT INTO public.flashcard_topic_assignments (flashcard_id, topic_id)
    SELECT id, unnest(p_topic_ids) FROM unnest(v_ids) AS id;
  END IF;

  RETURN QUERY SELECT * FROM public.flashcards WHERE id = ANY(v_ids);
END;
$$;

REVOKE ALL ON FUNCTION public.import_flashcards(jsonb, uuid, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_flashcards(jsonb, uuid, text, uuid, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.bulk_create_flashcards(jsonb, uuid, uuid, text, uuid[], uuid[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_create_flashcards(jsonb, uuid, uuid, text, uuid[], uuid[])
  TO authenticated, service_role;
