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
-- The peer join now lives in `rls_caller_staff_learner_ids()`: a STABLE,
-- SECURITY DEFINER function with no arguments, thus one InitPlan per statement.
-- It answers the same set the join did — the learners who share an organisation
-- with the caller, where the caller's role holds stats.read, assignment.read or
-- assignment.update at group scope or wider — so the per-organisation
-- correlation and the cross-organisation refusal do not change.
--
-- The attributed branch keeps its per-row `rls_caller_covers_permission` calls:
-- they depend on the row's organisation, are indexed lookups, and the existing
-- test `quiz-attempts-staff-scope` pins their result.
--
-- The helper is SECURITY DEFINER, as rls_caller_org_ids() and
-- rls_caller_org_user_ids() are, so it reads the membership tables at owner
-- level. This is a deliberate widening, and it restores the 5e-1 design: a
-- custom role that holds assignment.read@group but no organisation-management
-- key (org.member.manage and friends) could not read peer rows of org_members,
-- so the old inline join returned only the caller's own attempts. The 5e-1
-- header says a caller who shares an organisation and holds stats.read,
-- assignment.read or assignment.update at group-or-wider scope reads the
-- cohort; the helper now does that. `quiz-attempts-staff-scope` pins the
-- read-only role case next to the grader, the Member and the cross-org case.
--
-- The function takes no arguments, is granted to authenticated and
-- service_role only, and answers user ids only for the caller's own
-- organisations, where the caller's role holds one of those keys.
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
