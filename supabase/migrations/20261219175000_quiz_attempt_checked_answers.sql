-- ==========================================================
-- Server-side checked-answer lock for immediate-feedback quizzes.
--
-- `checkAnswer` stores the checked answer once per question. `submit` refuses
-- a sheet whose answer for a checked question differs or omits it, so a reload
-- or direct API call cannot replace a checked answer with the revealed key.
--
-- The table is server-only: clients have no grant and the deny policy keeps RLS
-- explicit. The service role writes the checked answer and reads it on resume.
-- ==========================================================

CREATE TABLE IF NOT EXISTS public.quiz_attempt_checked_answers (
  attempt_id uuid NOT NULL REFERENCES public.quiz_attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  selected_option_id uuid NULL,
  text_answer text NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, question_id),
  CONSTRAINT quiz_attempt_checked_answers_one_value CHECK (
    (selected_option_id IS NOT NULL AND text_answer IS NULL)
    OR (
      selected_option_id IS NULL
      AND text_answer IS NOT NULL
      AND length(btrim(text_answer)) > 0
    )
  )
);

CREATE INDEX IF NOT EXISTS quiz_attempt_checked_answers_question_id_idx
  ON public.quiz_attempt_checked_answers (question_id);

ALTER TABLE public.quiz_attempt_checked_answers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.quiz_attempt_checked_answers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.quiz_attempt_checked_answers TO service_role;

CREATE POLICY "No client access" ON public.quiz_attempt_checked_answers
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
