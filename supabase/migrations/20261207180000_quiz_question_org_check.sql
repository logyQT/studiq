-- #1819: a quiz item may link only a question of the quiz's organisation, or a personal question
-- (organization_id NULL) of the quiz author or of the caller. The RLS policy of `quiz_questions`
-- checks only `quiz_id`.
--
-- A trigger, SECURITY DEFINER: a policy sub-query would run under the RLS of `questions`, which
-- hides sealed assessment items. Writes without a user (service role, seeds) are not checked.
-- Existing rows are not checked.

CREATE OR REPLACE FUNCTION public.check_quiz_question_organization()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.quizzes z
    JOIN public.questions q ON q.id = NEW.question_id
    WHERE z.id = NEW.quiz_id
      AND (
        q.organization_id = z.organization_id
        OR (q.organization_id IS NULL AND q.created_by IN (z.created_by, auth.uid()))
      )
  ) THEN
    RAISE EXCEPTION 'question is not available to the organisation of the quiz'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.check_quiz_question_organization() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS check_quiz_question_organization ON public.quiz_questions;
CREATE TRIGGER check_quiz_question_organization
  BEFORE INSERT OR UPDATE OF quiz_id, question_id ON public.quiz_questions
  FOR EACH ROW EXECUTE FUNCTION public.check_quiz_question_organization();

-- The bulk save deleted the items and then inserted the new set in a second request, so a
-- refused item left the quiz empty. One transaction, under the RLS of the caller.
CREATE OR REPLACE FUNCTION public.replace_quiz_questions(p_quiz_id uuid, p_questions jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_questions IS NULL OR jsonb_typeof(p_questions) <> 'array' THEN
    RAISE EXCEPTION 'p_questions must be an array' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.quiz_questions WHERE quiz_id = p_quiz_id;

  INSERT INTO public.quiz_questions (quiz_id, question_id, order_index, points)
  SELECT p_quiz_id, q.question_id, q.order_index, q.points
  FROM jsonb_to_recordset(p_questions)
    AS q(question_id uuid, order_index integer, points integer);
END;
$$;

REVOKE ALL ON FUNCTION public.replace_quiz_questions(uuid, jsonb) FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.replace_quiz_questions(uuid, jsonb) TO authenticated;
