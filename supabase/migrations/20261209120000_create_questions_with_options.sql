-- ==========================================================
-- #1333: copy several questions in one transaction.
--
-- A bulk copy to another bank writes many questions, each with its options and topic
-- links. One call of `create_question_with_options` per item leaves the first items
-- behind when a later one fails. This function runs the same function for every item
-- of the payload, so the whole batch is one transaction.
--
-- SECURITY INVOKER: RLS and the column grants of the caller apply, as for the single
-- function. The author of every copy is `auth.uid()`. The service has already decided
-- which items may be copied and which topics a copy may carry.
--
-- Each element: { "question": {...}, "options": [...], "topic_ids": [uuid, ...] }.
-- It answers the ids of the new questions, in the order of the payload.
-- ==========================================================

CREATE FUNCTION public.create_questions_with_options(p_items jsonb)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be an array' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_ids := v_ids || public.create_question_with_options(
      v_item->'question',
      v_item->'options',
      COALESCE(
        ARRAY(SELECT jsonb_array_elements_text(v_item->'topic_ids')::uuid),
        ARRAY[]::uuid[]
      )
    );
  END LOOP;

  RETURN v_ids;
END;
$$;

REVOKE ALL ON FUNCTION public.create_questions_with_options(jsonb)
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_questions_with_options(jsonb) TO authenticated;
