import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import type { Database } from '@studiq/server/types/database';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  useRealSupabase,
  cleanupOrganizationDeep,
  createServiceClient,
  mockUser,
} from '#test/integration/helpers';
import { json } from '#test/helpers/json';
import { createNextRequest } from '#test/integration/test-utils';
import { GET as callbackGet } from '@/app/(backend)/api/v1/auth/callback/route';
import { POST as registerPost } from '@/app/(backend)/api/v1/auth/register/route';
import { GET as orgsGet } from '@/app/(backend)/api/v1/me/orgs/route';
import { POST as invitePost } from '@/app/(backend)/api/v1/organization/invites/route';

const suiteId = crypto.randomUUID().slice(0, 8);

function uniqueEmail(label: string) {
  return `invite-register-${suiteId}-${label}-${Date.now()}-${Math.random()
    .toString(16)
    .slice(2, 8)}@example.com`;
}

function register(body: Record<string, unknown>) {
  return registerPost(
    createNextRequest('http://localhost/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

/** Make the activation callback verify an already-created user. */
function mockActivation(user: { id: string; user_metadata: Record<string, unknown> }) {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => {
    // A Database-typed service client: `createServiceClient()` is untyped and the
    // mocked `createClient` must hand back the typed shape the routes import.
    const client = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false } },
    );
    // The real overloads are structurally irrelevant for the one call the callback
    // route makes; `Object.assign` swaps the implementation without an assertion.
    Object.assign(client.auth, {
      verifyOtp: () => Promise.resolve({ data: { user, session: null }, error: null }),
    });
    return Promise.resolve(client);
  });
}

/**
 * The app's own session client over an in-memory cookie jar, the stand-in for
 * `next/headers` cookies. Two clients over one jar are two consecutive requests:
 * whatever the first wrote, the second reads.
 */
function cookieClient(jar: Map<string, string>) {
  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        setAll: (cookies) => {
          for (const { name, value } of cookies) jar.set(name, value);
        },
      },
    },
  );
}

/** The persona a session token carries, as `withAuth` and the proxy read it. */
function tokenAccountType(accessToken: string): string | null {
  const payload = accessToken.split('.')[1];
  if (!payload) throw new Error('session access token has no payload');

  const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (typeof claims !== 'object' || claims === null) return null;

  const appMetadata = (claims as { app_metadata?: unknown }).app_metadata;
  if (typeof appMetadata !== 'object' || appMetadata === null) return null;

  const accountType = (appMetadata as { account_type?: unknown }).account_type;
  return typeof accountType === 'string' ? accountType : null;
}

async function profileByEmail(email: string): Promise<{ id: string } | null> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle()
    .overrideTypes<{ id: string }, { merge: false }>();
  return data;
}

// #311 / ONB-08: registering from /join?token=… must end with the new user as a
// member of the inviting organization (with the invited role) once the e-mail is
// verified — not a standalone account with a permanently pending invitation.
describe(`Invite-link registration`, () => {
  const createdOrgIds: string[] = [];

  let fixture!: BeforeResult;
  let orgId!: string;
  let memberRoleId!: string;

  beforeAll(async () => {
    fixture = await before({ role: 'manager', org: true });
    orgId = fixture.orgId!;
    createdOrgIds.push(orgId);

    const supabase = createServiceClient();
    const { data: memberRole } = await supabase
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single()
      .overrideTypes<{ id: string }, { merge: false }>();
    memberRoleId = memberRole!.id;
  });

  afterAll(async () => {
    const supabase = createServiceClient();
    for (const id of createdOrgIds) {
      await cleanupOrganizationDeep(id);
    }

    // Registration creates real auth users; drop the ones this file created.
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id')
      .like('email', `invite-register-${suiteId}-%`)
      .overrideTypes<{ id: string }[], { merge: false }>();
    for (const profile of profiles ?? []) {
      await supabase.auth.admin.deleteUser(profile.id);
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useRealSupabase();
  });

  /** Manager creates an invitation through the real API; returns its token. */
  async function invite(email: string): Promise<string> {
    mockUser(fixture.user);
    const inviteRes = await invitePost(
      createNextRequest(
        'http://localhost/api/v1/organization/invites',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, targetOrgRoleId: memberRoleId }),
        },
        { active_org_id: orgId },
      ),
    );
    expect(inviteRes.status).toBe(201);

    const supabase = createServiceClient();
    const { data: invitation } = await supabase
      .from('invitations')
      .select('token')
      .eq('email', email)
      .eq('organization_id', orgId)
      .single()
      .overrideTypes<{ token: string }, { merge: false }>();
    expect(invitation).toBeTruthy();
    return invitation!.token;
  }

  it('adds the invitee to the organization after activation', async () => {
    const email = uniqueEmail('happy');
    const token = await invite(email);

    const registerRes = await register({
      name: 'Invitee One',
      email,
      password: 'TestPass123',
      accountType: 'student',
      inviteToken: token,
    });
    expect(registerRes.status).toBe(202);

    // The token rides along in user_metadata until the address is proven.
    const profile = await profileByEmail(email);
    expect(profile).toBeTruthy();
    const supabase = createServiceClient();
    const { data: authUser } = await supabase.auth.admin.getUserById(profile!.id);
    expect(authUser.user?.user_metadata.invite_token).toBe(token);

    const { data: membershipBefore } = await supabase
      .from('org_members')
      .select('user_id')
      .eq('organization_id', orgId)
      .eq('user_id', profile!.id)
      .maybeSingle();
    expect(membershipBefore).toBeNull();

    // Activation: /auth/callback verifies the OTP, then claims the invitation.
    mockActivation(authUser.user!);
    const callbackRes = await callbackGet(
      createNextRequest(
        'http://localhost/api/v1/auth/callback?token_hash=fake&type=signup&next=/login',
      ),
    );

    expect(callbackRes.status).toBe(307);
    expect(callbackRes.headers.get('location')).toBe('http://localhost/login');
    expect(callbackRes.headers.get('set-cookie')).toContain(`active_org_id=${orgId}`);
    expect(callbackRes.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);

    const { data: accepted } = await supabase
      .from('invitations')
      .select('is_accepted')
      .eq('token', token)
      .single();
    expect(accepted?.is_accepted).toBe(true);

    const { data: membership } = await supabase
      .from('org_members')
      .select('org_role_id')
      .eq('organization_id', orgId)
      .eq('user_id', profile!.id)
      .maybeSingle();
    expect(membership?.org_role_id).toBe(memberRoleId);

    const { data: groupMember } = await supabase
      .from('group_members')
      .select('group_id')
      .eq('group_id', fixture.defaultGroupId!)
      .eq('user_id', profile!.id)
      .maybeSingle();
    expect(groupMember).toBeTruthy();

    // ONB-08 acceptance signal: /me/orgs lists the inviting organization.
    mockUser({ id: profile!.id, role: 'student' });
    const orgsRes = await orgsGet(createNextRequest('http://localhost/api/v1/me/orgs'));
    const orgsBody = await json<{
      data: { orgs: { id: string; orgRoleName: string }[] };
    }>(orgsRes);
    expect(orgsRes.status).toBe(200);
    const joined = orgsBody.data.orgs.find((org) => org.id === orgId);
    expect(joined?.orgRoleName).toBe('member');
  });

  // ADR-0016 §4.3 / #1877: the accept types the row and the app metadata after
  // `verifyOtp` minted the token, so the callback must refresh before it
  // redirects. The next request's cookies are what the proxy gate reads.
  it('leaves a cookie whose claim carries the invitation type', async () => {
    const email = uniqueEmail('claim');
    const token = await invite(email);

    const registerRes = await register({
      name: 'Invitee Claim',
      email,
      password: 'TestPass123',
      inviteToken: token,
    });
    expect(registerRes.status).toBe(202);

    const profile = await profileByEmail(email);
    expect(profile).toBeTruthy();

    // Prove the address as the confirmation link does, then take the session the
    // browser holds at activation. `verifyOtp` is the only mocked call: the
    // mailbox round-trip is what the QA suite covers.
    const supabase = createServiceClient();
    const { error: confirmError } = await supabase.auth.admin.updateUserById(profile!.id, {
      email_confirm: true,
    });
    if (confirmError) throw new Error(`confirm failed: ${confirmError.message}`);
    const { data: authUser } = await supabase.auth.admin.getUserById(profile!.id);

    const jar = new Map<string, string>();
    const activationClient = cookieClient(jar);
    const { error: signInError } = await activationClient.auth.signInWithPassword({
      email,
      password: 'TestPass123',
    });
    expect(signInError).toBeNull();

    // The pre-activation token carries no persona: that stale claim is what sent
    // the invitee to `/setup` instead of `/app`.
    const { data: beforeSession } = await activationClient.auth.getSession();
    expect(tokenAccountType(beforeSession.session!.access_token)).toBeNull();

    Object.assign(activationClient.auth, {
      verifyOtp: () =>
        Promise.resolve({ data: { user: authUser.user, session: null }, error: null }),
    });
    vi.mocked(supabaseModule.createClient).mockResolvedValue(activationClient);

    const callbackRes = await callbackGet(
      createNextRequest(
        'http://localhost/api/v1/auth/callback?token_hash=fake&type=signup&next=/login',
      ),
    );
    expect(callbackRes.status).toBe(307);

    const nextRequest = cookieClient(jar);
    const { data: nextSession } = await nextRequest.auth.getSession();
    expect(tokenAccountType(nextSession.session!.access_token)).toBe('student');
  });

  it('rejects a token issued to a different address and creates no account', async () => {
    const invitedEmail = uniqueEmail('foreign-token');
    const attemptedEmail = uniqueEmail('foreign-attempt');
    const token = await invite(invitedEmail);

    const registerRes = await register({
      name: 'Invitee Two',
      email: attemptedEmail,
      password: 'TestPass123',
      accountType: 'student',
      inviteToken: token,
    });
    const body = await json<{ error: string }>(registerRes);

    expect(registerRes.status).toBe(400);
    expect(body.error).toBe('BAD_REQUEST');
    expect(await profileByEmail(attemptedEmail)).toBeNull();

    // The invitation is untouched and still pending for its real address.
    const supabase = createServiceClient();
    const { data: invitation } = await supabase
      .from('invitations')
      .select('is_accepted')
      .eq('token', token)
      .single();
    expect(invitation?.is_accepted).toBe(false);
  });

  it('rejects an expired token and creates no account', async () => {
    const email = uniqueEmail('expired');
    const supabase = createServiceClient();
    const token = `expired-${suiteId}-${Date.now()}`;
    const { error } = await supabase.from('invitations').insert({
      email,
      target_org_role_id: memberRoleId,
      token,
      expires_at: new Date(Date.now() - 60_000).toISOString(),
      inviter_id: fixture.user.id,
      organization_id: orgId,
    });
    if (error) throw new Error(`Failed to insert invitation: ${error.message}`);

    const registerRes = await register({
      name: 'Invitee Three',
      email,
      password: 'TestPass123',
      accountType: 'student',
      inviteToken: token,
    });
    const body = await json<{ error: string }>(registerRes);

    expect(registerRes.status).toBe(410);
    expect(body.error).toBe('GONE');
    expect(await profileByEmail(email)).toBeNull();
  });

  it('rejects an already used token and creates no account', async () => {
    const email = uniqueEmail('used');
    const token = await invite(email);

    const supabase = createServiceClient();
    await supabase.from('invitations').update({ is_accepted: true }).eq('token', token);

    const registerRes = await register({
      name: 'Invitee Four',
      email,
      password: 'TestPass123',
      accountType: 'student',
      inviteToken: token,
    });
    const body = await json<{ error: string }>(registerRes);

    expect(registerRes.status).toBe(410);
    expect(body.error).toBe('GONE');
    expect(await profileByEmail(email)).toBeNull();
  });

  it('still activates the account when the organization is full', async () => {
    // Launch plan caps max_students at 5; manager + 4 members fills it.
    const full = await before({ role: 'manager', org: true, members: { count: 4 } });
    const fullOrgId = full.orgId!;
    createdOrgIds.push(fullOrgId);

    const supabase = createServiceClient();
    const { data: fullMemberRole } = await supabase
      .from('org_roles')
      .select('id')
      .eq('organization_id', fullOrgId)
      .eq('name', 'member')
      .single()
      .overrideTypes<{ id: string }, { merge: false }>();

    const email = uniqueEmail('full-org');
    mockUser(full.user);
    const inviteRes = await invitePost(
      createNextRequest(
        'http://localhost/api/v1/organization/invites',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, targetOrgRoleId: fullMemberRole!.id }),
        },
        { active_org_id: fullOrgId },
      ),
    );
    expect(inviteRes.status).toBe(201);

    const { data: invitation } = await supabase
      .from('invitations')
      .select('token')
      .eq('email', email)
      .eq('organization_id', fullOrgId)
      .single();

    const registerRes = await register({
      name: 'Invitee Five',
      email,
      password: 'TestPass123',
      accountType: 'student',
      inviteToken: invitation!.token,
    });
    // Registration always succeeds: a full org must never block sign-up.
    expect(registerRes.status).toBe(202);

    const profile = await profileByEmail(email);
    expect(profile).toBeTruthy();
    const { data: authUser } = await supabase.auth.admin.getUserById(profile!.id);

    mockActivation(authUser.user!);
    const callbackRes = await callbackGet(
      createNextRequest(
        'http://localhost/api/v1/auth/callback?token_hash=fake&type=signup&next=/login',
      ),
    );

    // Activation still redirects (login is not blocked), just without an org.
    expect(callbackRes.status).toBe(307);
    expect(callbackRes.headers.get('set-cookie')).toBeNull();
    expect(callbackRes.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);

    const { data: accepted } = await supabase
      .from('invitations')
      .select('is_accepted')
      .eq('token', invitation!.token)
      .single();
    expect(accepted?.is_accepted).toBe(false);

    const { data: membership } = await supabase
      .from('org_members')
      .select('user_id')
      .eq('organization_id', fullOrgId)
      .eq('user_id', profile!.id)
      .maybeSingle();
    expect(membership).toBeNull();
  });
});
