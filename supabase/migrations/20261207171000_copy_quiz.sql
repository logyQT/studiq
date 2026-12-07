-- #1321: write a copy of a quiz and its item links in one transaction, so a failed item
-- insert leaves no empty copy behind.
--
-- SECURITY INVOKER: the caller's RLS applies, as for an insert from the application. The
-- author is auth.uid(), not a payload value. The service decides who may copy which quiz
-- and which items the copy carries.
--
-- Deploy: this migration first, the app in the same release.

CREATE FUNCTION public.create_quiz_with_questions(
  p_organization_id uuid,
  p_name text,
  p_description text,
  p_questions jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.quizzes (organization_id, created_by, name, description)
  VALUES (p_organization_id, auth.uid(), p_name, NULLIF(p_description, ''))
  RETURNING id INTO v_id;

  INSERT INTO public.quiz_questions (quiz_id, question_id, order_index, points)
  SELECT v_id, q.question_id, q.order_index, q.points
  FROM jsonb_to_recordset(p_questions)
    AS q(question_id uuid, order_index integer, points integer);

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_quiz_with_questions(uuid, text, text, jsonb)
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_quiz_with_questions(uuid, text, text, jsonb)
  TO authenticated;
