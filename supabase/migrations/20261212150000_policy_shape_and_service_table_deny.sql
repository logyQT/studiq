-- ==========================================================
-- Two Supabase linter findings, with access kept exactly as it is.
--
-- A. `multiple_permissive_policies` (3 tables). The advisor reports every
--    permissive policy for one action because each one costs a second pass in
--    the planner. A `FOR ALL` policy overlaps the `FOR SELECT` policy that
--    already covers the caller's own rows. Splitting the `FOR ALL` policy into
--    INSERT / UPDATE / DELETE keeps the same predicates per action, so no row
--    becomes readable or writable that was not before. The read stays on its
--    existing policy, and the merge of the two SELECT policies below is the
--    exact union of two permissive policies: `A OR B`.
--
-- B. `rls_enabled_no_policy` (9 tables). These tables hold service-role state
--    and have no client grants. The policy is written down instead of leaving
--    the table in the "RLS on, nothing defined" state, so the intent is visible
--    and the advisor is satisfied. The service role bypasses RLS, so it keeps
--    its access. No grant is added.
-- ==========================================================

-- ---------- A. one policy per action ----------

DROP POLICY "Own activity write" ON public.flashcard_practice;

CREATE POLICY "Insert own activity" ON public.flashcard_practice
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Update own activity" ON public.flashcard_practice
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Delete own activity" ON public.flashcard_practice
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY "Own activity write" ON public.user_daily_activity;

CREATE POLICY "Insert own activity" ON public.user_daily_activity
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Update own activity" ON public.user_daily_activity
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Delete own activity" ON public.user_daily_activity
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY "Answered question topic links" ON public.question_topic_assignments;
DROP POLICY "Read question topic links" ON public.question_topic_assignments;

CREATE POLICY "Read question topic links" ON public.question_topic_assignments
  FOR SELECT TO authenticated
  USING (
    public.rls_caller_answered_question(question_id)
    OR question_id IN (SELECT q.id FROM public.questions q)
  );

-- ---------- B. explicit deny on service-role tables ----------

CREATE POLICY "No client access" ON public.ai_token_reservation_windows
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY "No client access" ON public.ai_token_reservations
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY "No client access" ON public.ai_usage_windows
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY "No client access" ON public.billing_customers
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY "No client access" ON public.plan_assignments
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY "No client access" ON public.seat_pool_daily_activity
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY "No client access" ON public.setup_finalizations
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY "No client access" ON public.stripe_prices
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY "No client access" ON public.stripe_webhook_events
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
