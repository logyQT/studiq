import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { useRealSupabase, mockSignedInUser, mockUser } from '#test/integration/helpers';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { POST as loginPost } from '@/app/(backend)/api/v1/auth/login/route';
import { POST as logoutPost } from '@/app/(backend)/api/v1/auth/logout/route';
import { POST as resetPost } from '@/app/(backend)/api/v1/auth/password/reset/route';
import { POST as updatePasswordPost } from '@/app/(backend)/api/v1/auth/password/update/route';
import { PUT as updateProfilePut } from '@/app/(backend)/api/v1/auth/profile/route';
import { POST as registerPost } from '@/app/(backend)/api/v1/auth/register/route';
import { GET as myProfileGet } from '@/app/(backend)/api/v1/me/profile/route';

const suiteId = crypto.randomUUID().slice(0, 8);

/** Success/error envelopes of the auth routes that the assertions below read. */
interface AuthBody {
  success: boolean;
  error?: string;
  data?: { message: string };
  issues?: {
    properties: Record<'name' | 'email' | 'password', { errors: string[] }>;
  };
}

/** A `PUT /api/v1/auth/profile` request, signed-in or not — the caller's session decides. */
function profilePut(name: string) {
  return updateProfilePut(
    createNextRequest('http://localhost/api/v1/auth/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  );
}

// Auth tests: register creates users with Date.now() emails (already unique).
// Login/logout/reset use a seeded account (read-only).
// Password/update uses mockUser (shared user, no DB mutation of shared state).

describe(`Auth Integration`, () => {
  // Login/logout/reset run against an account seeded by the tenant seeder.
  let teacher: TestUserFixture;

  beforeAll(async () => {
    teacher = await createTestUser({ role: 'educator' });
  });

  // Start with useRealSupabase (register/login need real Supabase).
  // Individual tests override with mockUser() as needed.

  beforeEach(() => {
    vi.clearAllMocks();
    useRealSupabase();
  });

  describe('POST /api/v1/auth/register', () => {
    it('registers a new user and returns 202', async () => {
      const uniqueEmail = `test-${suiteId}-${Date.now()}@example.com`;
      const req = createNextRequest('http://localhost/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: uniqueEmail,
          password: 'TestPass123',
          name: 'Test User',
          accountType: 'educator',
        }),
      });

      const response = await registerPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(202);
      expect(body.success).toBe(true);
    });

    it('returns 422 when email is invalid', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'not-an-email',
          password: 'TestPass123',
          name: 'Test User',
          accountType: 'educator',
        }),
      });

      const response = await registerPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
      expect(body.error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns 422 when password is too short', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'test@example.com',
          password: 'short',
          name: 'Test User',
          accountType: 'educator',
        }),
      });

      const response = await registerPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
    });

    it('assigns correct brand plan key via handle_new_user trigger', async () => {
      const { createServiceClient } = await import('@studiq/server/lib/supabase/service');
      const serviceClient = createServiceClient();
      const uniqueEmail = `plan-test-${suiteId}-${Date.now()}@example.com`;

      const req = createNextRequest('http://localhost/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: uniqueEmail,
          password: 'TestPass123',
          name: 'Plan Test',
          accountType: 'educator',
        }),
      });

      const response = await registerPost(req);
      expect(response.status).toBe(202);

      const { data: profile } = await serviceClient
        .from('profiles')
        .select('personal_plan_key')
        .eq('email', uniqueEmail)
        .single();

      expect(profile?.personal_plan_key).toBe('free');
    });

    it('mints no personal plan for a manager (ADR-0007)', async () => {
      const { createServiceClient } = await import('@studiq/server/lib/supabase/service');
      const serviceClient = createServiceClient();
      const uniqueEmail = `manager-plan-${suiteId}-${Date.now()}@example.com`;

      const req = createNextRequest('http://localhost/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: uniqueEmail,
          password: 'TestPass123',
          name: 'Manager Plan Test',
          accountType: 'manager',
        }),
      });

      const response = await registerPost(req);
      expect(response.status).toBe(202);

      const { data: profile } = await serviceClient
        .from('profiles')
        .select('personal_plan_key, account_type')
        .eq('email', uniqueEmail)
        .single();

      expect(profile?.account_type).toBe('manager');
      expect(profile?.personal_plan_key).toBeNull();
    });

    // #300 / AUT-05: a duplicate must not surface as 500 INTERNAL_SERVER.
    // The public route answers the same neutral 202 as a fresh registration so
    // it cannot be used to probe for existing accounts.
    it('returns 202 and creates no duplicate when the e-mail already exists', async () => {
      const { createServiceClient } = await import('@studiq/server/lib/supabase/service');
      const serviceClient = createServiceClient();
      const uniqueEmail = `dup-${suiteId}-${Date.now()}@example.com`;

      // A *confirmed* account is the case GoTrue rejects with 422
      // `user_already_exists`; an unconfirmed one would just resend the
      // confirmation mail instead.
      const { error: createError } = await serviceClient.auth.admin.createUser({
        email: uniqueEmail,
        password: 'TestPass123',
        email_confirm: true,
        app_metadata: { account_type: 'student' },
        user_metadata: { name: 'Existing Account' },
      });
      expect(createError).toBeNull();

      const response = await registerPost(
        createNextRequest('http://localhost/api/v1/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: uniqueEmail,
            password: 'OtherPass456',
            name: 'Duplicate Two',
            accountType: 'student',
          }),
        }),
      );
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(202);
      expect(body).toEqual({ success: true, data: { message: 'SUCCESS_ACTIVATION_LINK_SENT' } });
      expect(body).not.toHaveProperty('error');
      expect(response.headers.get('x-error-code')).toBeNull();

      const { count } = await serviceClient
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('email', uniqueEmail);

      expect(count).toBe(1);
    });

    // The register service skips the persona write when GoTrue answers an
    // existing address with an empty identities list. That guard was only
    // asserted against a mock; this drives it through real GoTrue.
    it('does not retype an existing unconfirmed account', async () => {
      const { createServiceClient } = await import('@studiq/server/lib/supabase/service');
      const serviceClient = createServiceClient();
      const uniqueEmail = `unconfirmed-${suiteId}-${Date.now()}@example.com`;

      const { data: created, error: createError } = await serviceClient.auth.admin.createUser({
        email: uniqueEmail,
        password: 'TestPass123',
        email_confirm: false,
        app_metadata: { account_type: 'student' },
        user_metadata: { name: 'Unconfirmed Account' },
      });
      expect(createError).toBeNull();

      // A second sign-up for an unconfirmed address resends the confirmation
      // and returns the obfuscated user (no identities), not an error.
      const response = await registerPost(
        createNextRequest('http://localhost/api/v1/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: uniqueEmail,
            password: 'OtherPass456',
            name: 'Unconfirmed Two',
            accountType: 'manager',
          }),
        }),
      );
      expect(response.status).toBe(202);

      const { data: profile } = await serviceClient
        .from('profiles')
        .select('account_type')
        .eq('email', uniqueEmail)
        .single();
      expect(profile?.account_type).toBe('student');

      const { data: fetched } = await serviceClient.auth.admin.getUserById(created.user!.id);
      expect(fetched.user?.app_metadata.account_type).toBe('student');
    });
  });

  // #303 / AUT-04: name is validated by the shared `NameSchema` for the form
  // and the API alike. Kept in its own describe so the #299 e-mail cases stay
  // untouched. A rejected name never reaches GoTrue, so no user is created.
  describe('name validation (#303)', () => {
    it('returns 422 when the register name is whitespace-only', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `ws-${suiteId}-${Date.now()}@example.com`,
          password: 'TestPass123',
          name: '  ',
          accountType: 'educator',
        }),
      });

      const response = await registerPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
      expect(body.error).toBe('UNPROCESSABLE_ENTITY');
      // `toNextResponse` treeifies the issues (see seats.test.ts).
      expect(body.issues!.properties.name.errors).toContain('VALIDATION_NAME_REQUIRED');
    });

    it('stores the trimmed name in the created profile', async () => {
      const { createServiceClient } = await import('@studiq/server/lib/supabase/service');
      const serviceClient = createServiceClient();
      const uniqueEmail = `trim-${suiteId}-${Date.now()}@example.com`;

      const response = await registerPost(
        createNextRequest('http://localhost/api/v1/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: uniqueEmail,
            password: 'TestPass123',
            name: '  Jan Kowalski  ',
            accountType: 'educator',
          }),
        }),
      );
      expect(response.status).toBe(202);

      const { data: profile } = await serviceClient
        .from('profiles')
        .select('full_name')
        .eq('email', uniqueEmail)
        .single();

      expect(profile?.full_name).toBe('Jan Kowalski');
    });

    // #302 / AUT-04: the shared rule must accept a hyphen and an apostrophe
    // end-to-end (API → GoTrue → handle_new_user → profiles.full_name), not
    // only in the register form's client-side resolver.
    it('accepts and stores hyphenated/apostrophised names (#302)', async () => {
      const { createServiceClient } = await import('@studiq/server/lib/supabase/service');
      const serviceClient = createServiceClient();
      const names = ['Anna-Maria Nowak', "Jan O'Brien"];

      for (const [index, name] of names.entries()) {
        const uniqueEmail = `name-${suiteId}-${index}-${Date.now()}@example.com`;

        const response = await registerPost(
          createNextRequest('http://localhost/api/v1/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: uniqueEmail,
              password: 'TestPass123',
              name,
              accountType: 'educator',
            }),
          }),
        );
        expect(response.status, name).toBe(202);

        const { data: profile } = await serviceClient
          .from('profiles')
          .select('full_name')
          .eq('email', uniqueEmail)
          .single();

        expect(profile?.full_name, name).toBe(name);
      }
    });
  });

  // #1751: a rename must reach `profiles.full_name` — the name every roster
  // reads — and stay scoped to the authenticated user.
  describe('PUT /api/v1/auth/profile', () => {
    it('writes the caller profile row, keeps the metadata in step and leaves another row unchanged', async () => {
      const [caller, other] = await Promise.all([
        createTestUser({ role: 'student', name: 'Old Caller' }),
        createTestUser({ role: 'student', name: 'Other Student' }),
      ]);
      await mockSignedInUser(caller);

      const response = await profilePut('Anna Nowak');
      expect(response.status, await response.clone().text()).toBe(200);

      const service = createTypedServiceClient();
      const { data: rows } = await service
        .from('profiles')
        .select('id, full_name')
        .in('id', [caller.id, other.id]);
      const fullNameById = new Map((rows ?? []).map((row) => [row.id, row.full_name]));

      expect(fullNameById.get(caller.id)).toBe('Anna Nowak');
      expect(fullNameById.get(other.id), 'another profile row is untouched').toBe('Other Student');

      const { data: updated } = await service.auth.admin.getUserById(caller.id);
      expect(updated.user?.user_metadata.name, 'the metadata write stays for /auth/me').toBe(
        'Anna Nowak',
      );
    });

    it('returns success for a repeated save and keeps writing only the caller row (AC6)', async () => {
      const caller = await createTestUser({ role: 'student', name: 'Old Caller' });
      await mockSignedInUser(caller);

      expect((await profilePut('Same Name')).status).toBe(200);
      expect((await profilePut('Same Name')).status).toBe(200);

      const { data: profile } = await createTypedServiceClient()
        .from('profiles')
        .select('full_name')
        .eq('id', caller.id)
        .single();
      expect(profile?.full_name).toBe('Same Name');
    });

    it('serves the signed-in name from GET /api/v1/me/profile', async () => {
      const caller = await createTestUser({ role: 'student', name: 'Anna Nowak' });
      await mockSignedInUser(caller);

      const response = await myProfileGet(createNextRequest('http://localhost/api/v1/me/profile'));
      expect(response.status, await response.clone().text()).toBe(200);

      const body = await json<{ data: { fullName: string | null } }>(response);
      expect(body.data.fullName).toBe('Anna Nowak');
    });
  });

  describe('POST /api/v1/auth/login', () => {
    it('logs in with valid credentials and returns 200', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: teacher.email,
          password: teacher.password,
        }),
      });

      const response = await loginPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
    });

    it('returns 401 with wrong password', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: teacher.email,
          password: 'wrongpassword',
        }),
      });

      const response = await loginPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(401);
      expect(body.success).toBe(false);
    });

    it('returns 422 when email is missing', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'TestPass123' }),
      });

      const response = await loginPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
    });

    it('reports an empty email as required, not invalid (#299)', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: '', password: 'pass' }),
      });

      const response = await loginPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(422);
      expect(body.issues!.properties.email.errors).toEqual(['VALIDATION_EMAIL_REQUIRED']);
    });
  });

  describe('POST /api/v1/auth/logout', () => {
    it('returns 200 on logout', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/logout', { method: 'POST' });
      const response = await logoutPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
    });
  });

  describe('POST /api/v1/auth/password/reset', () => {
    it('accepts password reset request and returns 200', async () => {
      // Use a unique email per suite run to avoid Supabase Auth's per-email
      // rate limit on password recovery (over_email_send_rate_limit).
      mockUser(null);

      const req = createNextRequest('http://localhost/api/v1/auth/password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `reset-test-${suiteId}@dev.local` }),
      });

      const response = await resetPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
    });

    it('returns 422 when email is invalid', async () => {
      const req = createNextRequest('http://localhost/api/v1/auth/password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email' }),
      });

      const response = await resetPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
    });
  });

  describe('POST /api/v1/auth/password/update', () => {
    it('returns 422 when passwords do not match', async () => {
      mockUser(teacher);

      const req = createNextRequest('http://localhost/api/v1/auth/password/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'NewPass123',
          confirmPassword: 'DifferentPass123',
        }),
      });

      const response = await updatePasswordPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
    });

    it('lists every violated password rule in the issues tree', async () => {
      mockUser(teacher);

      const req = createNextRequest('http://localhost/api/v1/auth/password/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'abcdefgh',
          confirmPassword: 'abcdefgh',
        }),
      });

      const response = await updatePasswordPost(req);
      const body = await json<AuthBody>(response);

      expect(response.status).toBe(422);
      expect(body.error).toBe('UNPROCESSABLE_ENTITY');
      expect(body.issues!.properties.password.errors).toEqual([
        'VALIDATION_PASSWORD_MISSING_UPPERCASE',
        'VALIDATION_PASSWORD_MISSING_NUMBER',
      ]);
    });
  });

  // #301: the whole auth surface must satisfy the request observability
  // contract — every response carries `x-trace-id`, so a failed login or a
  // register 500 can be correlated with Tempo/Loki. Kept in its own describe
  // block so the assertions are independent of the per-endpoint cases above.
  describe('x-trace-id correlation (#301)', () => {
    const TRACE_ID = /^[0-9a-f]{32}$/;

    it('register 202 and 422 both carry x-trace-id', async () => {
      const ok = await registerPost(
        createNextRequest('http://localhost/api/v1/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `trace-${suiteId}-${Date.now()}@example.com`,
            password: 'TestPass123',
            name: 'Trace User',
            accountType: 'student',
          }),
        }),
      );
      expect(ok.status).toBe(202);
      expect(ok.headers.get('x-trace-id')).toMatch(TRACE_ID);

      const invalid = await registerPost(
        createNextRequest('http://localhost/api/v1/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'not-an-email',
            password: 'TestPass123',
            name: 'Trace User',
            accountType: 'student',
          }),
        }),
      );
      expect(invalid.status).toBe(422);
      expect(invalid.headers.get('x-trace-id')).toMatch(TRACE_ID);
    });

    it('login 200 and 401 both carry x-trace-id', async () => {
      const ok = await loginPost(
        createNextRequest('http://localhost/api/v1/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: teacher.email,
            password: teacher.password,
          }),
        }),
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get('x-trace-id')).toMatch(TRACE_ID);

      const denied = await loginPost(
        createNextRequest('http://localhost/api/v1/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: teacher.email,
            password: 'wrongpassword',
          }),
        }),
      );
      expect(denied.status).toBe(401);
      expect(denied.headers.get('x-trace-id')).toMatch(TRACE_ID);
      expect(denied.headers.get('x-error-code')).toBe('UNAUTHORIZED');
    });

    it('logout 200 carries x-trace-id', async () => {
      const response = await logoutPost(
        createNextRequest('http://localhost/api/v1/auth/logout', { method: 'POST' }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('x-trace-id')).toMatch(TRACE_ID);
    });

    it('password reset 200 and 422 both carry x-trace-id', async () => {
      mockUser(null);

      const ok = await resetPost(
        createNextRequest('http://localhost/api/v1/auth/password/reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: `trace-reset-${suiteId}-${Date.now()}@example.com` }),
        }),
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get('x-trace-id')).toMatch(TRACE_ID);

      const invalid = await resetPost(
        createNextRequest('http://localhost/api/v1/auth/password/reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'not-an-email' }),
        }),
      );
      expect(invalid.status).toBe(422);
      expect(invalid.headers.get('x-trace-id')).toMatch(TRACE_ID);
    });
  });
});
