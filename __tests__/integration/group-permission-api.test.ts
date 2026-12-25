import { randomUUID } from 'node:crypto';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import type { RequestContext } from '@studiq/authz';
import { groupController } from '@studiq/server/controllers/group.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import { createServerClient } from '@supabase/ssr';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@studiq/server/types/database';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asJson } from '#test/helpers/json';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  seedGroupMembership,
  seedOrganization,
  seedOrgMembership,
} from '#test/integration/helpers';
import {
  createNextRequest,
  createNextRequestWithParams,
  createTypedServiceClient,
} from '#test/integration/test-utils';
import { GET as getOrganization } from '@/app/(backend)/api/v1/organization/[id]/route';
import { GET as getPermissions } from '@/app/(backend)/api/v1/me/permissions/route';
import { POST as switchPost } from '@/app/(backend)/api/v1/me/orgs/switch/route';

/**
 * ADR-0015 §4.3/§7: the group route asks `group.*` for ONE group.
 *
 * The RLS twin lives in `group-permission-rls.test.ts`; this file is the API
 * half, run through the real `withAuth` + controller + service with real
 * signed-in sessions, so the context (permission scopes and `groupRoles`) is
 * the one `withAuth` actually builds. The only stub is the cookie store Next.js
 * provides from `next/headers`.
 */

const PASSWORD = 'GroupPermApi!';
const ACTIVE_ORG_COOKIE = 'active_org_id';

interface Session {
  build: () => SupabaseClient<Database>;
}

async function signIn(email: string): Promise<Session> {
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
  return { build };
}

/** Runs one request through the real `withAuth`, returning status and parsed body. */
async function call(
  session: Session,
  orgId: string | null,
  handler: Parameters<typeof withAuth>[1],
): Promise<{ status: number; body: unknown }> {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(session.build()));
  const res = await withAuth(
    createNextRequest(
      'http://localhost/api/v1/organization/groups',
      { method: 'GET' },
      orgId ? { [ACTIVE_ORG_COOKIE]: orgId } : undefined,
    ),
    handler,
  );
  const body: unknown = await res.json();
  return { status: res.status, body };
}

// The route layer parses each body before it calls `withAuth`, so the cases drive
// the controller with the parsed value the route hands over — the same bodies the
// four route files read, not the request itself.
const updateGroup = (id: string, name: string) => async (ctx: RequestContext) =>
  toNextResponse(await groupController.updateGroup(ctx, id, { name }));

const listGroups = async (ctx: RequestContext) =>
  toNextResponse(await groupController.listGroups(ctx));

const getGroupMembers = (id: string) => async (ctx: RequestContext) =>
  toNextResponse(await groupController.getGroupMembers(ctx, id));

const setGroupMembers = (id: string) => async (ctx: RequestContext) =>
  toNextResponse(await groupController.setGroupMembers(ctx, id, { members: [] }));

const setRoster =
  (id: string, members: { userId: string; role: 'teacher' | 'member' }[]) =>
  async (ctx: RequestContext) =>
    toNextResponse(await groupController.setGroupMembers(ctx, id, { members }));

const createGroup = (name: string) => async (ctx: RequestContext) =>
  toNextResponse(await groupController.createGroup(ctx, { name }));

const deleteGroup = (id: string) => async (ctx: RequestContext) =>
  toNextResponse(await groupController.deleteGroup(ctx, id));

/**
 * The real switch route: it answers the canonical id and writes it into the
 * `active_org_id` cookie. The request carries `cookieOrgId`, which is the state
 * a legacy (hand-set or pre-fix) cookie leaves behind.
 */
async function postSwitch(
  session: Session,
  bodyOrgId: string,
  cookieOrgId: string,
): Promise<{ status: number; body: unknown; setCookie: string | null }> {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(session.build()));
  const res = await switchPost(
    createNextRequest(
      'http://localhost/api/v1/me/orgs/switch',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgId: bodyOrgId }),
      },
      { [ACTIVE_ORG_COOKIE]: cookieOrgId },
    ),
  );
  const body: unknown = await res.json();
  return { status: res.status, body, setCookie: res.headers.get('set-cookie') };
}

/** `GET /api/v1/organization/<id>` through the real withAuth + route guard. */
async function getOrganizationById(
  session: Session,
  orgId: string,
  cookieOrgId: string,
): Promise<{ status: number; body: unknown }> {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(session.build()));
  const { request, params } = createNextRequestWithParams(
    `http://localhost/api/v1/organization/${orgId}`,
    { id: orgId },
    { method: 'GET' },
    { [ACTIVE_ORG_COOKIE]: cookieOrgId },
  );
  const res = await getOrganization(request, { params });
  const body: unknown = await res.json();
  return { status: res.status, body };
}

function isCreatedRow(value: unknown): value is { id: string; name: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'name' in value &&
    typeof value.name === 'string'
  );
}

function isListRow(value: unknown): value is { id: string; manageVia: string | null } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'manageVia' in value &&
    (value.manageVia === 'group.manage' ||
      value.manageVia === 'group.member.manage' ||
      value.manageVia === null)
  );
}

function isRosterRow(value: unknown): value is { userId: string; role: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'userId' in value &&
    typeof value.userId === 'string' &&
    'role' in value &&
    typeof value.role === 'string'
  );
}

/** The rows the members read answered, or null when the body is not a roster. */
function rosterRows(body: unknown): { userId: string; role: string }[] | null {
  if (typeof body !== 'object' || body === null || !('data' in body)) return null;
  const { data } = body;
  if (!Array.isArray(data)) return null;
  const rows: { userId: string; role: string }[] = [];
  for (const row of data) {
    if (isRosterRow(row)) rows.push(row);
  }
  return rows;
}

/** The `manageVia` answer the list route renders for one group. */
function manageVia(body: unknown, groupId: string): string | null | undefined {
  if (typeof body !== 'object' || body === null || !('data' in body)) return undefined;
  const { data } = body;
  if (!Array.isArray(data)) return undefined;
  for (const row of data) {
    if (isListRow(row) && row.id === groupId) return row.manageVia;
  }
  return undefined;
}

describe('group routes authorize on group permissions', () => {
  const service = createSeedDb();
  const tag = `${Date.now()}`;

  let orgId: string;
  let foreignOrgId: string;
  let groupScopedRoleId: string;
  /** `group.read` at `own` and nothing else: the role a custom preset can be. */
  let ownReadRoleId: string;
  let ownReadSession: Session;
  let rosterOnlySession: Session;
  /** `group.member.manage` at `group` and nothing else: no way to list a class. */
  let rosterOnlySessionNoRead: Session;
  let rosterOnlyTeacherNoRead: TestUserFixture;
  let groupAId: string;
  let groupBId: string;
  /** The org's own plan resolved `max_groups` for the fixture org. */
  let groupsAtLimit = false;

  let teacher: TestUserFixture;
  let ownRead: TestUserFixture;
  let rosterOnlyTeacher: TestUserFixture;
  let member: TestUserFixture;
  let admin: TestUserFixture;
  let outsider: TestUserFixture;
  let teacherSession: Session;
  let memberSession: Session;
  let adminSession: Session;
  let outsiderSession: Session;

  async function groupRole(organizationId: string, name: string): Promise<string> {
    const { data: role, error } = await service
      .from('org_roles')
      .insert({
        organization_id: organizationId,
        name,
        display_name: name,
        description: null,
        is_system: false,
      })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] role ${name}: ${error.message}`);

    const { error: permissionError } = await service.from('org_role_permissions').insert(
      ['group.read', 'group.manage', 'group.member.manage'].map((key) => ({
        org_role_id: role.id,
        permission_key: key,
        scope: 'group',
      })),
    );
    if (permissionError) throw new Error(`[setup] permissions ${name}: ${permissionError.message}`);
    return role.id;
  }

  async function roleWith(
    organizationId: string,
    name: string,
    permissions: { key: string; scope: 'own' | 'group' | 'organization' }[],
  ): Promise<string> {
    const { data: role, error } = await service
      .from('org_roles')
      .insert({ organization_id: organizationId, name, display_name: name, is_system: false })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] role ${name}: ${error.message}`);

    const { error: permissionError } = await service.from('org_role_permissions').insert(
      permissions.map(({ key, scope }) => ({
        org_role_id: role.id,
        permission_key: key,
        scope,
      })),
    );
    if (permissionError) throw new Error(`[setup] permissions ${name}: ${permissionError.message}`);
    return role.id;
  }

  async function createGroupRow(
    organizationId: string,
    name: string,
    createdBy?: string,
  ): Promise<string> {
    const { data, error } = await service
      .from('groups')
      .insert({
        organization_id: organizationId,
        name: `${name}-${tag}`,
        ...(createdBy ? { created_by: createdBy } : {}),
      })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] group ${name}: ${error.message}`);
    return data.id;
  }

  beforeAll(async () => {
    const org = await seedOrganization(`group-perm-api-${tag}`);
    orgId = org.org.id;
    const foreignOrg = await seedOrganization(`group-perm-api-foreign-${tag}`);
    foreignOrgId = foreignOrg.org.id;

    groupScopedRoleId = await groupRole(orgId, `group-scope-api-${tag}`);
    ownReadRoleId = await roleWith(orgId, `own-read-api-${tag}`, [
      { key: 'group.read', scope: 'own' },
    ]);
    const rosterOnlyRoleId = await roleWith(orgId, `roster-only-api-${tag}`, [
      { key: 'group.read', scope: 'group' },
      { key: 'group.member.manage', scope: 'group' },
    ]);
    groupAId = await createGroupRow(orgId, 'A');
    groupBId = await createGroupRow(orgId, 'B');

    // `POST /organization/groups` checks the org's `max_groups` limit AFTER the
    // permission gate, so a refusal on the permission path can only be observed
    // while the org is under it: the fresh org carries its default class plus
    // these two, which fills a `launch` org's three. Raise the ceiling for the
    // fixture only, exactly as an admin would on a bigger plan.
    const { count } = await service
      .from('groups')
      .select('*', { count: 'exact', head: true })
      .eq('organization_id', orgId);
    const { data: planRow } = await service
      .from('organizations')
      .select('plan')
      .eq('id', orgId)
      .single();
    const { data: limitRow } = await service
      .from('plan_limits')
      .select('limit_value')
      .eq('plan_key', planRow?.plan ?? '')
      .eq('limit_key', 'max_groups')
      .maybeSingle();
    const limit = limitRow?.limit_value ?? 0;
    if (limit !== -1 && (count ?? 0) >= limit) {
      const { error: raiseError } = await service
        .from('organizations')
        .update({ plan: 'hub' })
        .eq('id', orgId);
      if (raiseError) throw new Error(`[setup] plan: ${raiseError.message}`);
    }

    const { count: afterCount } = await service
      .from('groups')
      .select('*', { count: 'exact', head: true })
      .eq('organization_id', orgId);
    groupsAtLimit = (afterCount ?? 0) >= 20;

    teacher = await createTestUser({ role: 'educator', password: PASSWORD });
    member = await createTestUser({ role: 'student', password: PASSWORD });
    admin = await createTestUser({ role: 'manager', password: PASSWORD });
    outsider = await createTestUser({ role: 'educator', password: PASSWORD });

    await seedOrgMembership({
      organizationId: orgId,
      userId: teacher.id,
      orgRoleId: groupScopedRoleId,
    });
    await seedOrgMembership({
      organizationId: orgId,
      userId: member.id,
      orgRoleId: groupScopedRoleId,
    });
    // The seeded Admin system role: every group key at organization scope.
    await seedOrgMembership({
      organizationId: orgId,
      userId: admin.id,
      orgRoleId: org.adminRoleId,
    });
    await seedOrgMembership({
      organizationId: foreignOrgId,
      userId: outsider.id,
      orgRoleId: foreignOrg.memberRoleId,
    });

    await seedGroupMembership({ groupId: groupAId, userId: teacher.id, role: 'teacher' });
    await seedGroupMembership({ groupId: groupAId, userId: member.id, role: 'member' });

    ownRead = await createTestUser({ role: 'educator', password: PASSWORD });
    rosterOnlyTeacher = await createTestUser({ role: 'educator', password: PASSWORD });
    await seedOrgMembership({
      organizationId: orgId,
      userId: ownRead.id,
      orgRoleId: ownReadRoleId,
    });
    await seedOrgMembership({
      organizationId: orgId,
      userId: rosterOnlyTeacher.id,
      orgRoleId: rosterOnlyRoleId,
    });
    await seedGroupMembership({ groupId: groupBId, userId: rosterOnlyTeacher.id, role: 'teacher' });

    const rosterNoReadRoleId = await roleWith(orgId, `roster-only-noread-api-${tag}`, [
      { key: 'group.member.manage', scope: 'group' },
    ]);
    rosterOnlyTeacherNoRead = await createTestUser({ role: 'educator', password: PASSWORD });
    await seedOrgMembership({
      organizationId: orgId,
      userId: rosterOnlyTeacherNoRead.id,
      orgRoleId: rosterNoReadRoleId,
    });
    await seedGroupMembership({
      groupId: groupBId,
      userId: rosterOnlyTeacherNoRead.id,
      role: 'teacher',
    });

    rosterOnlySessionNoRead = await signIn(rosterOnlyTeacherNoRead.email);
    ownReadSession = await signIn(ownRead.email);
    rosterOnlySession = await signIn(rosterOnlyTeacher.email);
    teacherSession = await signIn(teacher.email);
    memberSession = await signIn(member.email);
    adminSession = await signIn(admin.email);
    outsiderSession = await signIn(outsider.email);
  });

  afterAll(async () => {
    if (orgId) await cleanupOrganizationDeep(orgId).catch(() => {});
    if (foreignOrgId) await cleanupOrganizationDeep(foreignOrgId).catch(() => {});
  });

  it('lets a teacher of the group rename it', async () => {
    const { status } = await call(teacherSession, orgId, updateGroup(groupAId, 'taught-edit'));

    expect(status).toBe(200);
  });

  it('refuses the same teacher on another group of the org', async () => {
    const { status, body } = await call(teacherSession, orgId, updateGroup(groupBId, 'stolen'));

    expect(status).toBe(403);
    expect(body).toMatchObject({ success: false, error: 'FORBIDDEN' });
  });

  it('refuses a member of the group', async () => {
    const { status } = await call(memberSession, orgId, updateGroup(groupAId, 'member-edit'));

    expect(status).toBe(403);
  });

  it('lets an Admin-role holder write any group in the org', async () => {
    const { status } = await call(adminSession, orgId, updateGroup(groupBId, 'admin-edit'));

    expect(status).toBe(200);
  });

  it('refuses a caller from another org', async () => {
    const { status } = await call(outsiderSession, orgId, updateGroup(groupAId, 'cross-org'));

    expect(status, 'no org_members row in the group org, no authority').toBe(403);
  });

  it('lists the org groups with manageVia following the same rule', async () => {
    const { status, body } = await call(teacherSession, orgId, listGroups);

    expect(status).toBe(200);
    expect(manageVia(body, groupAId), 'the group it teaches').toBe('group.manage');
    expect(manageVia(body, groupBId), 'a group it does not teach').toBeNull();
  });

  it('lets a group-scope Teacher create a class, and lists it as theirs', async () => {
    // The 2b-2 decision (§4.3 scopes, §10 classes): a Teacher starts their own
    // class. A 429 here would be the plan limit, which runs after the permission
    // gate and would mask a missing gate, so the fixture org must be under it.
    expect(groupsAtLimit, 'the fixture org is under max_groups').toBe(false);

    const name = `teacher-made-${tag}`;
    const { status, body } = await call(teacherSession, orgId, createGroup(name));

    expect(status).toBe(201);
    if (
      typeof body !== 'object' ||
      body === null ||
      !('data' in body) ||
      !isCreatedRow(body.data)
    ) {
      throw new Error(`${name} returned no created row: ${JSON.stringify(body)}`);
    }
    const created = body.data;
    expect(created.name, 'the create returns its own row').toBe(name);

    const { data: stored } = await service
      .from('groups')
      .select('id, created_by')
      .eq('organization_id', orgId)
      .eq('name', name)
      .maybeSingle();
    expect(stored?.created_by, 'the caller is the class’s creator').toBe(teacher.id);

    // The creator is enrolled as the class's teacher by the create itself (§10),
    // so the class it just made is one it can manage: `manageVia` is the key its
    // rows carry, and the delete it needs to clean up is admitted.
    const { data: roster } = await service
      .from('group_members')
      .select('role')
      .eq('group_id', created.id)
      .eq('user_id', teacher.id);
    expect(roster, 'the creator is on the class’s roster as its teacher').toEqual([
      { role: 'teacher' },
    ]);

    const { body: listBody } = await call(teacherSession, orgId, listGroups);
    expect(manageVia(listBody, created.id), 'the creator manages its class').toBe('group.manage');

    const { status: deleteStatus } = await call(teacherSession, orgId, (ctx) =>
      toNextResponse(groupController.deleteGroup(ctx, created.id)),
    );
    expect(deleteStatus, 'the creator can delete the class it made').toBe(200);
  });

  it('refuses group creation to a role holding only the roster key', async () => {
    // `group.member.manage` (and `group.read`) without `group.manage`: a new class
    // has no roster to manage, and the create gate asks for `group.manage`.
    const name = `roster-made-${tag}`;
    const { status, body } = await call(rosterOnlySession, orgId, createGroup(name));

    expect(status).toBe(403);
    expect(body).toMatchObject({ success: false, error: 'FORBIDDEN' });

    const { data: stored } = await service
      .from('groups')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', name);
    expect(stored, 'the refused row does not exist').toEqual([]);
  });

  it('does not refuse an Admin-role holder whose role carries group.manage at the org', async () => {
    // The seeded plan allows a handful of classes, so a fresh fixture org can
    // already be at its `max_groups` limit — a 429 would prove nothing about the
    // permission. A refusal must be the permission's 403, never the limit's 429.
    const { status } = await call(adminSession, orgId, createGroup(`admin-made-${tag}`));

    expect(status, 'an Admin-role holder is never refused by the permission gate').not.toBe(403);
  });

  it('gives a group.read-at-own role only the classes it created, not a 403', async () => {
    const created = await createGroupRow(orgId, 'own-read', ownRead.id);

    const { status, body } = await call(ownReadSession, orgId, listGroups);

    expect(status).toBe(200);
    // Listing it is `own`; editing it would need `group.manage`, which the role
    // does not hold, so the row must not offer the edit pair.
    expect(manageVia(body, created), 'own is created_by (§4.3)').toBeNull();
    expect(manageVia(body, groupAId), 'a class it did not create').toBeUndefined();
  });

  it('offers the members action, and only that, to a roster-only manager', async () => {
    const { status, body } = await call(rosterOnlySession, orgId, listGroups);

    expect(status).toBe(200);
    // `PUT /groups/:id` checks `group.manage`, so offering it would be a 403.
    expect(manageVia(body, groupBId), 'teaches it, holds group.member.manage only').toBe(
      'group.member.manage',
    );
    expect(manageVia(body, groupAId), 'does not teach it').toBeNull();
  });

  // #1767: the roster replace used to delete every row before it inserted the
  // new set, which removed the caller's own `teacher` row — the only authority a
  // group-scoped `group.member.manage` holder has — so a non-empty save got 403.
  it('lets a roster-only manager save a non-empty roster that keeps their own row', async () => {
    const list = await call(rosterOnlySession, orgId, listGroups);
    expect(list.status).toBe(200);
    expect(manageVia(list.body, groupBId), 'the list offers the save it admits').toBe(
      'group.member.manage',
    );

    const saved = await call(
      rosterOnlySession,
      orgId,
      setRoster(groupBId, [
        { userId: rosterOnlyTeacher.id, role: 'teacher' },
        { userId: member.id, role: 'member' },
      ]),
    );
    expect(saved.status, 'a non-empty save is admitted').toBe(200);

    const read = await call(rosterOnlySession, orgId, getGroupMembers(groupBId));
    expect(read.status).toBe(200);
    expect(rosterRows(read.body)).toEqual(
      expect.arrayContaining([
        { userId: rosterOnlyTeacher.id, role: 'teacher' },
        { userId: member.id, role: 'member' },
      ]),
    );
  });

  const rosterB = () =>
    service.from('group_members').select('user_id, role').eq('group_id', groupBId).order('user_id');

  it('refuses a save that demotes or removes the caller, and changes nothing (#1773)', async () => {
    const before = await rosterB();

    for (const members of [[{ userId: rosterOnlyTeacher.id, role: 'member' as const }], []]) {
      const refused = await call(rosterOnlySession, orgId, setRoster(groupBId, members));
      expect(refused.status).toBe(403);
    }

    expect((await rosterB()).data).toEqual(before.data);
  });

  it('refuses a roster save without group.member.manage and leaves the rows untouched', async () => {
    const before = await service
      .from('group_members')
      .select('user_id, role')
      .eq('group_id', groupBId)
      .order('user_id');

    const refused = await call(
      memberSession,
      orgId,
      setRoster(groupBId, [{ userId: member.id, role: 'teacher' }]),
    );
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ success: false, error: 'FORBIDDEN' });

    const after = await service
      .from('group_members')
      .select('user_id, role')
      .eq('group_id', groupBId)
      .order('user_id');
    expect(after.data, 'the refused write changed nothing').toEqual(before.data);
  });

  it('leaves the previous roster intact when the save cannot be written', async () => {
    const before = await service
      .from('group_members')
      .select('user_id, role')
      .eq('group_id', groupBId)
      .order('user_id');

    // An unknown user id has no membership in the organization, so the roster
    // policy refuses the insert (#1847). The neighbour the save would have removed must still be there:
    // the rows are inserted before any are deleted.
    const refused = await call(
      rosterOnlySession,
      orgId,
      setRoster(groupBId, [
        { userId: rosterOnlyTeacher.id, role: 'teacher' },
        { userId: randomUUID(), role: 'member' },
      ]),
    );
    expect(refused.status).toBe(403);

    const after = await service
      .from('group_members')
      .select('user_id, role')
      .eq('group_id', groupBId)
      .order('user_id');
    expect(after.data, 'no delete ran before the refused insert').toEqual(before.data);
  });

  it('answers 403 rather than 404 for a caller with no org membership', async () => {
    const { status } = await call(outsiderSession, null, listGroups);

    expect(status).toBe(403);
  });

  it('lets a roster-only manager read and replace the roster of a class it teaches', async () => {
    const read = await call(rosterOnlySession, orgId, getGroupMembers(groupBId));
    expect(read.status, 'the members dialog opens with this call').toBe(200);

    const write = await call(
      rosterOnlySession,
      orgId,
      setRoster(groupBId, [{ userId: rosterOnlyTeacher.id, role: 'teacher' }]),
    );
    expect(write.status, 'and saves with this one').toBe(200);

    const elsewhere = await call(rosterOnlySession, orgId, setGroupMembers(groupAId));
    expect(elsewhere.status, 'a class it does not teach is still out of reach').toBe(403);
  });

  it('refuses the roster to a group.member.manage holder with no group.read', async () => {
    // The two keys are separate: `group.member.manage` alone opens the roster
    // endpoints, and the list — which is what puts a row on screen — is
    // `group.read`. So the UI gate has to be the roster key, not the list's.
    const roster = await call(rosterOnlySessionNoRead, orgId, getGroupMembers(groupBId));
    expect(roster.status).toBe(200);

    const list = await call(rosterOnlySessionNoRead, orgId, listGroups);
    expect(list.status).toBe(403);
  });

  // #1759: a caller shown the manage controls got 403 because `canGroup`
  // compared the cookie's spelling with the row's lowercase uuid. The cookie is
  // the legacy state here: written verbatim, before the switch canonicalises it.
  it('admits a group write with the org id in another hex case', async () => {
    const upperOrgId = orgId.toUpperCase();
    expect(upperOrgId, 'the fixture uuid carries hex letters in lowercase').not.toBe(orgId);

    const switched = await postSwitch(adminSession, upperOrgId, orgId);
    expect(switched.status, 'the switch accepts any hex case').toBe(200);
    expect(switched.body, 'the switch answers the canonical id').toMatchObject({
      success: true,
      data: { orgId },
    });
    expect(switched.setCookie ?? '', 'the switch writes the canonical cookie').toContain(
      `${ACTIVE_ORG_COOKIE}=${orgId};`,
    );

    // The list's answer and the write must agree for the same caller, org and
    // group: the row offers `group.manage`, so `PUT`/`DELETE` cannot answer 403.
    const created = await call(adminSession, upperOrgId, createGroup(`upper-case-${tag}`));
    expect(created.status).toBe(201);
    if (
      typeof created.body !== 'object' ||
      created.body === null ||
      !('data' in created.body) ||
      !isCreatedRow(created.body.data)
    ) {
      throw new Error(`upper-case group returned no created row: ${JSON.stringify(created.body)}`);
    }
    const groupId = created.body.data.id;

    const list = await call(adminSession, upperOrgId, listGroups);
    expect(list.status).toBe(200);
    expect(manageVia(list.body, groupId), 'the list offers the write it admits').toBe(
      'group.manage',
    );

    const renamed = await call(
      adminSession,
      upperOrgId,
      updateGroup(groupId, `upper-renamed-${tag}`),
    );
    expect(renamed.status, 'the advertised PUT is admitted').toBe(200);

    const deleted = await call(adminSession, upperOrgId, deleteGroup(groupId));
    expect(deleted.status, 'the advertised DELETE is admitted').toBe(200);
  });

  it('reports the canonical org id to the client under a legacy cookie', async () => {
    // The permission map is keyed by this id on the client (`['permissions',
    // orgId]`) and compared with `/me/orgs`'s rows, so an echoed uppercased
    // cookie leaves the dashboard gate pending.
    vi.mocked(supabaseModule.createClient).mockImplementation(() =>
      Promise.resolve(adminSession.build()),
    );
    const res = await getPermissions(
      createNextRequest(
        'http://localhost/api/v1/me/permissions',
        { method: 'GET' },
        { [ACTIVE_ORG_COOKIE]: orgId.toUpperCase() },
      ),
    );
    const body: unknown = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, data: { orgId } });
  });

  it('opens the organization route with the id in another hex case, and still refuses another org', async () => {
    const own = await getOrganizationById(adminSession, orgId.toUpperCase(), orgId);
    expect(own.status, 'the active org stays readable through a differently spelled URL').toBe(200);
    expect(own.body).toMatchObject({ success: true, data: { id: orgId } });

    const foreign = await getOrganizationById(adminSession, foreignOrgId.toUpperCase(), orgId);
    expect(foreign.status, 'another org is still refused').toBe(403);
  });

  it('keeps another org out of reach in either case', async () => {
    const foreignGroupId = await createGroupRow(foreignOrgId, 'foreign-1759');

    for (const cookie of [orgId, orgId.toUpperCase()]) {
      const foreignGroup = await call(adminSession, cookie, updateGroup(foreignGroupId, 'stolen'));
      expect(foreignGroup.status, `a foreign org's group under ${cookie}`).toBe(404);
    }

    for (const cookie of [foreignOrgId, foreignOrgId.toUpperCase()]) {
      const list = await call(adminSession, cookie, listGroups);
      expect(list.status, `no membership in the org named by ${cookie}`).toBe(403);

      const write = await call(adminSession, cookie, updateGroup(groupAId, 'cross-org'));
      expect(write.status, `a foreign org cookie grants no write (${cookie})`).toBe(403);
    }
  });

  // #1716: as SECURITY DEFINER the function would skip RLS, and any signed-in user
  // could rewrite the roster of any group.
  it('keeps replace_group_members under the RLS of the caller', async () => {
    const sql = postgres(process.env.SUPABASE_DB_URL!, { max: 1, onnotice: () => {} });
    try {
      const [fn] = await sql<{ prosecdef: boolean; proconfig: string[] | null }[]>`
        select prosecdef, proconfig from pg_proc
        where oid = 'public.replace_group_members(uuid, jsonb)'::regprocedure
      `;
      expect(fn?.prosecdef).toBe(false);
      expect(fn?.proconfig).toContain('search_path=""');
    } finally {
      await sql.end();
    }

    const roster = async () => {
      const { data, error } = await service
        .from('group_members')
        .select('user_id, role')
        .eq('group_id', groupBId)
        .order('user_id');
      if (error) throw new Error(error.message);
      return data;
    };
    const before = await roster();
    const anon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const asAnon = await anon.rpc('replace_group_members', { p_group_id: groupBId, p_members: [] });
    expect(asAnon.error?.code).toBe('42501');

    const caller = memberSession.build();
    const added = await caller.rpc('replace_group_members', {
      p_group_id: groupBId,
      p_members: [{ user_id: member.id, role: 'teacher' }],
    });
    expect(added.error?.code).toBe('42501');
    // Nothing to add, so RLS hides every row from the delete instead of raising.
    await caller.rpc('replace_group_members', { p_group_id: groupBId, p_members: [] });
    expect(await roster()).toEqual(before);
  });

  describe('a roster above the 1000-row answer limit (#1716)', () => {
    const auth = createTypedServiceClient().auth.admin;
    const userIds: string[] = [];
    let bigGroupId: string;

    beforeAll(async () => {
      bigGroupId = await createGroupRow(orgId, 'big');
      for (let start = 0; start < 1001; start += 50) {
        const batch = Array.from({ length: Math.min(50, 1001 - start) }, async (_, i) => {
          const { data, error } = await auth.createUser({
            email: `roster-${tag}-${start + i}@dev.local`,
            user_metadata: { account_type: 'student', name: 'Roster' },
          });
          if (error) throw new Error(`[setup] roster user: ${error.message}`);
          return data.user.id;
        });
        userIds.push(...(await Promise.all(batch)));
      }
      // A roster takes members of the organization only (#1847).
      const { data: teacherRow, error: roleError } = await service
        .from('org_members')
        .select('org_role_id')
        .eq('organization_id', orgId)
        .limit(1)
        .single();
      if (roleError) throw new Error(`[setup] roster role: ${roleError.message}`);
      const { error: memberError } = await service.from('org_members').insert(
        userIds.map((id) => ({
          organization_id: orgId,
          user_id: id,
          org_role_id: teacherRow.org_role_id,
        })),
      );
      if (memberError) throw new Error(`[setup] roster members: ${memberError.message}`);
      const { error } = await service
        .from('group_members')
        .insert(userIds.map((id) => ({ group_id: bigGroupId, user_id: id, role: 'member' })));
      if (error) throw new Error(`[setup] roster: ${error.message}`);
    }, 180_000);

    afterAll(async () => {
      for (let start = 0; start < userIds.length; start += 50) {
        await Promise.all(userIds.slice(start, start + 50).map((id) => auth.deleteUser(id)));
      }
    }, 180_000);

    async function readRoster() {
      const { status, body } = await call(adminSession, orgId, getGroupMembers(bigGroupId));
      expect(status).toBe(200);
      return asJson<{ data: { userId: string; role: 'teacher' | 'member' }[] }>(body).data;
    }

    const save = (members: { userId: string; role: 'teacher' | 'member' }[]) =>
      call(adminSession, orgId, async (ctx) =>
        toNextResponse(await groupController.setGroupMembers(ctx, bigGroupId, { members })),
      );

    it('keeps every other member when one role changes', async () => {
      const roster = await readRoster();
      expect(roster).toHaveLength(1001);
      const [first, ...rest] = roster;

      const { status } = await save([{ userId: first!.userId, role: 'teacher' }, ...rest]);

      expect(status).toBe(200);
      const saved = await readRoster();
      expect(saved).toHaveLength(1001);
      expect(saved.filter((m) => m.role === 'teacher')).toHaveLength(1);
    });

    it('keeps the roster when the insert fails', async () => {
      const { status } = await save([
        { userId: '00000000-0000-4000-8000-0000000000d3', role: 'member' },
      ]);

      expect(status).toBeGreaterThanOrEqual(400);
      expect(await readRoster()).toHaveLength(1001);
    });
  });
});
