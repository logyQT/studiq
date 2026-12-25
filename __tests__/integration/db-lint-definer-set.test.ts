/**
 * The gate excludes `authenticated_security_definer_function_executable`
 * because every one of its findings is a deliberate policy helper or an app RPC
 * that must bypass RLS. This test is the replacement pin: the set is exact, so
 * a new SECURITY DEFINER function callable by `authenticated` fails here.
 *
 * The gate runs against a fresh migrated schema in the `integration` job, and
 * that job exports `SUPABASE_DB_URL`. Locally, run it through
 * `bun run env:run -- bunx vitest run __tests__/integration/db-lint-definer-set.test.ts`.
 */
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

const PINNED = [
  'public.get_teacher_activity_feed(p_user_id uuid, p_organization_id uuid, p_limit integer)',
  'public.get_teacher_group_performance(p_user_id uuid, p_organization_id uuid, p_days integer)',
  'public.get_teacher_problematic_questions(p_user_id uuid, p_organization_id uuid, p_bank_id uuid, p_personal_only boolean)',
  'public.get_teacher_quiz_stats(p_organization_id uuid)',
  'public.get_teacher_stats(p_flashcard_ids uuid[], p_user_id uuid, p_deck_id uuid, p_organization_id uuid)',
  'public.org_report_recipient(p_organization_id uuid)',
  'public.rls_caller_answered_question(p_question_id uuid)',
  'public.rls_caller_can_assign_org_role(p_role_id uuid)',
  'public.rls_caller_can_read_assignment_items(p_assignment_id uuid)',
  'public.rls_caller_can_read_assignment_targets(p_assignment_id uuid)',
  'public.rls_caller_covers_permission(p_organization_id uuid, p_permission text, p_scope text)',
  'public.rls_caller_has_group_permission(p_group_id uuid, p_permission text)',
  'public.rls_caller_has_permission(p_organization_id uuid, p_permission text)',
  'public.rls_caller_is_sealed_item(p_question_id uuid)',
  'public.rls_caller_may_assign_org_role(p_role_id uuid)',
  'public.rls_caller_may_set_role_permission(p_org_role_id uuid, p_permission_key text, p_scope text)',
  'public.rls_caller_org_ids()',
  'public.rls_caller_org_user_ids()',
  'public.rls_caller_staff_learner_ids()',
  'public.set_account_type_self(p_type text, p_mode text)',
] as const;

const databaseUrl = process.env.SUPABASE_DB_URL;

describe.skipIf(!databaseUrl)('SECURITY DEFINER functions callable by authenticated', () => {
  it('is exactly the reviewed set', async () => {
    const sql = postgres(databaseUrl!, { max: 1 });
    try {
      const rows = await sql<{ signature: string }[]>`
        select n.nspname || '.' || p.proname || '(' ||
               pg_get_function_identity_arguments(p.oid) || ')' as signature
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where p.prosecdef
          and has_function_privilege('authenticated', p.oid, 'EXECUTE')
          and n.nspname in ('public', 'private')
      `;

      expect(new Set(rows.map((row) => row.signature))).toEqual(new Set(PINNED));
    } finally {
      await sql.end();
    }
  });
});
