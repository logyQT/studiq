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
import { GET as profileGet } from '@/app/(backend)/api/v1/me/profile/route';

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

  it('leaves no completion marker or stored answer when the invitation is invalid', async () => {
    const user = await createUntypedUser('invalid');
    await signInClientFor(user);

    const response = await finalize({
      accountType: 'student',
      action: 'join',
      join: { token: 'not-a-real-token' },
      idempotencyKey: `invalid-${suiteId}-key`,
    });

    expect(response.status).toBe(404);
    const row = await profile(user.id);
    // The persona is the one documented partial state; completion and the key
    // are not written, so a retry can finish the packet.
    expect(row?.account_type).toBe('student');
    expect(row?.setup_completed_at).toBeNull();

    const { data: stored } = await service
      .from('setup_finalizations')
      .select('idempotency_key')
      .eq('user_id', user.id);
    expect(stored ?? []).toHaveLength(0);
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
