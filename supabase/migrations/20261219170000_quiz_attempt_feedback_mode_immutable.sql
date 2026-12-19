-- ==========================================================
-- An attempt's feedback mode is immutable after generation (#1995).
--
-- The attempt owner may update their own `quiz_attempts` row through PostgREST. `checkAnswer`
-- releases a key only when `config.feedbackMode` is `'immediate'`, so a student could PATCH a
-- standard practice attempt to immediate feedback and then call the check endpoint. The trigger
-- refuses any update that changes the stored feedback mode, for every role; no server path edits
-- `config` after the quiz is generated.
-- ==========================================================

-- public-rpc: no-actor=trigger function validates the updated attempt row
CREATE OR REPLACE FUNCTION public.quiz_attempts_guard_feedback_mode()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (OLD.config->>'feedbackMode') IS DISTINCT FROM (NEW.config->>'feedbackMode') THEN
    RAISE EXCEPTION 'the feedback mode of a quiz attempt cannot be changed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.quiz_attempts_guard_feedback_mode()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS quiz_attempts_guard_feedback_mode ON public.quiz_attempts;
CREATE TRIGGER quiz_attempts_guard_feedback_mode
  BEFORE UPDATE OF config ON public.quiz_attempts
  FOR EACH ROW EXECUTE FUNCTION public.quiz_attempts_guard_feedback_mode();
