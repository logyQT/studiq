-- ==========================================
-- A group takes members of its own organization only (#1847).
--
-- The roster policies of `20261119212000_group_permission_rls.sql` checked the
-- caller and not the row's user, so a direct write could put a user of another
-- organization into a group and give that user the group's content. The new row
-- now needs an `org_members` row in the group's organization. This also covers
-- `replace_group_members`, which runs with the caller's RLS.
--
-- Rows already stored are left as they are.
-- ==========================================

alter policy "Group managers insert group members" on public.group_members
  with check (
    exists (
      select 1 from public.groups g
      where g.id = group_id
        and g.organization_id in (
          select c.organization_id from public.rls_caller_org_ids() c
        )
        and public.rls_caller_has_group_permission(g.id, 'group.member.manage')
        and exists (
          select 1 from public.org_members om
          where om.organization_id = g.organization_id
            and om.user_id = group_members.user_id
        )
    )
  );

alter policy "Group managers update group members" on public.group_members
  with check (
    exists (
      select 1 from public.groups g
      where g.id = group_id
        and g.organization_id in (
          select c.organization_id from public.rls_caller_org_ids() c
        )
        and public.rls_caller_has_group_permission(g.id, 'group.member.manage')
        and exists (
          select 1 from public.org_members om
          where om.organization_id = g.organization_id
            and om.user_id = group_members.user_id
        )
    )
  );
