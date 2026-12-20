-- Spelling questions reuse question_options rows as accepted spellings. The type value is
-- additive, so existing questions and their grading do not change.
ALTER TYPE public.question_type ADD VALUE IF NOT EXISTS 'spelling';
