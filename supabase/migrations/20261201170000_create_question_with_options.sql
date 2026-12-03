-- ==========================================================
-- #1357: create a question with its options and topic links in one transaction.
--
-- A copy of a question needs three writes: the question, its options and its topic
-- links. Separate requests can leave a question without options when one fails.
-- One function call is one transaction, so a failure leaves nothing behind.
--
-- SECURITY INVOKER: RLS and the column grants of the caller apply, exactly as for
-- an insert from the application. The function trusts nothing in the payload that
-- names the author: `created_by` is `auth.uid()`. The caller (the service) has
-- already decided who may copy which item, and which topics the copy may carry.
--
-- Deploy: this migration first, the app in the same release.
-- ==========================================================

CREATE FUNCTION public.create_question_with_options(
  p_question jsonb,
  p_options jsonb,
  p_topic_ids uuid[]
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_question IS NULL OR jsonb_typeof(p_question) <> 'object' THEN
    RAISE EXCEPTION 'p_question must be an object' USING ERRCODE = '22023';
  END IF;
  IF p_options IS NULL OR jsonb_typeof(p_options) <> 'array' THEN
    RAISE EXCEPTION 'p_options must be an array' USING ERRCODE = '22023';
  END IF;
  IF p_topic_ids IS NULL THEN
    RAISE EXCEPTION 'p_topic_ids must not be null' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.questions (
    type, content, explanation, model_answer,
    created_by, organization_id, visibility, bank_id
  )
  VALUES (
    (p_question->>'type')::public.question_type,
    p_question->>'content',
    p_question->>'explanation',
    p_question->>'model_answer',
    auth.uid(),
    (p_question->>'organization_id')::uuid,
    (p_question->>'visibility')::public.visibility_type,
    (p_question->>'bank_id')::uuid
  )
  RETURNING id INTO v_id;

  INSERT INTO public.question_options (
    question_id, content, is_correct, order_index, match_group, match_side
  )
  SELECT v_id, o.content, o.is_correct, o.order_index, o.match_group, o.match_side
  FROM jsonb_to_recordset(p_options)
    AS o(content text, is_correct boolean, order_index integer, match_group uuid, match_side text);

  INSERT INTO public.question_topic_assignments (question_id, topic_id)
  SELECT DISTINCT v_id, t.topic_id
  FROM unnest(p_topic_ids) AS t(topic_id);

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_question_with_options(jsonb, jsonb, uuid[])
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_question_with_options(jsonb, jsonb, uuid[])
  TO authenticated;
