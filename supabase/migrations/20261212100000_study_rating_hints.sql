-- ==========================================================
-- #1336: a per-student switch for the next-interval hints under the rating buttons.
--
-- On by default. The value lives next to `daily_review_goal` and `new_cards_per_day` and is
-- written through the same endpoint (`PUT /api/v1/flashcards/practice/settings`). The table
-- grants are table-level, so no grant changes.
-- ==========================================================

ALTER TABLE public.user_study_settings
  ADD COLUMN IF NOT EXISTS show_rating_hints boolean NOT NULL DEFAULT true;
