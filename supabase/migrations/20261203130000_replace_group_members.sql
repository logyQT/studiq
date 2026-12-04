-- #1716: replace the roster of a group in one transaction. As two requests, a failed insert
-- after the delete left the group empty.
--
-- SECURITY INVOKER: the caller's RLS applies to both statements, as it did before. The service
-- decides who may manage the roster of which group.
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

  DELETE FROM public.group_members WHERE group_id = p_group_id;

  INSERT INTO public.group_members (group_id, user_id, role)
  SELECT p_group_id, m.user_id, m.role
  FROM jsonb_to_recordset(p_members) AS m(user_id uuid, role text);
END;
$$;

REVOKE ALL ON FUNCTION public.replace_group_members(uuid, jsonb) FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.replace_group_members(uuid, jsonb) TO authenticated;
