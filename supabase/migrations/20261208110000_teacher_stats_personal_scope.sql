-- ==========================================
-- Teacher statistics: an explicit personal scope (#1710).
--
-- `get_teacher_problematic_questions` reads a NULL `p_organization_id` as "every
-- organization of the caller", for both `scoped_questions` and
-- `visible_students`. The teacher statistics route passed `ctx.activeOrgId`,
-- which is NULL in the personal scope, so a personal answer named the caller's
-- org questions and counted their org learners (#1710).
--
-- `p_personal_only` is the same explicit flag the practice RPCs took in
-- 20261207110000_practice_personal_scope.sql. When it is true the function reads
-- only `organization_id IS NULL` questions of the caller and admits no learners:
-- a personal scope has no organisation, so it has no roster and its problem list
-- is correctly empty. When it is false every existing branch, and therefore every
-- org-scope answer, is unchanged. The default (`false`) keeps every caller that
-- omits the flag.
--
-- A new parameter is a new signature, so the 3-argument function is dropped
-- first: leaving it would give PostgREST two candidates and the call would be
-- ambiguous. The platform's default EXECUTE grant is then revoked and the backend
-- and user session granted explicitly, as before.
-- ==========================================

DROP FUNCTION IF EXISTS public.get_teacher_problematic_questions(uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION public.get_teacher_problematic_questions(
  p_user_id uuid,
  p_organization_id uuid DEFAULT NULL,
  p_bank_id uuid DEFAULT NULL,
  p_personal_only boolean DEFAULT false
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
      -- A personal scope is `organization_id IS NULL`, never "any org" (#1710).
      AND (
        (p_personal_only AND q.organization_id IS NULL)
        OR (NOT p_personal_only AND (p_organization_id IS NULL OR q.organization_id = p_organization_id))
      )
      -- Same scope as the ?subjectId= type split in stats.service.
      AND (p_bank_id IS NULL OR q.bank_id = p_bank_id)
  ),
  -- Learners (`member` role) of an org the caller belongs to — the active org
  -- when one is set. Written out explicitly so the service-role path is
  -- tenant-safe without relying on RLS, and so teachers' own practice attempts
  -- cannot inflate the numbers. A personal scope has no organisation, so it
  -- admits no learner at all.
  visible_students AS (
    SELECT DISTINCT om.user_id
    FROM public.org_members om
    JOIN public.org_roles r ON r.id = om.org_role_id
    WHERE r.name = 'member'
      AND NOT p_personal_only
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

REVOKE ALL ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_teacher_problematic_questions(uuid, uuid, uuid, boolean)
  TO authenticated, service_role;
