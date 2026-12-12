-- The set-based CSV import (#1904) wrote flashcards ids as
-- `md5(salt:position)::uuid`, and the batch question copy did the same for
-- questions. An md5 digest puts random bits in the version nibble (position 15
-- of the uuid text) and the variant nibble (position 20), so most of those ids
-- are not RFC 4122 values. PostgreSQL stores them, but the API validates every
-- id with `z.uuid()`, so a request that names one is refused:
-- `VALIDATION_UUID_INVALID`. The practice batch is the visible symptom — a
-- session of 20 cards saved only the cards with a valid id.
--
-- The functions now write a valid v4 shape (20261211090000). This migration
-- repairs the rows that already exist, so the API keeps one UUID contract. The
-- new id is derived from the old one (version 4, variant 'a'), which preserves
-- uniqueness without a mapping table: a child row can be repointed with the same
-- expression.
--
-- Parent ids change, so the foreign keys that reference them are dropped for the
-- duration of the repair and re-added with their original definitions. The
-- migration runs in one transaction: a failure leaves every id and constraint as
-- it was.
--
-- Detection: a value is repaired when its version nibble is outside 1-8 or its
-- variant nibble is outside 8/9/a/b. Valid rows are not touched.

ALTER TABLE public.assignment_answer_images
  DROP CONSTRAINT assignment_answer_images_question_id_fkey;
ALTER TABLE public.assignment_questions
  DROP CONSTRAINT assignment_questions_question_id_fkey;
ALTER TABLE public.exposure_events
  DROP CONSTRAINT exposure_events_question_id_fkey;
ALTER TABLE public.flashcards
  DROP CONSTRAINT flashcards_question_id_fkey;
ALTER TABLE public.question_options
  DROP CONSTRAINT question_options_question_id_fkey;
ALTER TABLE public.question_reports
  DROP CONSTRAINT question_reports_question_id_fkey;
ALTER TABLE public.question_topic_assignments
  DROP CONSTRAINT question_topic_assignments_question_id_fkey;
ALTER TABLE public.quiz_attempt_questions
  DROP CONSTRAINT quiz_attempt_questions_question_id_fkey;
ALTER TABLE public.quiz_questions
  DROP CONSTRAINT quiz_questions_question_id_fkey;
ALTER TABLE public.student_answers
  DROP CONSTRAINT student_answers_question_id_fkey;
ALTER TABLE public.flashcard_practice
  DROP CONSTRAINT flashcard_practice_flashcard_id_fkey;
ALTER TABLE public.flashcard_review_state
  DROP CONSTRAINT flashcard_review_state_flashcard_id_fkey;
ALTER TABLE public.flashcard_topic_assignments
  DROP CONSTRAINT flashcard_topic_assignments_flashcard_id_fkey;
ALTER TABLE public.suspended_cards
  DROP CONSTRAINT suspended_cards_flashcard_id_fkey;

UPDATE public.questions
SET id = (
  overlay(overlay(id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.assignment_answer_images
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.assignment_questions
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.exposure_events
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.question_options
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.question_reports
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.question_topic_assignments
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.quiz_attempt_questions
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.quiz_questions
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.student_answers
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.flashcards
SET question_id = (
  overlay(overlay(question_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE question_id IS NOT NULL
  AND (
    substring(question_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
    OR substring(question_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b')
  );

UPDATE public.flashcards
SET id = (
  overlay(overlay(id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.flashcard_practice
SET flashcard_id = (
  overlay(overlay(flashcard_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(flashcard_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(flashcard_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.flashcard_review_state
SET flashcard_id = (
  overlay(overlay(flashcard_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(flashcard_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(flashcard_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.flashcard_topic_assignments
SET flashcard_id = (
  overlay(overlay(flashcard_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(flashcard_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(flashcard_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

UPDATE public.suspended_cards
SET flashcard_id = (
  overlay(overlay(flashcard_id::text placing '4' from 15 for 1) placing 'a' from 20 for 1)
)::uuid
WHERE substring(flashcard_id::text from 15 for 1) NOT IN ('1', '2', '3', '4', '5', '6', '7', '8')
   OR substring(flashcard_id::text from 20 for 1) NOT IN ('8', '9', 'a', 'b');

ALTER TABLE public.assignment_answer_images
  ADD CONSTRAINT assignment_answer_images_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;
ALTER TABLE public.assignment_questions
  ADD CONSTRAINT assignment_questions_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;
ALTER TABLE public.exposure_events
  ADD CONSTRAINT exposure_events_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;
ALTER TABLE public.flashcards
  ADD CONSTRAINT flashcards_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE SET NULL;
ALTER TABLE public.question_options
  ADD CONSTRAINT question_options_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;
ALTER TABLE public.question_reports
  ADD CONSTRAINT question_reports_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;
ALTER TABLE public.question_topic_assignments
  ADD CONSTRAINT question_topic_assignments_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;
ALTER TABLE public.quiz_attempt_questions
  ADD CONSTRAINT quiz_attempt_questions_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;
ALTER TABLE public.quiz_questions
  ADD CONSTRAINT quiz_questions_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;
ALTER TABLE public.student_answers
  ADD CONSTRAINT student_answers_question_id_fkey
  FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE SET NULL;
ALTER TABLE public.flashcard_practice
  ADD CONSTRAINT flashcard_practice_flashcard_id_fkey
  FOREIGN KEY (flashcard_id) REFERENCES public.flashcards(id) ON DELETE CASCADE;
ALTER TABLE public.flashcard_review_state
  ADD CONSTRAINT flashcard_review_state_flashcard_id_fkey
  FOREIGN KEY (flashcard_id) REFERENCES public.flashcards(id) ON DELETE CASCADE;
ALTER TABLE public.flashcard_topic_assignments
  ADD CONSTRAINT flashcard_topic_assignments_flashcard_id_fkey
  FOREIGN KEY (flashcard_id) REFERENCES public.flashcards(id) ON DELETE CASCADE;
ALTER TABLE public.suspended_cards
  ADD CONSTRAINT suspended_cards_flashcard_id_fkey
  FOREIGN KEY (flashcard_id) REFERENCES public.flashcards(id) ON DELETE CASCADE;
