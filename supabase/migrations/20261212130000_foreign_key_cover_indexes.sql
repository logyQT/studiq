-- ==========================================================
-- Cover every foreign key the Supabase advisor reports as
-- `unindexed_foreign_keys`.
--
-- The advisor looks for an index whose leading columns match the FK's own
-- column list in the same order. Each index below repeats the constraint's
-- column order, so the constraint's own lookups use it: a delete or update on
-- the parent row needs exactly that scan, and a child-side join on the key
-- gets it for free. `plan_entitlements` has two FKs on `entitlement_key`, so
-- one index covers both.
-- ==========================================================

CREATE INDEX ai_token_reservations_organization_id_idx
  ON public.ai_token_reservations (organization_id);

CREATE INDEX assignment_answer_images_question_id_idx
  ON public.assignment_answer_images (question_id);

CREATE INDEX assignment_questions_question_id_idx
  ON public.assignment_questions (question_id);

CREATE INDEX billing_subscriptions_billing_customer_org_livemode_idx
  ON public.billing_subscriptions (billing_customer_id, organization_id, livemode);

CREATE INDEX billing_subscriptions_billing_customer_user_livemode_idx
  ON public.billing_subscriptions (billing_customer_id, user_id, livemode);

CREATE INDEX billing_subscriptions_purchaser_user_id_idx
  ON public.billing_subscriptions (purchaser_user_id);

CREATE INDEX entitlement_catalog_quota_limit_key_idx
  ON public.entitlement_catalog (quota_limit_key);

CREATE INDEX flashcard_review_state_flashcard_id_idx
  ON public.flashcard_review_state (flashcard_id);

CREATE INDEX groups_created_by_idx
  ON public.groups (created_by);

CREATE INDEX invitations_inviter_id_idx
  ON public.invitations (inviter_id);

CREATE INDEX invitations_organization_id_idx
  ON public.invitations (organization_id);

CREATE INDEX invitations_target_org_role_id_idx
  ON public.invitations (target_org_role_id);

CREATE INDEX notifications_organization_id_idx
  ON public.notifications (organization_id);

CREATE INDEX org_members_org_role_id_idx
  ON public.org_members (org_role_id);

CREATE INDEX org_role_permissions_permission_key_idx
  ON public.org_role_permissions (permission_key);

CREATE INDEX org_seat_assignments_pool_id_idx
  ON public.org_seat_assignments (pool_id);

CREATE INDEX org_seat_assignments_user_id_idx
  ON public.org_seat_assignments (user_id);

CREATE INDEX org_seat_pools_plan_key_idx
  ON public.org_seat_pools (plan_key);

CREATE INDEX organizations_plan_idx
  ON public.organizations (plan);

CREATE INDEX plan_assignments_organization_id_idx
  ON public.plan_assignments (organization_id);

CREATE INDEX plan_entitlements_entitlement_key_idx
  ON public.plan_entitlements (entitlement_key);

CREATE INDEX plan_limits_limit_key_idx
  ON public.plan_limits (limit_key);

CREATE INDEX profiles_personal_plan_key_idx
  ON public.profiles (personal_plan_key);

CREATE INDEX question_report_messages_sender_id_idx
  ON public.question_report_messages (sender_id);

CREATE INDEX question_reports_organization_id_idx
  ON public.question_reports (organization_id);

CREATE INDEX question_reports_resolved_by_idx
  ON public.question_reports (resolved_by);

CREATE INDEX quiz_attempt_questions_question_id_idx
  ON public.quiz_attempt_questions (question_id);

CREATE INDEX quiz_questions_question_id_idx
  ON public.quiz_questions (question_id);

CREATE INDEX quizzes_created_by_idx
  ON public.quizzes (created_by);

CREATE INDEX setup_finalizations_organization_id_idx
  ON public.setup_finalizations (organization_id);

CREATE INDEX suspended_cards_flashcard_id_idx
  ON public.suspended_cards (flashcard_id);

CREATE INDEX suspended_decks_deck_id_idx
  ON public.suspended_decks (deck_id);

CREATE INDEX teacher_assignments_created_by_idx
  ON public.teacher_assignments (created_by);

CREATE INDEX teacher_assignments_quiz_id_idx
  ON public.teacher_assignments (quiz_id);

CREATE INDEX user_feature_overrides_created_by_idx
  ON public.user_feature_overrides (created_by);

CREATE INDEX user_feature_overrides_feature_key_idx
  ON public.user_feature_overrides (feature_key);
