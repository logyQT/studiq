-- ==========================================================
-- #1790: give every policy one evaluation of auth.uid() / auth.role(), and
-- keep the service-role policies off the authenticated path.
--
-- The Supabase linter reports two mechanical costs on this schema:
--
--   * auth_rls_initplan — a policy calls auth.uid() or auth.role() directly, so
--     PostgreSQL reads the setting for every row. A scalar subquery
--     `(select auth.uid())` is an InitPlan: it runs once per statement. The
--     result is identical (both functions are STABLE).
--   * multiple_permissive_policies — the four "Service role full access"
--     policies are declared TO public, so an authenticated request evaluates
--     `auth.role() = 'service_role'` for every row next to the real policy.
--     Declared TO service_role, PostgreSQL skips them for every other role.
--
-- Names, commands and remaining expressions do not change. Generated from
-- pg_policies at the head. This is the mechanical half of #1790.
-- ==========================================================

ALTER POLICY "Authored assignment questions delete" ON public."assignment_questions"
  USING ((assignment_id IN ( SELECT a.id
   FROM teacher_assignments a
  WHERE ((a.created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
           FROM (org_members om
             JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
          WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = a.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))));

ALTER POLICY "Authored assignment questions insert" ON public."assignment_questions"
  WITH CHECK ((assignment_id IN ( SELECT a.id
   FROM teacher_assignments a
  WHERE ((a.created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
           FROM (org_members om
             JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
          WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = a.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))));

ALTER POLICY "Authored assignment questions update" ON public."assignment_questions"
  USING ((assignment_id IN ( SELECT a.id
   FROM teacher_assignments a
  WHERE ((a.created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
           FROM (org_members om
             JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
          WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = a.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))))
  WITH CHECK ((assignment_id IN ( SELECT a.id
   FROM teacher_assignments a
  WHERE ((a.created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
           FROM (org_members om
             JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
          WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = a.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))));

ALTER POLICY "Authored assignment targets delete" ON public."assignment_targets"
  USING ((assignment_id IN ( SELECT a.id
   FROM teacher_assignments a
  WHERE ((a.created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
           FROM (org_members om
             JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
          WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = a.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))));

ALTER POLICY "Authored assignment targets insert" ON public."assignment_targets"
  WITH CHECK ((assignment_id IN ( SELECT a.id
   FROM teacher_assignments a
  WHERE ((a.created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
           FROM (org_members om
             JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
          WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = a.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))));

ALTER POLICY "Authored assignment targets update" ON public."assignment_targets"
  USING ((assignment_id IN ( SELECT a.id
   FROM teacher_assignments a
  WHERE ((a.created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
           FROM (org_members om
             JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
          WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = a.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))))
  WITH CHECK ((assignment_id IN ( SELECT a.id
   FROM teacher_assignments a
  WHERE ((a.created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
           FROM (org_members om
             JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
          WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = a.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))));

ALTER POLICY "Own or org-manager subscription read" ON public."billing_subscriptions"
  USING (((user_id = (select auth.uid())) OR ((organization_id IS NOT NULL) AND rls_caller_has_permission(organization_id, 'org.billing.manage'::text))));

ALTER POLICY "Exposure events readable by owner or org staff" ON public."exposure_events"
  USING (((student_id = (select auth.uid())) OR ((organization_id IS NOT NULL) AND (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND rls_caller_covers_permission(organization_id, 'stats.read'::text, 'group'::text))));

ALTER POLICY "Own or same-org access" ON public."flashcard_decks"
  USING (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT rls_caller_org_ids.organization_id
   FROM rls_caller_org_ids() rls_caller_org_ids(organization_id)))))
  WITH CHECK (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT rls_caller_org_ids.organization_id
   FROM rls_caller_org_ids() rls_caller_org_ids(organization_id)))));

ALTER POLICY "Service role full access" ON public."flashcard_decks"
  TO service_role
  USING (((select auth.role()) = 'service_role'::text));

ALTER POLICY "Own activity write" ON public."flashcard_practice"
  USING ((user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid())));

ALTER POLICY "Own or same-org practice read" ON public."flashcard_practice"
  USING (((user_id = (select auth.uid())) OR (user_id IN ( SELECT u.user_id
   FROM rls_caller_org_user_ids() u(user_id)))));

ALTER POLICY "Own review state" ON public."flashcard_review_state"
  USING ((user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid())));

ALTER POLICY "Own study sessions" ON public."flashcard_study_sessions"
  USING ((user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid())));

ALTER POLICY "Own or same-org access" ON public."flashcards"
  USING (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT rls_caller_org_ids.organization_id
   FROM rls_caller_org_ids() rls_caller_org_ids(organization_id)))))
  WITH CHECK (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT rls_caller_org_ids.organization_id
   FROM rls_caller_org_ids() rls_caller_org_ids(organization_id)))));

ALTER POLICY "Service role full access" ON public."flashcards"
  TO service_role
  USING (((select auth.role()) = 'service_role'::text));

ALTER POLICY "Group managers insert groups" ON public."groups"
  WITH CHECK (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (EXISTS ( SELECT 1
   FROM (org_members om
     JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
  WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = groups.organization_id) AND (rp.permission_key = 'group.manage'::text) AND (rp.scope = ANY (ARRAY['own'::text, 'group'::text, 'organization'::text])))))));

ALTER POLICY "Authorized inviter insert invitations" ON public."invitations"
  WITH CHECK (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (inviter_id = (select auth.uid())) AND (((group_id IS NULL) AND rls_caller_has_permission(organization_id, 'org.invitation.manage'::text) AND rls_caller_can_assign_org_role(target_org_role_id)) OR ((group_id IS NOT NULL) AND rls_caller_has_group_permission(group_id, 'group.invite'::text)))));

ALTER POLICY "Org managers or inviter delete invitations" ON public."invitations"
  USING (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (((group_id IS NULL) AND rls_caller_has_permission(organization_id, 'org.invitation.manage'::text)) OR ((group_id IS NOT NULL) AND rls_caller_has_group_permission(group_id, 'group.invite'::text)) OR (inviter_id = (select auth.uid())))));

ALTER POLICY "Org managers or inviter read invitations" ON public."invitations"
  USING (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (((group_id IS NULL) AND rls_caller_has_permission(organization_id, 'org.invitation.manage'::text)) OR ((group_id IS NOT NULL) AND rls_caller_has_group_permission(group_id, 'group.invite'::text)) OR (inviter_id = (select auth.uid())))));

ALTER POLICY "Org managers or inviter update invitations" ON public."invitations"
  USING (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (((group_id IS NULL) AND rls_caller_has_permission(organization_id, 'org.invitation.manage'::text)) OR ((group_id IS NOT NULL) AND rls_caller_has_group_permission(group_id, 'group.invite'::text)) OR (inviter_id = (select auth.uid())))))
  WITH CHECK (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (((group_id IS NULL) AND (rls_caller_has_permission(organization_id, 'org.invitation.manage'::text) OR (inviter_id = (select auth.uid()))) AND rls_caller_can_assign_org_role(target_org_role_id)) OR ((group_id IS NOT NULL) AND (rls_caller_has_group_permission(group_id, 'group.invite'::text) OR (inviter_id = (select auth.uid())))))));

ALTER POLICY "Own notifications read" ON public."notifications"
  USING ((user_id = (select auth.uid())));

ALTER POLICY "Org managers delete other members" ON public."org_members"
  USING (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND rls_caller_has_permission(organization_id, 'org.member.manage'::text) AND (user_id <> (select auth.uid()))));

ALTER POLICY "Org managers update other members" ON public."org_members"
  USING (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND rls_caller_has_permission(organization_id, 'org.member.manage'::text) AND (user_id <> (select auth.uid()))))
  WITH CHECK (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND rls_caller_has_permission(organization_id, 'org.member.manage'::text) AND (user_id <> (select auth.uid())) AND (org_role_id IN ( SELECT r.id
   FROM org_roles r
  WHERE (r.organization_id = org_members.organization_id))) AND rls_caller_may_assign_org_role(org_role_id)));

ALTER POLICY "Own or same-org membership read" ON public."org_members"
  USING (((user_id = (select auth.uid())) OR ((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (rls_caller_covers_permission(organization_id, 'org.member.manage'::text, 'own'::text) OR rls_caller_covers_permission(organization_id, 'group.manage'::text, 'own'::text) OR rls_caller_covers_permission(organization_id, 'group.invite'::text, 'own'::text) OR rls_caller_covers_permission(organization_id, 'org.seat.manage'::text, 'own'::text) OR rls_caller_covers_permission(organization_id, 'group.member.manage'::text, 'own'::text) OR rls_caller_covers_permission(organization_id, 'org.role.manage'::text, 'own'::text) OR rls_caller_covers_permission(organization_id, 'assignment.create'::text, 'own'::text) OR rls_caller_covers_permission(organization_id, 'assignment.update'::text, 'own'::text) OR rls_caller_covers_permission(organization_id, 'stats.read'::text, 'group'::text)))));

ALTER POLICY "Service role full access" ON public."org_members"
  TO service_role
  USING (((select auth.role()) = 'service_role'::text));

ALTER POLICY "Own or managed seat assignment read" ON public."org_seat_assignments"
  USING (((user_id = (select auth.uid())) OR ((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND rls_caller_has_permission(organization_id, 'org.seat.manage'::text))));

ALTER POLICY "Own payments read" ON public."payments"
  USING ((user_id = (select auth.uid())));

ALTER POLICY "Own or same-org profile read" ON public."profiles"
  USING (((id = (select auth.uid())) OR (id IN ( SELECT u.user_id
   FROM rls_caller_org_user_ids() u(user_id)))));

ALTER POLICY "Own or same-org questions banks" ON public."question_banks"
  USING (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id)))))
  WITH CHECK (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id)))));

ALTER POLICY "Authored question options delete" ON public."question_options"
  USING ((question_id IN ( SELECT q.id
   FROM questions q
  WHERE (q.created_by = (select auth.uid())))));

ALTER POLICY "Authored question options insert" ON public."question_options"
  WITH CHECK ((question_id IN ( SELECT q.id
   FROM questions q
  WHERE (q.created_by = (select auth.uid())))));

ALTER POLICY "Authored question options update" ON public."question_options"
  USING ((question_id IN ( SELECT q.id
   FROM questions q
  WHERE (q.created_by = (select auth.uid())))))
  WITH CHECK ((question_id IN ( SELECT q.id
   FROM questions q
  WHERE (q.created_by = (select auth.uid())))));

ALTER POLICY "Report participants or org members" ON public."question_reports"
  USING (((reported_by = (select auth.uid())) OR (teacher_id = (select auth.uid())) OR (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id)))))
  WITH CHECK (((reported_by = (select auth.uid())) OR (teacher_id = (select auth.uid())) OR (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id)))));

ALTER POLICY "Own or same-org access" ON public."questions"
  USING (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT rls_caller_org_ids.organization_id
   FROM rls_caller_org_ids() rls_caller_org_ids(organization_id)))))
  WITH CHECK (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT rls_caller_org_ids.organization_id
   FROM rls_caller_org_ids() rls_caller_org_ids(organization_id)))));

ALTER POLICY "Service role full access" ON public."questions"
  TO service_role
  USING (((select auth.role()) = 'service_role'::text));

ALTER POLICY "Own or staff quiz attempts" ON public."quiz_attempts"
  USING (((user_id = (select auth.uid())) OR ((organization_id IS NOT NULL) AND (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (rls_caller_covers_permission(organization_id, 'stats.read'::text, 'group'::text) OR rls_caller_covers_permission(organization_id, 'assignment.read'::text, 'group'::text) OR rls_caller_covers_permission(organization_id, 'assignment.update'::text, 'group'::text) OR (EXISTS ( SELECT 1
   FROM teacher_assignments a
  WHERE ((a.id = quiz_attempts.assignment_id) AND (a.created_by = (select auth.uid()))))))) OR ((organization_id IS NULL) AND ((EXISTS ( SELECT 1
   FROM teacher_assignments a
  WHERE ((a.id = quiz_attempts.assignment_id) AND (a.created_by = (select auth.uid()))))) OR (EXISTS ( SELECT 1
   FROM ((org_members peer
     JOIN org_members me ON ((me.organization_id = peer.organization_id)))
     JOIN org_role_permissions rp ON ((rp.org_role_id = me.org_role_id)))
  WHERE ((me.user_id = (select auth.uid())) AND (peer.user_id = quiz_attempts.user_id) AND (rp.permission_key = ANY (ARRAY['stats.read'::text, 'assignment.read'::text, 'assignment.update'::text])) AND (rp.scope = ANY (ARRAY['group'::text, 'organization'::text])))))))))
  WITH CHECK (((user_id = (select auth.uid())) OR ((organization_id IS NOT NULL) AND (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND (rls_caller_covers_permission(organization_id, 'stats.read'::text, 'group'::text) OR rls_caller_covers_permission(organization_id, 'assignment.read'::text, 'group'::text) OR rls_caller_covers_permission(organization_id, 'assignment.update'::text, 'group'::text) OR (EXISTS ( SELECT 1
   FROM teacher_assignments a
  WHERE ((a.id = quiz_attempts.assignment_id) AND (a.created_by = (select auth.uid()))))))) OR ((organization_id IS NULL) AND ((EXISTS ( SELECT 1
   FROM teacher_assignments a
  WHERE ((a.id = quiz_attempts.assignment_id) AND (a.created_by = (select auth.uid()))))) OR (EXISTS ( SELECT 1
   FROM ((org_members peer
     JOIN org_members me ON ((me.organization_id = peer.organization_id)))
     JOIN org_role_permissions rp ON ((rp.org_role_id = me.org_role_id)))
  WHERE ((me.user_id = (select auth.uid())) AND (peer.user_id = quiz_attempts.user_id) AND (rp.permission_key = ANY (ARRAY['stats.read'::text, 'assignment.read'::text, 'assignment.update'::text])) AND (rp.scope = ANY (ARRAY['group'::text, 'organization'::text])))))))));

ALTER POLICY "Own suspended cards" ON public."suspended_cards"
  USING ((user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid())));

ALTER POLICY "Own suspended decks" ON public."suspended_decks"
  USING ((user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid())));

ALTER POLICY "Authored teacher assignments delete" ON public."teacher_assignments"
  USING (((created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
   FROM (org_members om
     JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
  WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = teacher_assignments.organization_id) AND (rp.permission_key = 'assignment.delete'::text) AND (rp.scope = 'organization'::text))))));

ALTER POLICY "Authored teacher assignments insert" ON public."teacher_assignments"
  WITH CHECK (((created_by = (select auth.uid())) AND rls_caller_has_permission(organization_id, 'assignment.create'::text) AND (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id)))));

ALTER POLICY "Authored teacher assignments update" ON public."teacher_assignments"
  USING (((created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
   FROM (org_members om
     JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
  WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = teacher_assignments.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))))
  WITH CHECK (((created_by = (select auth.uid())) OR (EXISTS ( SELECT 1
   FROM (org_members om
     JOIN org_role_permissions rp ON ((rp.org_role_id = om.org_role_id)))
  WHERE ((om.user_id = (select auth.uid())) AND (om.organization_id = teacher_assignments.organization_id) AND (rp.permission_key = 'assignment.update'::text) AND (rp.scope = 'organization'::text))))));

ALTER POLICY "Visible teacher assignments" ON public."teacher_assignments"
  USING (((organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id))) AND ((created_by = (select auth.uid())) OR rls_caller_can_read_assignment_targets(id))));

ALTER POLICY "Own or same-org topics" ON public."topics"
  USING (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id)))))
  WITH CHECK (((created_by = (select auth.uid())) OR (organization_id IN ( SELECT c.organization_id
   FROM rls_caller_org_ids() c(organization_id)))));

ALTER POLICY "Own activity write" ON public."user_daily_activity"
  USING ((user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid())));

ALTER POLICY "Own or same-org daily activity read" ON public."user_daily_activity"
  USING (((user_id = (select auth.uid())) OR (user_id IN ( SELECT u.user_id
   FROM rls_caller_org_user_ids() u(user_id)))));

ALTER POLICY "Own feature overrides read" ON public."user_feature_overrides"
  USING ((user_id = (select auth.uid())));

ALTER POLICY "Own study settings" ON public."user_study_settings"
  USING ((user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid())));
