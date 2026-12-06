-- ==========================================
-- Issue #1779: teacher statistics time out on a large organization.
--
-- `get_teacher_problematic_questions` reads `student_answers` and
-- `quiz_attempts`. As `SECURITY INVOKER` both row policies ran for every row,
-- and the `quiz_attempts` policy calls `rls_caller_org_ids()` plus up to eight
-- `rls_caller_covers_permission()` calls per row. On an organization with
-- 1,155 learners, 1,742 attempts and 19,647 answers one call took 8.0–15.7 s;
-- `/api/v1/stats/teacher` did not finish inside the request budget and answered
-- 500. As `SECURITY DEFINER` the same call took 18–37 ms. That figure predates
-- the per-learner `stats.read` guard in `visible_students`; QA measures the
-- guarded call at 1,200 members, and that measurement is the one that counts.
--
-- The tenant boundary does not depend on RLS. The function is `SECURITY
-- DEFINER`, so the row policies do not run: its own predicates and one
-- capability guard define the row set. It:
--
--   * raises 42501 when `p_user_id` is not `auth.uid()` (except service role);
--   * limits `scoped_questions` to `q.created_by = p_user_id`, optionally
--     narrowed to `p_organization_id`;
--   * limits `visible_students` to learners of the organisations the caller
--     belongs to, and only when the caller covers `stats.read` at `group` or
--     stronger in that organisation (or is the service role);
--   * when an organization is given, counts an attempt only when its stamp is
--     that organization or empty; with no organization the stamp check does not
--     run and every organization of the caller counts;
--   * drops the caller's own attempts from the count.
--
-- The caller must therefore cover `stats.read` at `group` or stronger in the
-- organisation, or be the service role. A `member` holds `stats.read` at `own`
-- and gets no rows. This is the capability the `quiz_attempts` policy required
-- for another user's attempt; a definer bypasses that policy, so the function
-- asserts the capability itself.
--
-- `search_path` stays empty, so every object stays schema-qualified. The grants
-- are re-applied for the new function version: nothing for `PUBLIC` or `anon`,
-- `EXECUTE` for `authenticated` and `service_role`.
-- ==========================================

CREATE OR REPLACE FUNCTION public.get_teacher_problematic_questions(
  p_user_id uuid,
  p_organization_id uuid DEFAULT NULL,
  p_bank_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  result jsonb;
BEGIN
  -- Same guard style as get_teacher_stats: never a cross-teacher oracle.
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'get_teacher_problematic_questions may only be called for the authenticated user'
      USING ERRCODE = '42501';
  END IF;

  WITH scoped_questions AS (
    SELECT q.id, q.type::text AS type, q.content, q.bank_id
    FROM public.questions q
    WHERE q.created_by = p_user_id
      -- Deletion is soft, and a deleted question is gone from its bank (#1171).
      AND q.status <> 'deleted'
      AND (p_organization_id IS NULL OR q.organization_id = p_organization_id)
      -- Same scope as the ?subjectId= type split in stats.service.
      AND (p_bank_id IS NULL OR q.bank_id = p_bank_id)
  ),
  -- Learners (`member` role) of an org the caller belongs to — the active org
  -- when one is set. Written out explicitly so the service-role path is
  -- tenant-safe without relying on RLS, and so teachers' own practice attempts
  -- cannot inflate the numbers.
  visible_students AS (
    SELECT DISTINCT om.user_id
    FROM public.org_members om
    JOIN public.org_roles r ON r.id = om.org_role_id
    WHERE r.name = 'member'
      AND om.organization_id IN (
        SELECT mine.organization_id
        FROM public.org_members mine
        WHERE mine.user_id = p_user_id
          AND (p_organization_id IS NULL OR mine.organization_id = p_organization_id)
      )
      -- RLS no longer filters these rows: re-assert the staff capability the
      -- quiz_attempts policy required for another user's attempt.
      AND (
        auth.role() = 'service_role'
        OR public.rls_caller_covers_permission(om.organization_id, 'stats.read', 'group')
      )
  ),
  attempt_answers AS (
    SELECT sa.question_id, sa.attempt_id, bool_or(sa.is_correct) AS was_correct
    FROM public.student_answers sa
    JOIN public.quiz_attempts qa ON qa.id = sa.attempt_id
    JOIN scoped_questions sq ON sq.id = sa.question_id
    WHERE qa.completed_at IS NOT NULL
      AND qa.user_id IS DISTINCT FROM p_user_id
      AND qa.user_id IN (SELECT user_id FROM visible_students)
      -- A learner can belong to two organizations, so the learner set alone
      -- admits an attempt stamped with another organization. Keep only an
      -- attempt with the caller's organization or no stamp (practice); with no
      -- active organization the call spans every organization of the caller,
      -- so the stamp cannot narrow it.
      AND (
        p_organization_id IS NULL
        OR qa.organization_id IS NULL
        OR qa.organization_id = p_organization_id
      )
    GROUP BY sa.question_id, sa.attempt_id
  ),
  answer_stats AS (
    SELECT question_id,
           COUNT(*)::int AS total_answers,
           COUNT(*) FILTER (WHERE was_correct)::int AS correct_answers
    FROM attempt_answers
    GROUP BY question_id
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sq.id,
        'content', sq.content,
        'type', sq.type,
        'bankId', sq.bank_id,
        -- 0..1 fraction: the UI renders Math.round(correctRate * 100).
        'correctRate', ROUND(st.correct_answers::numeric / st.total_answers, 4),
        'totalAnswers', st.total_answers
      )
      ORDER BY st.correct_answers::numeric / st.total_answers ASC, sq.content ASC
    ),
    '[]'::jsonb
  )
  INTO result
  FROM scoped_questions sq
  JOIN answer_stats st ON st.question_id = sq.id
  WHERE sq.type <> 'open'
    AND st.correct_answers::numeric / st.total_answers < 0.5;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid)
  TO authenticated, service_role;
