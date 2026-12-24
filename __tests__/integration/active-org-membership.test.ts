import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@studiq/server/types/database';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { createTestUser, seedViaApi, type TestUserFixture } from '#test/helpers/test-user';
import { cleanupOrganizationDeep, seedOrgMembership } from '#test/integration/helpers';
import { createNextRequest, requiredAt } from '#test/integration/test-utils';
import { POST as logoutPost } from '@/app/(backend)/api/v1/auth/logout/route';
import { GET as getMyOrgs } from '@/app/(backend)/api/v1/me/orgs/route';
import { POST as switchOrgPost } from '@/app/(backend)/api/v1/me/orgs/switch/route';
import { GET as getMyPermissions } from '@/app/(backend)/api/v1/me/permissions/route';
import { GET as getMyPlan } from '@/app/(backend)/api/v1/me/plan/route';

/**
 * #186 (SEC-03) — `active_org_id` is a client-controlled cookie. `withAuth()` may
 * only turn it into the tenant scope when the caller actually holds an
 * `org_members` row for that org, and logout must drop it.
 *
 * Every request runs through the real `withAuth()` → controller → service stack
 * with a real signed-in session (see `question-reports-api.test.ts`): the only
 * stub is the cookie store Next.js would provide from `next/headers`.
 *
 * #1711 extends the same suite to the second cookie: `active_scope=personal` is
 * a positive choice beside a cleared `active_org_id`, and it is a hint to the two
 * `/me/orgs` handlers only.
 */
const PASSWORD = 'ActOrg186!';
const BASE_URL = 'http://localhost';

interface Session {
  user: TestUserFixture;
  build: () => SupabaseClient<Database>;
}

/** `GET /api/v1/me/plan` body — the fields the assertions below read. */
interface MyPlanBody {
  data: {
    key: string;
    limits: { max_ai_tokens_per_month: number; max_decks: number };
    features: string[];
  };
}

/** `GET /api/v1/me/orgs` body — the fields the assertions below read. */
interface MyOrgsBody {
  data: {
    activeScope: 'org' | 'personal' | 'unset';
    orgs: Array<{ id: string; isActive: boolean }>;
  };
}

async function signIn(email: string, user: TestUserFixture): Promise<Session> {
  const jar = new Map<string, string>();
  const build = () =>
    createServerClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll: () => [...jar].map(([name, value]) => ({ name, value })),
          setAll: (cookiesToSet) => {
            for (const { name, value } of cookiesToSet) jar.set(name, value);
          },
        },
      },
    );

  const { error } = await build().auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`[setup] signIn failed for ${email}: ${error.message}`);

  return { user, build };
}

function actAs(session: Session) {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(session.build()));
}

describe('active_org_id membership gate (#186)', () => {
  const service = createSeedDb();
  const tag = `${Date.now()}`;

  let orgId: string;
  let member: Session;
  let seated: Session;
  let outsider: Session;
  let orgManager: Session;
  let outsiderManager: Session;
  let testUsers: TestUserFixture[] = [];

  beforeAll(async () => {
    const managerUser = await createTestUser({ role: 'manager', password: PASSWORD });
    const seeded = await seedViaApi(managerUser, { org: `active-org-186-${tag}` });
    orgId = seeded.orgId!;

    const { data: orgRows, error: orgError } = await service
      .from('organizations')
      .select('plan')
      .eq('id', orgId);
    if (orgError) throw new Error(`[setup] org plan lookup failed: ${orgError.message}`);
    const orgPlan = requiredAt(dbRows(orgRows), 0, 'launch-plan org').plan;
    if (orgPlan !== 'launch') {
      throw new Error(`[setup] expected a launch-plan org, got ${orgPlan}`);
    }

    // Give the org a non-default plan so the manager path cannot be confused with
    // the manager's personal `launch` plan (#181).
    const { error: planError } = await service
      .from('organizations')
      .update({ plan: 'hub' })
      .eq('id', orgId);
    if (planError) throw new Error(`[setup] failed to set org plan: ${planError.message}`);

    const { data: memberRole, error: roleError } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    if (roleError) throw new Error('[setup] member org role missing');

    const memberUser = await createTestUser({ role: 'student', password: PASSWORD });
    await seedOrgMembership({
      organizationId: orgId,
      userId: memberUser.id,
      orgRoleId: memberRole.id,
    });

    // Seated member (#270): an org-funded AI Pro licence makes the seat plan the
    // member's effective plan for features and limits, so `/me/plan` must serve
    // it too. Under D38 the seat grants its own keys; it is not intersected with
    // the Hub ceiling.
    const seatedUser = await createTestUser({ role: 'student', password: PASSWORD });
    await seedOrgMembership({
      organizationId: orgId,
      userId: seatedUser.id,
      orgRoleId: memberRole.id,
    });

    const { data: seatPool, error: poolError } = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_pro', total: 1 })
      .select('id')
      .single();
    if (poolError) {
      throw new Error(`[setup] failed to create seat pool: ${poolError.message}`);
    }

    const { error: assignmentError } = await service.from('org_seat_assignments').insert({
      organization_id: orgId,
      pool_id: seatPool.id,
      user_id: seatedUser.id,
    });
    if (assignmentError) {
      throw new Error(`[setup] failed to assign seat: ${assignmentError.message}`);
    }

    const outsiderUser = await createTestUser({ role: 'student', password: PASSWORD });
    // Managers have a personal `launch` plan, same as the default org plan, so an
    // outsider manager is the one that proves the forged cookie is rejected.
    const outsiderManagerUser = await createTestUser({ role: 'manager', password: PASSWORD });

    member = await signIn(memberUser.email, memberUser);
    seated = await signIn(seatedUser.email, seatedUser);
    outsider = await signIn(outsiderUser.email, outsiderUser);
    orgManager = await signIn(managerUser.email, managerUser);
    outsiderManager = await signIn(outsiderManagerUser.email, outsiderManagerUser);
    testUsers = [managerUser, memberUser, seatedUser, outsiderUser, outsiderManagerUser];
  });

  afterAll(async () => {
    if (orgId) await cleanupOrganizationDeep(orgId);
    for (const user of testUsers) {
      await service.auth.admin.deleteUser(user.id).catch(() => {});
    }
  });

  it('serves the personal plan to a student member (#181)', async () => {
    actAs(member);
    const res = await getMyPlan(
      createNextRequest(`${BASE_URL}/api/v1/me/plan`, { method: 'GET' }, { active_org_id: orgId }),
    );
    const body = await json<MyPlanBody>(res);

    expect(res.status).toBe(200);
    expect(body.data.key).toBe('free');
  });

  it('serves the seat plan to a seated student member (#270)', async () => {
    actAs(seated);
    const res = await getMyPlan(
      createNextRequest(`${BASE_URL}/api/v1/me/plan`, { method: 'GET' }, { active_org_id: orgId }),
    );
    const body = await json<MyPlanBody>(res);

    expect(res.status).toBe(200);
    // The seat plan is what `/me/plan` reports, even though `listActive` filters
    // a `seat_pool`-only plan out of the catalogue.
    expect(body.data.key).toBe('ai_pro');
    // `max(org hub 0, seat ai_pro 300000, personal free 0)`: the AI quota is the
    // licence's own; the org ladder carries none.
    expect(body.data.limits.max_ai_tokens_per_month).toBe(9_000_000);
    // `max(org hub 500, seat ai_pro absent→0, personal free 10)`.
    expect(body.data.limits.max_decks).toBe(500);
    // The learner profile over the Hub ceiling gives the baseline pair; the seat
    // adds its own `ai.chat` without the ceiling filtering it (D38).
    expect(body.data.features.toSorted()).toEqual(['ai.chat', 'flashcards', 'quiz']);
  });

  it('serves the org plan to the org manager', async () => {
    actAs(orgManager);
    const res = await getMyPlan(
      createNextRequest(`${BASE_URL}/api/v1/me/plan`, { method: 'GET' }, { active_org_id: orgId }),
    );
    const body = await json<MyPlanBody>(res);

    expect(res.status).toBe(200);
    expect(body.data.key).toBe('hub');
  });

  it('ignores a forged active_org_id cookie and falls back to the personal plan', async () => {
    actAs(outsider);
    const res = await getMyPlan(
      createNextRequest(`${BASE_URL}/api/v1/me/plan`, { method: 'GET' }, { active_org_id: orgId }),
    );
    const body = await json<MyPlanBody>(res);

    expect(res.status).toBe(200);
    expect(body.data.key).toBe('free');
  });

  it('ignores a forged active_org_id cookie for an outsider manager', async () => {
    actAs(outsiderManager);
    const res = await getMyPlan(
      createNextRequest(`${BASE_URL}/api/v1/me/plan`, { method: 'GET' }, { active_org_id: orgId }),
    );
    const body = await json<MyPlanBody>(res);

    // A manager holds no personal plan (ADR-0007) and no membership here, so
    // the forged org's `launch` is never reached and nothing resolves.
    expect(res.status).toBe(404);
    expect(body.data).toBeUndefined();
  });

  it('does not report the forged org as active in /me/orgs', async () => {
    actAs(outsider);
    const res = await getMyOrgs(
      createNextRequest(`${BASE_URL}/api/v1/me/orgs`, { method: 'GET' }, { active_org_id: orgId }),
    );
    const body = await json<MyOrgsBody>(res);

    expect(res.status).toBe(200);
    expect(body.data).toEqual({ activeScope: 'unset', orgs: [] });
  });

  it('reports the org as active for a real member', async () => {
    actAs(member);
    const res = await getMyOrgs(
      createNextRequest(`${BASE_URL}/api/v1/me/orgs`, { method: 'GET' }, { active_org_id: orgId }),
    );
    const body = await json<MyOrgsBody>(res);

    expect(res.status).toBe(200);
    expect(body.data.activeScope).toBe('org');
    expect(body.data.orgs).toEqual([expect.objectContaining({ id: orgId, isActive: true })]);
  });

  it('switches a member to the personal scope and clears the tenant cookie', async () => {
    actAs(member);
    const switchRes = await switchOrgPost(
      createNextRequest(
        `${BASE_URL}/api/v1/me/orgs/switch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: 'personal' }),
        },
        { active_org_id: orgId },
      ),
    );
    const switchBody = await json<{
      data: { scope: string; orgId: string | null; branding: unknown };
    }>(switchRes);
    const cookies = switchRes.headers.getSetCookie().join('\n');

    expect(switchRes.status).toBe(200);
    expect(switchBody.data).toEqual({ scope: 'personal', orgId: null, branding: null });
    expect(cookies).toContain('active_scope=personal');
    expect(cookies).toContain('active_org_id=;');

    // The browser now carries the pair the route wrote.
    const orgsRes = await getMyOrgs(
      createNextRequest(
        `${BASE_URL}/api/v1/me/orgs`,
        { method: 'GET' },
        { active_scope: 'personal' },
      ),
    );
    const orgsBody = await json<MyOrgsBody>(orgsRes);
    expect(orgsBody.data.activeScope).toBe('personal');
    expect(orgsBody.data.orgs).toEqual([expect.objectContaining({ id: orgId, isActive: false })]);

    const permissionsRes = await getMyPermissions(
      createNextRequest(
        `${BASE_URL}/api/v1/me/permissions`,
        { method: 'GET' },
        { active_scope: 'personal' },
      ),
    );
    const permissionsBody = await json<{ data: { orgId: string | null } }>(permissionsRes);
    expect(permissionsBody.data.orgId).toBeNull();
  });

  it('refuses a personal switch for a manager', async () => {
    actAs(orgManager);
    const res = await switchOrgPost(
      createNextRequest(
        `${BASE_URL}/api/v1/me/orgs/switch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: 'personal' }),
        },
        { active_org_id: orgId },
      ),
    );

    expect(res.status).toBe(403);
  });

  it('clears active_org_id on logout', async () => {
    actAs(member);
    const res = await logoutPost(
      createNextRequest(`${BASE_URL}/api/v1/auth/logout`, { method: 'POST' }),
    );
    const header = res.headers.get('set-cookie');

    expect(res.status).toBe(200);
    expect(header).toContain('active_org_id=;');
    expect(header).toContain('Expires=Thu, 01 Jan 1970');
    expect(header).not.toContain('Max-Age');
  });

  it('clears active_scope on logout', async () => {
    actAs(member);
    const res = await logoutPost(
      createNextRequest(`${BASE_URL}/api/v1/auth/logout`, { method: 'POST' }),
    );
    const cookies = res.headers.get('set-cookie') ?? '';

    expect(res.status).toBe(200);
    expect(cookies).toContain('active_scope=;');
  });
});
