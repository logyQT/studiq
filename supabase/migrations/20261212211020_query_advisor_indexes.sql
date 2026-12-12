-- ==========================================================
-- Index Advisor recommendations from the staging Query Performance report.
--
-- The Supabase Index Advisor flagged nine slow query patterns on
-- 2026-12-12. Each statement below is the recommendation pasted unchanged:
-- a plain btree index on the single column the planner filters or sorts on.
--
-- `org_members(joined_at)` came back twice (two query patterns); it is
-- declared once.
-- ==========================================================

CREATE INDEX ON public.question_reports USING btree (reported_by);
CREATE INDEX ON public.question_reports USING btree (teacher_id);
CREATE INDEX ON public.quiz_attempts USING btree (completed_at);
CREATE INDEX ON public.teacher_assignments USING btree (deadline);
CREATE INDEX ON public.org_members USING btree (joined_at);
CREATE INDEX ON public.groups USING btree (created_at);
CREATE INDEX ON public.org_roles USING btree (name);
CREATE INDEX ON public.flashcard_decks USING btree (created_at);
CREATE INDEX ON public.questions USING btree (organization_id);
