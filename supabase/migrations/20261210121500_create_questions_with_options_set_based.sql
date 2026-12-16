-- ==========================================================
-- #1790: the batch question copy paid for every item separately.
--
-- `create_questions_with_options` called `create_question_with_options` once per
-- item, and that call writes three rows in three statements. A copy of 100
-- questions sent about 300 statements, and each statement re-ran the policy of
-- its table. That is the same shape as the CSV import (see
-- `20261210120000_import_flashcards_set_based.sql`), which reached the 8 s
-- statement timeout on staging.
--
-- The writes are now three statements for the whole payload: the questions, the
-- options and the topic links. Each policy runs once per statement.
--
-- Behaviour is unchanged: the caller is the author, an item needs its options
-- and topic_ids arrays and a question object, the same columns are written, a
-- topic link is written once, and the ids come back in payload order.
--
-- The id of each item is derived from one per-call salt and the item's position,
-- so the option and link inserts can name the question they belong to without a
-- temporary table. The three writes stay separate statements: a data-modifying
-- CTE shares its snapshot with the child policy, which would not see the rows it
-- had just inserted.
-- ==========================================================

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
    md5(v_salt::text || ':' || t.ord::text)::uuid,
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
    md5(v_salt::text || ':' || t.ord::text)::uuid,
    o.content, o.is_correct, o.order_index, o.match_group, o.match_side
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
  CROSS JOIN LATERAL jsonb_to_recordset(t.item->'options')
    AS o(content text, is_correct boolean, order_index integer, match_group uuid, match_side text);

  INSERT INTO public.question_topic_assignments (question_id, topic_id)
  SELECT DISTINCT
    md5(v_salt::text || ':' || t.ord::text)::uuid,
    wanted.topic_id
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
  CROSS JOIN LATERAL (
    SELECT value::uuid AS topic_id
    FROM jsonb_array_elements_text(t.item->'topic_ids')
  ) wanted;

  RETURN ARRAY(
    SELECT md5(v_salt::text || ':' || t.ord::text)::uuid
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
    ORDER BY t.ord
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_questions_with_options(jsonb)
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_questions_with_options(jsonb) TO authenticated;
