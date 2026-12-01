-- ==========================================================
-- #1647: replace the answer options of a question in one transaction.
--
-- The service sent a delete and then an insert and examined neither error. A
-- failed insert left the question with no options, and a failed delete left two
-- sets. One function call is one transaction, so a failure keeps the old set.
--
-- SECURITY INVOKER: RLS and the column grants of the caller apply. The author
-- check is explicit because an empty list inserts nothing, and RLS filters the
-- delete of another author without an error.
--
-- FOR NO KEY UPDATE makes two calls for one question run one after the other.
-- It does not block the foreign key checks of rows that point at the question.
-- `question_options_bump_version` updates the same row in this transaction.
--
-- Deploy: this migration first, the app in the same release.
-- ==========================================================

CREATE FUNCTION public.replace_question_options(p_question_id uuid, p_options jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_options IS NULL OR jsonb_typeof(p_options) <> 'array' THEN
    RAISE EXCEPTION 'p_options must be an array' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.questions q
  WHERE q.id = p_question_id
    AND q.created_by = auth.uid()
    AND q.status <> 'deleted'
  FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cannot replace the options of this question' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.question_options WHERE question_id = p_question_id;

  INSERT INTO public.question_options (question_id, content, is_correct, order_index)
  SELECT p_question_id, o.content, o.is_correct, o.order_index
  FROM jsonb_to_recordset(p_options)
    AS o(content text, is_correct boolean, order_index integer);
END;
$$;

REVOKE ALL ON FUNCTION public.replace_question_options(uuid, jsonb)
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.replace_question_options(uuid, jsonb) TO authenticated;
