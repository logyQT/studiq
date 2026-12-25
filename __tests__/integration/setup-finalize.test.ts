import { createServerClient } from '@supabase/ssr';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { before, createTestUser } from '#test/helpers/test-user';
import { cleanupOrganizationDeep, mockUser, signInClient } from '#test/integration/helpers';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { POST as finalizePost } from '@/app/(backend)/api/v1/setup/finalize/route';
import { GET as stateGet } from '@/app/(backend)/api/v1/setup/state/route';
import { POST as eventsPost } from '@/app/(backend)/api/v1/setup/events/route';
import { POST as invitePost } from '@/app/(backend)/api/v1/organization/invites/route';
import { POST as organizationPost } from '@/app/(backend)/api/v1/organization/route';
import { GET as profileGet } from '@/app/(backend)/api/v1/me/profile/route';
import { organizationService } from '@studiq/server/services/organization.service';

/**
 * ADR-0016 §4.3/§4.7: one packet writes the persona, the action and the
 * completion marker; a stored key makes the retry safe and the refresh makes
 * the next request carry the new claim.
 */

const suiteId = crypto.randomUUID().slice(0, 8);
const service = createTypedServiceClient();
const createdUserIds: string[] = [];
const createdOrgIds: string[] = [];
const PASSWORD = 'Seed4Test!';

const SESSION_COOKIE_PREFIX = 'base64-';

async function createUntypedUser(label: string) {
  const email = `finalize-${label}-${suiteId}-${Date.now()}@example.com`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: `Finalize ${label}` },
  });
  if (error) throw new Error(`createUser failed: ${error.message}`);
  createdUserIds.push(data.user.id);
  return { id: data.user.id, email, password: PASSWORD };
}

function createServerClientWithCookies(
  read: () => Record<string, string>,
  write: (name: string, value: string) => void,
) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => Object.entries(read()).map(([name, value]) => ({ name, value })),
        setAll: (toSet) => {
          for (const { name, value } of toSet) write(name, value);
        },
      },
    },
  );
}

async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function signInCookies(user: { email: string; password: string }) {
  const cookies: Record<string, string> = {};
  const client = createServerClientWithCookies(
    () => cookies,
    (name, value) => {
      cookies[name] = value;
    },
  );
  const { error } = await client.auth.signInWithPassword(user);
  if (error) throw new Error(`signIn failed for ${user.email}: ${error.message}`);
  await until(() => (Object.keys(cookies).length > 0 ? cookies : undefined), 'the sign-in cookie');
  return cookies;
}

function serveRequestsFromCookies() {
  let requestCookies: Record<string, string> = {};
  let setCookies: { name: string; value: string }[] = [];

  const client = createServerClientWithCookies(
    () => requestCookies,
    (name, value) => {
      requestCookies = { ...requestCookies, [name]: value };
      setCookies = [...setCookies.filter((cookie) => cookie.name !== name), { name, value }];
    },
  );
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- the SSR test client is the same surface `createClient` returns
  vi.mocked(supabaseModule.createClient).mockResolvedValue(client);

  return {
    send(cookies: Record<string, string>) {
      requestCookies = cookies;
      setCookies = [];
    },
    setCookies: () => setCookies,
  };
}

function accessTokenInCookie(cookies: Record<string, string>): string | undefined {
  const encoded = Object.values(cookies).find((value) => value.startsWith(SESSION_COOKIE_PREFIX));
  if (!encoded) return undefined;
  const session: unknown = JSON.parse(
    Buffer.from(encoded.slice(SESSION_COOKIE_PREFIX.length), 'base64url').toString('utf8'),
  );
  if (typeof session !== 'object' || session === null || !('access_token' in session)) {
    return undefined;
  }
  return typeof session.access_token === 'string' ? session.access_token : undefined;
}

function claimInToken(accessToken: string): { app_metadata?: unknown } {
  const payload = accessToken.split('.')[1] ?? '';
  const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (typeof parsed !== 'object' || parsed === null) throw new Error('token payload not an object');
  return 'app_metadata' in parsed ? { app_metadata: parsed.app_metadata } : {};
}

function finalize(body: unknown) {
  return finalizePost(
    createNextRequest('http://localhost/api/v1/setup/finalize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

function events(body: unknown) {
  return eventsPost(
    createNextRequest('http://localhost/api/v1/setup/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

function readState() {
  return stateGet(createNextRequest('http://localhost/api/v1/setup/state'));
}

async function profile(userId: string) {
  const { data } = await service
    .from('profiles')
    .select('account_type, personal_plan_key, setup_completed_at')
    .eq('id', userId)
    .maybeSingle();
  return data;
}

async function memberships(userId: string) {
  const { data } = await service
    .from('org_members')
    .select('organization_id')
    .eq('user_id', userId);
  return data ?? [];
}

async function defaultGroupFor(orgId: string) {
  const { data } = await service
    .from('groups')
    .select('id, name, is_default')
    .eq('organization_id', orgId)
    .eq('is_default', true)
    .maybeSingle();
  return data;
}

afterAll(async () => {
  for (const orgId of createdOrgIds) await cleanupOrganizationDeep(orgId).catch(() => undefined);
  await Promise.all(
    createdUserIds.map((id) => service.auth.admin.deleteUser(id).catch(() => undefined)),
  );
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/v1/setup/finalize', () => {
  it('answers 401 without a session', async () => {
    mockUser(null);

    const response = await finalize({
      accountType: 'student',
      action: 'skip',
      idempotencyKey: 'key-12345678',
    });

    expect(response.status).toBe(401);
  });

  it('writes persona, space, default class and marker in one packet, then replays safely', async () => {
    const user = await createUntypedUser('create');
    const cookiesBefore = await signInCookies(user);
    const requests = serveRequestsFromCookies();
    requests.send(cookiesBefore);

    // An untyped session reaches the finalize route but not a data route.
    expect((await profileGet(createNextRequest('http://localhost/api/v1/me/profile'))).status).toBe(
      401,
    );

    const packet = {
      accountType: 'educator',
      action: 'create',
      create: { name: `Klasa ${suiteId}` },
      idempotencyKey: `create-${suiteId}-key`,
    };

    const response = await finalize(packet);
    const body = await json<{
      success: boolean;
      data: { destination: string; organizationId: string };
    }>(response);

    expect(response.status).toBe(200);
    expect(body.data.destination).toBe('/edu');
    const organizationId = body.data.organizationId;
    createdOrgIds.push(organizationId);

    const row = await profile(user.id);
    expect(row?.account_type).toBe('educator');
    expect(row?.personal_plan_key).toBe('free');
    expect(row?.setup_completed_at).toBeTruthy();

    const members = await memberships(user.id);
    expect(members).toHaveLength(1);
    expect(members[0]?.organization_id).toBe(organizationId);

    const group = await defaultGroupFor(organizationId);
    expect(group).toMatchObject({ is_default: true });
    if (group) {
      const { data: teacher } = await service
        .from('group_members')
        .select('role')
        .eq('group_id', group.id)
        .eq('user_id', user.id)
        .maybeSingle();
      expect(teacher?.role).toBe('teacher');
    }

    const refreshed = await until(
      () => (requests.setCookies().length > 0 ? requests.setCookies() : undefined),
      'the refreshed session cookie',
    );
    const replayed = { ...cookiesBefore };
    for (const { name, value } of refreshed) replayed[name] = value;
    expect(claimInToken(accessTokenInCookie(replayed)!).app_metadata).toMatchObject({
      account_type: 'educator',
    });

    // The same key returns the first answer and creates no second space.
    requests.send(replayed);
    const replay = await finalize(packet);
    const replayBody = await json<{ data: { destination: string; organizationId: string } }>(
      replay,
    );

    expect(replay.status).toBe(200);
    expect(replayBody.data).toEqual(body.data);
    expect(await memberships(user.id)).toHaveLength(1);
  });

  it('records a skip as completion and lands on the student destination', async () => {
    const user = await createUntypedUser('skip');
    await signInClientFor(user);

    const response = await finalize({
      accountType: 'student',
      action: 'skip',
      idempotencyKey: `skip-${suiteId}-key`,
    });
    const body = await json<{ data: { destination: string; organizationId: string | null } }>(
      response,
    );

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ destination: '/app', organizationId: null });
    expect((await profile(user.id))?.setup_completed_at).toBeTruthy();
    expect(await memberships(user.id)).toHaveLength(0);

    const state = await readState();
    const stateBody = await json<{ data: { setupCompletedAt: string | null } }>(state);
    expect(stateBody.data.setupCompletedAt).toBeTruthy();
  });

  it('reports a stored signup intent until the setup marker is written', async () => {
    const email = `intent-${suiteId}-${Date.now()}@example.com`;
    const { data, error } = await service.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name: 'Intent User', signup_intent: 'plan:plus' },
    });
    if (error) throw new Error(`createUser failed: ${error.message}`);
    createdUserIds.push(data.user.id);

    await signInClientFor({ email, password: PASSWORD });
    const stateBefore = await readState();
    const beforeBody = await json<{
      data: { setupCompletedAt: string | null; signupIntent: string | null };
    }>(stateBefore);
    expect(beforeBody.data).toMatchObject({
      setupCompletedAt: null,
      signupIntent: 'plan:plus',
    });

    const finished = await finalize({
      accountType: 'student',
      action: 'skip',
      idempotencyKey: `intent-${suiteId}-key`,
    });
    expect(finished.status).toBe(200);

    const stateAfter = await readState();
    const afterBody = await json<{ data: { signupIntent: string | null } }>(stateAfter);
    expect(afterBody.data.signupIntent).toBeNull();
  });

  it('returns no signup intent when the account carries a stored invitation', async () => {
    const email = `invited-intent-${suiteId}-${Date.now()}@example.com`;
    const { data, error } = await service.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: {
        name: 'Invited User',
        signup_intent: 'plan:plus',
        invite_token: 'invite-token-1',
      },
    });
    if (error) throw new Error(`createUser failed: ${error.message}`);
    createdUserIds.push(data.user.id);

    await signInClientFor({ email, password: PASSWORD });
    const state = await readState();
    const body = await json<{ data: { signupIntent: string | null } }>(state);
    expect(body.data.signupIntent).toBeNull();
  });

  it('accepts an invitation, sets the active org cookie and marks completion', async () => {
    const fixture = await before({ role: 'manager', org: true });
    createdOrgIds.push(fixture.orgId!);
    const student = await createTestUser({ role: 'student' });

    mockUser(fixture.user);
    const inviteResponse = await invitePost(
      createNextRequest(
        'http://localhost/api/v1/organization/invites',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: student.email,
            targetOrgRoleId: (
              await service
                .from('org_roles')
                .select('id')
                .eq('organization_id', fixture.orgId!)
                .eq('name', 'member')
                .single()
            ).data!.id,
          }),
        },
        { active_org_id: fixture.orgId! },
      ),
    );
    expect(inviteResponse.status).toBe(201);

    const { data: invite } = await service
      .from('invitations')
      .select('token')
      .eq('email', student.email)
      .eq('organization_id', fixture.orgId!)
      .single();
    expect(invite?.token).toBeTruthy();

    await signInClientFor(student);
    const response = await finalize({
      accountType: 'student',
      action: 'join',
      join: { token: invite!.token },
      idempotencyKey: `join-${suiteId}-key`,
    });
    const body = await json<{ data: { destination: string; organizationId: string } }>(response);

    expect(response.status).toBe(200);
    expect(body.data.destination).toBe('/app');
    expect(body.data.organizationId).toBe(fixture.orgId);
    expect(response.headers.get('set-cookie')).toContain('active_org_id');
    expect((await profile(student.id))?.setup_completed_at).toBeTruthy();
    expect(await memberships(student.id)).toHaveLength(1);
  });

  it('types an untyped caller from the invitation row when the packet carries no persona', async () => {
    const fixture = await before({ role: 'manager', org: true });
    createdOrgIds.push(fixture.orgId!);
    const invitee = await createUntypedUser('invited');

    mockUser(fixture.user);
    const { data: teacherRole } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', fixture.orgId!)
      .eq('name', 'teacher')
      .single();

    const inviteResponse = await invitePost(
      createNextRequest(
        'http://localhost/api/v1/organization/invites',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: invitee.email,
            targetOrgRoleId: teacherRole!.id,
          }),
        },
        { active_org_id: fixture.orgId! },
      ),
    );
    expect(inviteResponse.status).toBe(201);

    const { data: invite } = await service
      .from('invitations')
      .select('token, target_account_type')
      .eq('email', invitee.email)
      .eq('organization_id', fixture.orgId!)
      .single();
    expect(invite?.target_account_type).toBe('educator');

    await signInClientFor(invitee);
    // The untyped session carries no claim, and the packet states none either:
    // the invitation row is the only place the persona can come from.
    const response = await finalize({
      action: 'join',
      join: { token: invite!.token },
      idempotencyKey: `untyped-join-${suiteId}-key`,
    });
    const body = await json<{ data: { destination: string; organizationId: string } }>(response);

    expect(response.status).toBe(200);
    expect(body.data.destination).toBe('/edu');
    expect(body.data.organizationId).toBe(fixture.orgId);

    const row = await profile(invitee.id);
    expect(row?.account_type).toBe('educator');
    expect(row?.personal_plan_key).toBe('free');
    expect(row?.setup_completed_at).toBeTruthy();
    expect(await memberships(invitee.id)).toHaveLength(1);
  });

  it('ignores a body persona on a join: the invitation row decides', async () => {
    // The clickable path the client builds after a local pick: the packet carries
    // the picked persona and the invitation names another one. The row wins, the
    // body is ignored rather than refused (ADR-0016 §4.5, #1877).
    const fixture = await before({ role: 'manager', org: true });
    createdOrgIds.push(fixture.orgId!);
    const invitee = await createUntypedUser('body-type');

    mockUser(fixture.user);
    const { data: teacherRole } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', fixture.orgId!)
      .eq('name', 'teacher')
      .single();

    const inviteResponse = await invitePost(
      createNextRequest(
        'http://localhost/api/v1/organization/invites',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: invitee.email,
            targetOrgRoleId: teacherRole!.id,
          }),
        },
        { active_org_id: fixture.orgId! },
      ),
    );
    expect(inviteResponse.status).toBe(201);

    const { data: invite } = await service
      .from('invitations')
      .select('token, target_account_type')
      .eq('email', invitee.email)
      .eq('organization_id', fixture.orgId!)
      .single();
    expect(invite?.target_account_type).toBe('educator');

    await signInClientFor(invitee);
    const response = await finalize({
      accountType: 'manager',
      action: 'join',
      join: { token: invite!.token },
      idempotencyKey: `body-type-${suiteId}-key`,
    });
    const body = await json<{ data: { destination: string; organizationId: string } }>(response);

    expect(response.status).toBe(200);
    expect(body.data.destination).toBe('/edu');
    expect(body.data.organizationId).toBe(fixture.orgId);

    const row = await profile(invitee.id);
    expect(row?.account_type).toBe('educator');
    expect(row?.personal_plan_key).toBe('free');
  });

  it('replays an identical untyped join after the token is spent', async () => {
    // The retry the key exists for: a lost response, a double click, a 503 on the
    // session refresh. The stored answer must come back before the (spent) token
    // is resolved, or a committed join reads as an expired invitation (#1877).
    const fixture = await before({ role: 'manager', org: true });
    createdOrgIds.push(fixture.orgId!);
    const invitee = await createUntypedUser('replay');

    mockUser(fixture.user);
    const { data: memberRole } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', fixture.orgId!)
      .eq('name', 'member')
      .single();

    const inviteResponse = await invitePost(
      createNextRequest(
        'http://localhost/api/v1/organization/invites',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: invitee.email,
            targetOrgRoleId: memberRole!.id,
          }),
        },
        { active_org_id: fixture.orgId! },
      ),
    );
    expect(inviteResponse.status).toBe(201);

    const { data: invite } = await service
      .from('invitations')
      .select('token')
      .eq('email', invitee.email)
      .eq('organization_id', fixture.orgId!)
      .single();

    await signInClientFor(invitee);
    const packet = {
      action: 'join',
      join: { token: invite!.token },
      idempotencyKey: `replay-${suiteId}-key`,
    };

    const first = await finalize(packet);
    const firstBody = await json<{ data: { destination: string; organizationId: string } }>(first);
    expect(first.status).toBe(200);
    expect(firstBody.data.destination).toBe('/app');

    const { data: spent } = await service
      .from('invitations')
      .select('is_accepted')
      .eq('token', invite!.token)
      .single();
    expect(spent?.is_accepted).toBe(true);

    const replay = await finalize(packet);
    const replayBody = await json<{ data: { destination: string; organizationId: string } }>(
      replay,
    );

    expect(replay.status).toBe(200);
    expect(replayBody.data).toEqual(firstBody.data);
    expect(await memberships(invitee.id)).toHaveLength(1);
  });

  it('refuses a class invitation for an untyped caller and writes nothing', async () => {
    const fixture = await before({ role: 'manager', org: true });
    createdOrgIds.push(fixture.orgId!);
    const invitee = await createUntypedUser('class-invited');

    const { data: memberRole } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', fixture.orgId!)
      .eq('name', 'member')
      .single();
    const group = await defaultGroupFor(fixture.orgId!);
    expect(group?.id).toBeTruthy();

    // D7: a class invitation targets an existing member only, so the untyped
    // caller must already belong to the space before the invitation exists.
    const { error: membershipError } = await service.from('org_members').insert({
      organization_id: fixture.orgId!,
      user_id: invitee.id,
      org_role_id: memberRole!.id,
    });
    if (membershipError) throw new Error(`org membership: ${membershipError.message}`);

    mockUser(fixture.user);
    const inviteResponse = await invitePost(
      createNextRequest(
        'http://localhost/api/v1/organization/invites',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: invitee.email,
            targetOrgRoleId: memberRole!.id,
            groupId: group!.id,
            groupRole: 'member',
          }),
        },
        { active_org_id: fixture.orgId! },
      ),
    );
    expect(inviteResponse.status).toBe(201);

    const { data: invite } = await service
      .from('invitations')
      .select('token, target_account_type')
      .eq('email', invitee.email)
      .eq('organization_id', fixture.orgId!)
      .single();
    expect(invite?.target_account_type).toBeNull();

    await signInClientFor(invitee);
    const response = await finalize({
      action: 'join',
      join: { token: invite!.token },
      idempotencyKey: `class-join-${suiteId}-key`,
    });

    // A class invitation types nobody: the caller is refused before any write,
    // not sent to the type step and not answered with a server fault.
    expect(response.status).toBe(422);
    expect((await profile(invitee.id))?.account_type).toBeNull();
    expect((await profile(invitee.id))?.setup_completed_at).toBeNull();
    // The class membership the fixture wrote is the only one: the refusal added
    // no organization, no role and no marker.
    expect(await memberships(invitee.id)).toHaveLength(1);

    const { data: stored } = await service
      .from('setup_finalizations')
      .select('idempotency_key')
      .eq('user_id', invitee.id);
    expect(stored ?? []).toHaveLength(0);

    // The refusal happens before any write, so the class token is still usable.
    const { data: unspent } = await service
      .from('invitations')
      .select('is_accepted')
      .eq('token', invite!.token)
      .single();
    expect(unspent?.is_accepted).toBe(false);
  });

  it('refuses a student create with the direct route’s code and writes no marker', async () => {
    const student = await createTestUser({ role: 'student' });
    createdUserIds.push(student.id);
    const cookies = await signInCookies(student);
    const requests = serveRequestsFromCookies();
    requests.send(cookies);

    const packet = {
      accountType: 'student',
      action: 'create',
      create: { name: `Klasa ${suiteId}` },
      idempotencyKey: `matrix-${suiteId}-key`,
    };

    const response = await finalize(packet);
    expect(response.status).toBe(403);

    const direct = await organizationPost(
      createNextRequest('http://localhost/api/v1/organization', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `Klasa ${suiteId}` }),
      }),
    );
    expect(direct.status).toBe(403);

    const row = await profile(student.id);
    expect(row?.setup_completed_at).toBeNull();
    expect(await memberships(student.id)).toHaveLength(0);
    const { data: stored } = await service
      .from('setup_finalizations')
      .select('idempotency_key')
      .eq('user_id', student.id);
    expect(stored ?? []).toHaveLength(0);
  });

  it('creates exactly one space, one membership and one finalization for two parallel packets', async () => {
    const user = await createUntypedUser('race');
    const cookies = await signInCookies(user);
    const requests = serveRequestsFromCookies();
    requests.send(cookies);

    const packet = {
      accountType: 'educator',
      action: 'create',
      create: { name: `Wyścig ${suiteId}` },
      idempotencyKey: `race-${suiteId}-key`,
    };

    const [first, second] = await Promise.all([finalize(packet), finalize(packet)]);
    const statuses = [first.status, second.status];

    // A losing packet either sees the winner's committed answer or is told to
    // retry; it never runs the action itself.
    expect(statuses.filter((status) => status === 200).length).toBeGreaterThanOrEqual(1);
    expect(statuses.every((status) => status === 200 || status === 409)).toBe(true);

    let winnerId: string | undefined;
    for (const response of [first, second]) {
      if (response.status !== 200) continue;
      const body = await json<{ data: { organizationId: string } }>(response);
      winnerId = winnerId ?? body.data.organizationId;
      expect(body.data.organizationId).toBe(winnerId);
    }

    // A client retry with the same key finishes on the stored answer.
    if (statuses.includes(409)) {
      requests.send(cookies);
      const retry = await finalize(packet);
      expect(retry.status).toBe(200);
      const body = await json<{ data: { organizationId: string } }>(retry);
      expect(body.data.organizationId).toBe(winnerId);
    }

    expect(winnerId).toBeTruthy();
    createdOrgIds.push(winnerId!);

    const members = await memberships(user.id);
    expect(members).toHaveLength(1);
    expect(members[0]?.organization_id).toBe(winnerId);

    const { data: stored } = await service
      .from('setup_finalizations')
      .select('status')
      .eq('user_id', user.id)
      .eq('idempotency_key', packet.idempotencyKey);
    expect(stored ?? []).toHaveLength(1);
    expect(stored?.[0]?.status).toBe('complete');

    // The organization existed once: the two requests must not have made two.
    const { data: orgs } = await service
      .from('organizations')
      .select('id')
      .eq('name', packet.create.name);
    expect(orgs ?? []).toHaveLength(1);
  });

  it('resumes a failed packet instead of reporting the invitation twice', async () => {
    const fixture = await before({ role: 'manager', org: true });
    createdOrgIds.push(fixture.orgId!);
    const student = await createTestUser({ role: 'student' });

    mockUser(fixture.user);
    const inviteResponse = await invitePost(
      createNextRequest(
        'http://localhost/api/v1/organization/invites',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: student.email,
            targetOrgRoleId: (
              await service
                .from('org_roles')
                .select('id')
                .eq('organization_id', fixture.orgId!)
                .eq('name', 'member')
                .single()
            ).data!.id,
          }),
        },
        { active_org_id: fixture.orgId! },
      ),
    );
    expect(inviteResponse.status).toBe(201);

    const { data: invite } = await service
      .from('invitations')
      .select('token')
      .eq('email', student.email)
      .eq('organization_id', fixture.orgId!)
      .single();
    expect(invite?.token).toBeTruthy();

    await signInClientFor(student);
    const key = `resume-${suiteId}-key`;

    // The first attempt fails on a bad code and leaves a resumable row.
    const failed = await finalize({
      accountType: 'student',
      action: 'join',
      join: { token: 'not-a-real-token' },
      idempotencyKey: key,
    });
    expect(failed.status).toBe(404);
    const { data: failedRow } = await service
      .from('setup_finalizations')
      .select('status')
      .eq('user_id', student.id)
      .eq('idempotency_key', key)
      .maybeSingle();
    expect(failedRow?.status).toBe('failed');
    expect((await profile(student.id))?.setup_completed_at).toBeNull();

    // The same key with the real code finishes the packet.
    const resumed = await finalize({
      accountType: 'student',
      action: 'join',
      join: { token: invite!.token },
      idempotencyKey: key,
    });
    const body = await json<{ data: { destination: string; organizationId: string } }>(resumed);

    expect(resumed.status).toBe(200);
    expect(body.data.organizationId).toBe(fixture.orgId);
    expect((await profile(student.id))?.setup_completed_at).toBeTruthy();
    expect(await memberships(student.id)).toHaveLength(1);
  });

  it('reclaims a stale pending row and repairs its space instead of making a second', async () => {
    const user = await createUntypedUser('lease');
    const cookies = await signInCookies(user);
    const requests = serveRequestsFromCookies();
    requests.send(cookies);

    // The dead attempt created its space and stored the id on the claim, then
    // died before the membership and the completion marker were written.
    const name = `Lease ${suiteId}`;
    const created = await organizationService.createForUser(user.id, { name });
    if (!created.success) throw new Error('could not seed the space');
    const organizationId = created.data.id;
    createdOrgIds.push(organizationId);
    await service
      .from('org_members')
      .delete()
      .eq('organization_id', organizationId)
      .eq('user_id', user.id);

    const key = `lease-${suiteId}-key`;
    await service.from('setup_finalizations').insert({
      user_id: user.id,
      idempotency_key: key,
      destination: '/edu',
      account_type: 'educator',
      action: 'create',
      status: 'pending',
      organization_id: organizationId,
      updated_at: new Date(Date.now() - 120_000).toISOString(),
    });

    expect(await memberships(user.id)).toHaveLength(0);

    const response = await finalize({
      accountType: 'educator',
      action: 'create',
      create: { name },
      idempotencyKey: key,
    });
    const body = await json<{ data: { destination: string; organizationId: string } }>(response);

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ destination: '/edu', organizationId });

    const members = await memberships(user.id);
    expect(members).toHaveLength(1);
    expect(members[0]?.organization_id).toBe(organizationId);

    // The stored id won: the retry repaired the existing space and made no second.
    const { data: orgs } = await service.from('organizations').select('id').eq('name', name);
    expect(orgs ?? []).toHaveLength(1);

    const { data: row } = await service
      .from('setup_finalizations')
      .select('status')
      .eq('user_id', user.id)
      .eq('idempotency_key', key)
      .maybeSingle();
    expect(row?.status).toBe('complete');
    expect((await profile(user.id))?.setup_completed_at).toBeTruthy();
  });
});

describe('POST /api/v1/setup/events', () => {
  it('answers 422 for an unknown event and 200 for a known one', async () => {
    const user = await createUntypedUser('events');
    await signInClientFor(user);

    expect((await events({ event: 'setup.unknown' })).status).toBe(422);
    expect((await events({ event: 'setup.started' })).status).toBe(200);
    expect((await events({ event: 'setup.join_failed', reason: 'invalid-code' })).status).toBe(200);
  });

  it('answers 401 without a session', async () => {
    mockUser(null);
    expect((await events({ event: 'setup.started' })).status).toBe(401);
  });
});

async function signInClientFor(user: { email: string; password?: string }) {
  const client = await signInClient(user);
  vi.mocked(supabaseModule.createClient).mockResolvedValue(client);
}
