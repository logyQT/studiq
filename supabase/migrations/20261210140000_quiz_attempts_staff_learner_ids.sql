-- ==========================================================
-- #1790: the unattributed-attempt branch of the quiz_attempts policy joined the
-- whole organisation for every row.
--
-- A practice attempt has no organisation, so the policy decided visibility with
-- a join over org_members peers x org_members me x org_role_permissions. The
-- join is correlated to the outer row only through `peer.user_id = user_id`, so
-- PostgreSQL ran it again for every attempt: at 1,200 members and 2,897
-- attempts that is millions of row visits for one read.
--
-- The peer join now lives in `rls_caller_staff_learner_ids()`: STABLE, SECURITY
-- DEFINER, no arguments, so one InitPlan per statement. It applies the same
-- predicate — shared organisation, staff key at group scope or wider — so the
-- cross-organisation refusal does not change.
--
-- DEFINER widens the read deliberately: the inline join ran under org_members
-- RLS, which needs an organisation-management key, so a role holding only
-- assignment.read@group saw its own attempts only. The 5e-1 header describes
-- the cohort read; the helper restores it, and `quiz-attempts-staff-scope` pins
-- the read-only case. Granted to authenticated and service_role only.
--
-- The attributed branch keeps its per-row `rls_caller_covers_permission` calls
-- (indexed lookups that depend on the row's organisation).
-- ==========================================================

CREATE OR REPLACE FUNCTION public.rls_caller_staff_learner_ids()
RETURNS TABLE(user_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT DISTINCT peer.user_id
  FROM public.org_members me
  JOIN public.org_members peer ON peer.organization_id = me.organization_id
  JOIN public.org_role_permissions rp ON rp.org_role_id = me.org_role_id
  WHERE me.user_id = auth.uid()
    AND rp.permission_key = ANY (ARRAY['stats.read', 'assignment.read', 'assignment.update'])
    AND rp.scope = ANY (ARRAY['group', 'organization']);
$$;

REVOKE ALL ON FUNCTION public.rls_caller_staff_learner_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rls_caller_staff_learner_ids() TO authenticated, service_role;

ALTER POLICY "Own or staff quiz attempts" ON public.quiz_attempts
  USING (
    user_id = (SELECT auth.uid())
    OR (
      organization_id IS NOT NULL
      AND organization_id IN (SELECT c.organization_id FROM public.rls_caller_org_ids() c)
      AND (
        public.rls_caller_covers_permission(organization_id, 'stats.read', 'group')
        OR public.rls_caller_covers_permission(organization_id, 'assignment.read', 'group')
        OR public.rls_caller_covers_permission(organization_id, 'assignment.update', 'group')
        OR EXISTS (
          SELECT 1
          FROM public.teacher_assignments a
          WHERE a.id = quiz_attempts.assignment_id
            AND a.created_by = (SELECT auth.uid())
        )
      )
    )
    OR (
      organization_id IS NULL
      AND (
        EXISTS (
          SELECT 1
          FROM public.teacher_assignments a
          WHERE a.id = quiz_attempts.assignment_id
            AND a.created_by = (SELECT auth.uid())
        )
        OR user_id IN (SELECT u.user_id FROM public.rls_caller_staff_learner_ids() u)
      )
    )
  )
  WITH CHECK (
    user_id = (SELECT auth.uid())
    OR (
      organization_id IS NOT NULL
      AND organization_id IN (SELECT c.organization_id FROM public.rls_caller_org_ids() c)
      AND (
        public.rls_caller_covers_permission(organization_id, 'stats.read', 'group')
        OR public.rls_caller_covers_permission(organization_id, 'assignment.read', 'group')
        OR public.rls_caller_covers_permission(organization_id, 'assignment.update', 'group')
        OR EXISTS (
          SELECT 1
          FROM public.teacher_assignments a
          WHERE a.id = quiz_attempts.assignment_id
            AND a.created_by = (SELECT auth.uid())
        )
      )
    )
    OR (
      organization_id IS NULL
      AND (
        EXISTS (
          SELECT 1
          FROM public.teacher_assignments a
          WHERE a.id = quiz_attempts.assignment_id
            AND a.created_by = (SELECT auth.uid())
        )
        OR user_id IN (SELECT u.user_id FROM public.rls_caller_staff_learner_ids() u)
      )
    )
  );
