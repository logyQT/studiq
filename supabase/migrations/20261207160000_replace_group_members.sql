-- #1716: replace the roster of a group in one transaction, so a failed write keeps the old one.
--
-- The order is that of #1767. A group-scoped manager holds `group.member.manage` through their
-- own `teacher` row: write the others first, then remove, then write the caller's own row.
--
-- SECURITY INVOKER: the caller's RLS applies to every statement. The service decides who may
-- manage the roster of which group.
--
-- Deploy: this migration first, the app in the same release.

CREATE FUNCTION public.replace_group_members(p_group_id uuid, p_members jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_members IS NULL OR jsonb_typeof(p_members) <> 'array' THEN
    RAISE EXCEPTION 'p_members must be an array' USING ERRCODE = '22023';
  END IF;

  -- Unchanged rows are left alone. A repeated user takes the last role.
  INSERT INTO public.group_members (group_id, user_id, role)
  SELECT p_group_id, d.user_id, d.role
  FROM (
    SELECT DISTINCT ON (e.item ->> 'user_id')
      (e.item ->> 'user_id')::uuid AS user_id, e.item ->> 'role' AS role
    FROM jsonb_array_elements(p_members) WITH ORDINALITY AS e(item, position)
    ORDER BY e.item ->> 'user_id', e.position DESC
  ) d
  WHERE d.user_id IS DISTINCT FROM (SELECT auth.uid())
    AND NOT EXISTS (
      SELECT 1 FROM public.group_members m
      WHERE m.group_id = p_group_id AND m.user_id = d.user_id AND m.role = d.role
    )
  ON CONFLICT (group_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  DELETE FROM public.group_members m
  WHERE m.group_id = p_group_id
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_members) AS e(item)
      WHERE (e.item ->> 'user_id')::uuid = m.user_id
    );

  INSERT INTO public.group_members (group_id, user_id, role)
  SELECT p_group_id, (e.item ->> 'user_id')::uuid, e.item ->> 'role'
  FROM jsonb_array_elements(p_members) WITH ORDINALITY AS e(item, position)
  WHERE (e.item ->> 'user_id')::uuid = (SELECT auth.uid())
    AND NOT EXISTS (
      SELECT 1 FROM public.group_members m
      WHERE m.group_id = p_group_id AND m.user_id = (SELECT auth.uid())
        AND m.role = e.item ->> 'role'
    )
  ORDER BY e.position DESC
  LIMIT 1
  ON CONFLICT (group_id, user_id) DO UPDATE SET role = EXCLUDED.role;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_group_members(uuid, jsonb) FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.replace_group_members(uuid, jsonb) TO authenticated;
