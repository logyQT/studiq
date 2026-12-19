-- ==========================================================
-- #1787: aggregate teacher quiz statistics in one SECURITY DEFINER RPC.
--
-- GET /api/v1/stats/teacher/quizzes used to read the organization learner
-- roster and then user-id chunks of `quiz_attempts` through RLS. On an
-- organization with 1,200 members and 1,155 learners that was 12 chunk reads;
-- after #1905 it still took about 1.54 s p95 against a budget below 1 s.
--
-- `get_teacher_quiz_stats` returns the complete aggregate as one JSON array.
-- The actor is `auth.uid()`, taken inside the function, so no caller id is a
-- parameter. The tenant boundary is written into the body because a definer
-- bypasses RLS:
--
--   * a NULL organization returns `[]`;
--   * outside the service role, the caller must belong to the organization
--     (`rls_caller_org_ids()`) and cover `stats.read` at `group` or stronger
--     (`rls_caller_covers_permission(p_organization_id, 'stats.read', 'group')`);
--     a foreign-organization caller or an own-scope member gets `[]`, never an
--     error or another tenant's rows;
--   * learners are the `member` org-role rows of the organization; the caller
--     is not special-cased and a teacher role is not a learner;
--   * attempts are the attempts of those learners stamped with the organization
--     or with no stamp (practice attempts). An attempt stamped with another
--     organization is excluded.
--
-- Display name precedence is the same as the service had: the stored
-- `config.title` when `config` is an object and the value is a non-empty
-- string; else the name of the quiz behind a same-organization assignment;
-- else the same-organization assignment's title; else untitled (`id: ''`,
-- `title: null`). Assignment and quiz lookups are scoped to the organization,
-- so a foreign or deleted row never leaks a name.
--
-- Each attempt normalises to its own scale:
--   LEAST(100, GREATEST(0, COALESCE(score, 0) * 100.0 / max)),
-- where max is GREATEST(COALESCE(total_points, total_questions, 0), 1).
-- `totalAttempts` counts every started attempt, `avgScore` is the unrounded
-- mean over completed attempts only (0 with none), and `avgCompletionRate` is
-- ROUND(completed / started * 100) as an integer from 0 to 100.
--
-- Items are ordered by display title ascending with the untitled row last.
-- The grouping key is unique, so that order is total and deterministic.
--
-- `CREATE OR REPLACE` needs the grants restated: nothing for `PUBLIC` or
-- `anon`, `EXECUTE` for `authenticated` and `service_role`.
-- ==========================================================

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.get_teacher_quiz_stats(p_organization_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  result jsonb;
BEGIN
  IF p_organization_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF p_organization_id NOT IN (SELECT c.organization_id FROM public.rls_caller_org_ids() c)
       OR NOT public.rls_caller_covers_permission(p_organization_id, 'stats.read', 'group') THEN
      RETURN '[]'::jsonb;
    END IF;
  END IF;

  WITH learners AS (
    SELECT DISTINCT om.user_id
    FROM public.org_members om
    JOIN public.org_roles r ON r.id = om.org_role_id
    WHERE om.organization_id = p_organization_id
      AND r.name = 'member'
  ),
  attempt_rows AS (
    SELECT
      qa.completed_at,
      COALESCE(qa.score, 0) * 100.0
        / GREATEST(COALESCE(qa.total_points, qa.total_questions, 0), 1) AS raw_percent,
      CASE
        WHEN jsonb_typeof(qa.config) = 'object'
          AND jsonb_typeof(qa.config -> 'title') = 'string'
        THEN NULLIF(qa.config ->> 'title', '')
      END AS config_title,
      q.name AS quiz_title,
      ta.title AS assignment_title
    FROM learners l
    JOIN public.quiz_attempts qa ON qa.user_id = l.user_id
    LEFT JOIN public.teacher_assignments ta
      ON ta.id = qa.assignment_id
     AND ta.organization_id = p_organization_id
    LEFT JOIN public.quizzes q
      ON q.id = ta.quiz_id
     AND q.organization_id = p_organization_id
    WHERE (qa.organization_id = p_organization_id OR qa.organization_id IS NULL)
  ),
  scored AS (
    SELECT
      COALESCE(
        config_title,
        NULLIF(quiz_title, ''),
        NULLIF(assignment_title, '')
      ) AS title,
      LEAST(100, GREATEST(0, raw_percent)) AS pct,
      completed_at
    FROM attempt_rows
  ),
  grouped AS (
    SELECT
      COALESCE(title, '') AS quiz_key,
      COUNT(*)::int AS total_attempts,
      COUNT(*) FILTER (WHERE completed_at IS NOT NULL)::int AS completed_attempts,
      COALESCE(AVG(pct) FILTER (WHERE completed_at IS NOT NULL), 0) AS avg_score
    FROM scored
    GROUP BY COALESCE(title, '')
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', g.quiz_key,
        'title', CASE WHEN g.quiz_key = '' THEN NULL ELSE g.quiz_key END,
        'totalAttempts', g.total_attempts,
        'avgScore', g.avg_score,
        'avgCompletionRate', ROUND(g.completed_attempts * 100.0 / g.total_attempts)::int
      )
      ORDER BY NULLIF(g.quiz_key, '') ASC NULLS LAST
    ),
    '[]'::jsonb
  )
  INTO result
  FROM grouped g;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_quiz_stats(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_teacher_quiz_stats(uuid) TO authenticated, service_role;
