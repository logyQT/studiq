import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';

// Regression tests for issue #191: the `anon` role (public key shipped to every
// browser) could read AND write most public tables through PostgREST without a
// login. Only the public pricing data may be visible to an unauthenticated caller.

// `entitlement_catalog` joined the public set in phase 4a: `PlanInfo.seatEligible`
// embeds it from `plan_entitlements` on every plan read. `entitlement_flags`
// joined in #1484: the public plan list drops a kill-switched surface key, so the
// anonymous read needs the flag truth.
const PUBLIC_TABLES = [
  'entitlement_catalog',
  'entitlement_flags',
  'plan_entitlements',
  'plan_limits',
  'subscription_plans',
];

/** The eleven-plan matrix owned by `20261128090000_ai_seat_licences.sql`. */
const MATRIX_PLAN_KEYS = [
  'free',
  'plus',
  'pro',
  'max',
  'launch',
  'team',
  'hub',
  'campus',
  'ai_lite',
  'ai_pro',
  'ai_max',
];

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const anon = createClient(url, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

describe('anon role grants (#191)', () => {
  it('exposes only the public pricing tables in the anon OpenAPI schema', async () => {
    const res = await fetch(`${url}/rest/v1/`, { headers: { apikey: anonKey } });
    const spec = asJson<{ paths: Record<string, unknown> }>(await res.json());
    const tables = Object.keys(spec.paths)
      .filter((p) => p !== '/' && !p.startsWith('/rpc/'))
      .map((p) => p.slice(1))
      .toSorted();
    expect(tables).toEqual(PUBLIC_TABLES);
  });

  it.each(PUBLIC_TABLES)('anon can still read %s (public pricing page)', async (table) => {
    const { error } = await anon.from(table).select('*').limit(1);
    expect(error).toBeNull();
  });

  // A grant without a policy is a half-state: the embed stops raising 42501 but
  // returns nothing, so the anonymous plan payload reports `seatEligible: false`
  // for every plan while a signed-in caller sees the catalog's own flags.
  it('anon reads entitlement_catalog rows, not just the privilege', async () => {
    const { data, error } = await anon.from('entitlement_catalog').select('key, seat_eligible');
    expect(error).toBeNull();
    expect((data ?? []).length, 'the anonymous catalog payload is not empty').toBeGreaterThan(0);
  });

  // Same half-state as the catalog: without a policy the grant raises nothing
  // but returns no rows, so the anonymous pricing list would fail closed on
  // every surface key and silently stop selling them (#1484).
  it('anon reads entitlement_flags rows, not just the privilege', async () => {
    const { data, error } = await anon.from('entitlement_flags').select('key, is_enabled');
    expect(error).toBeNull();
    expect((data ?? []).length, 'the anonymous flag payload is not empty').toBeGreaterThan(0);
  });

  // #1511: the three AI licence plans are `public`, so an anonymous client
  // reads them with the rest of the price list — a price list, not a secret. No
  // anonymous surface sells a licence: `/pricing` and `getByKey` filter to the
  // `individual` channel. The matrix keys are asserted by name, not by count:
  // another suite's temporary active plan may be visible here while it runs.
  it('anon reads the eleven public plans, including the seat licences, and no unlisted row', async () => {
    const { data, error } = await anon
      .from('subscription_plans')
      .select('key, visibility, is_active')
      .order('key');

    expect(error).toBeNull();
    const rows: Array<{ key: string; visibility: string; is_active: boolean }> = data ?? [];
    expect(rows.map((row) => row.key)).toEqual(expect.arrayContaining(MATRIX_PLAN_KEYS));
    expect(rows.filter((row) => row.visibility !== 'public')).toEqual([]);
  });

  it.each([
    'question_banks',
    'quizzes',
    'teacher_assignments',
    'groups',
    'group_members',
    'org_roles',
    'org_role_permissions',
    'user_daily_activity',
    'profiles',
    'invitations',
    'payments',
  ])('anon cannot read %s', async (table) => {
    const { data, error } = await anon.from(table).select('*').limit(1);
    expect(error?.code).toBe('42501');
    expect(data).toBeNull();
  });

  it('anon cannot insert into question_banks', async () => {
    const { error } = await anon.from('question_banks').insert({
      organization_id: '00000000-0000-4000-8000-00000000000e',
      created_by: '00000000-0000-4000-8001-000000000008',
      name: 'ANON-WRITE-TEST',
    });
    expect(error?.code).toBe('42501');
  });

  // #191 also covered Postgres FUNCTIONS: Supabase grants EXECUTE on new public
  // functions to PUBLIC, so the SECURITY DEFINER RPCs were callable with the
  // public anon key even after the table grants were revoked.
  it.each([
    ['admin_platform_stats', {}],
    ['admin_daily_stats', { p_days: 30 }],
    [
      'get_teacher_stats',
      {
        p_flashcard_ids: [] as string[],
        p_user_id: '00000000-0000-4000-8001-000000000003',
      },
    ],
    [
      'get_teacher_group_performance',
      {
        p_user_id: '00000000-0000-4000-8001-000000000003',
        p_organization_id: '00000000-0000-4000-8000-000000000001',
      },
    ],
    [
      'get_teacher_activity_feed',
      {
        p_user_id: '00000000-0000-4000-8001-000000000003',
        p_organization_id: '00000000-0000-4000-8000-000000000001',
      },
    ],
    ['get_teacher_quiz_stats', { p_organization_id: '00000000-0000-4000-8000-000000000001' }],
    [
      'get_accessible_questions',
      {
        p_user_id: '00000000-0000-4000-8001-000000000003',
        p_org_id: null,
        p_scope: 'any',
        p_question_id: null,
        p_bank_ids: null,
        p_topic_ids: null,
        p_type: null,
      },
    ],
    [
      'get_student_insights',
      {
        p_user_id: '00000000-0000-4000-8001-000000000005',
        p_days: 30,
      },
    ],
    [
      'change_org_plan',
      {
        p_org_id: '00000000-0000-4000-8000-00000000000e',
        p_plan: 'launch',
      },
    ],
    // Accepts an invitation as an arbitrary user id; only the service role
    // issues it, so a signed-in caller must not be able to.
    [
      'accept_org_invitation',
      {
        p_token: 'anon-grants-probe',
        p_user_id: '00000000-0000-4000-8001-000000000003',
      },
    ],
    // Names its own owner and writes graded rows; the app's student client is
    // the only legitimate caller (#1064).
    [
      'submit_quiz_attempt',
      {
        p_attempt_id: '00000000-0000-4000-8000-000000000000',
        p_user_id: '00000000-0000-4000-8001-000000000005',
        p_score: 0,
        p_answers: [],
      },
    ],
    // Role-authority helpers (#191 B1-B5) are internal; only the rls_caller_*
    // wrappers may be executed by `authenticated`.
    [
      'can_assign_org_role',
      {
        p_actor: '00000000-0000-4000-8001-000000000009',
        p_role_id: '00000000-0000-4000-8000-00000000000e',
      },
    ],
    // 2b-5: the actor-parameterized capability twins are internal too — only
    // the rls_caller_* wrappers may be executed by `authenticated`.
    [
      'has_permission',
      {
        p_actor: '00000000-0000-4000-8001-000000000009',
        p_organization_id: '00000000-0000-4000-8000-00000000000e',
        p_permission: 'org.invitation.manage',
      },
    ],
    [
      'has_group_permission',
      {
        p_actor: '00000000-0000-4000-8001-000000000009',
        p_group_id: '00000000-0000-4000-8000-00000000000f',
        p_permission: 'group.invite',
      },
    ],
  ])('anon cannot execute the %s RPC', async (fn, args) => {
    const response = await anon.rpc(fn, args);
    expect(response.error?.code).toBe('42501');
    expect(response.data).toBeNull();
  });
});
