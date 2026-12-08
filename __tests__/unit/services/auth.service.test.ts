import { AppError } from '@studiq/server/lib/errors';
import { failure, success } from '@studiq/server/lib/service-result';
import { AuthService } from '@studiq/server/services/auth.service';
import { InvitationService } from '@studiq/server/services/invitation.service';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { firstCall, firstRecorded } from '#test/mocks/recorded';

/** Only these two invitation methods are reached; the client factory stays unused. */
function stubInvitationService() {
  return Object.assign(new InvitationService(() => Promise.reject(new Error('unused'))), {
    getInvitationByToken: vi.fn(),
    acceptInvitationForUser: vi.fn(),
  });
}

const now = () => Math.floor(Date.now() / 1000);

type WriteError = { code: string; message: string };

/**
 * The `update({…}).eq(…)` builder of the service-role client. Awaiting the
 * chain destructures its result, so the builder carries the `error` it resolves.
 */
function updateBuilder(error: WriteError | null = null) {
  const update = vi.fn();
  const eq = vi.fn();
  const builder = { update, eq, error };
  update.mockReturnValue(builder);
  eq.mockReturnValue(builder);
  return { builder, update, eq };
}

/** The `select(…).eq(…).maybeSingle()` builder of the user-scoped client. */
function profileReader(
  row: { full_name: string | null } | null,
  error: { code: string; message: string } | null = null,
) {
  const select = vi.fn();
  const eq = vi.fn();
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error });
  const builder: Record<string, unknown> = {};
  builder.select = select.mockReturnValue(builder);
  builder.eq = eq.mockReturnValue(builder);
  builder.maybeSingle = maybeSingle;
  return { builder, select, eq, maybeSingle };
}

describe('AuthService', () => {
  // `signUp` carries its argument type so the metadata assertions stay typed.
  let mock: ReturnType<typeof mockSupabaseClient> & {
    auth: ReturnType<typeof mockSupabaseClient>['auth'] & {
      signUp: Mock<(args: { options: { data: Record<string, unknown> } }) => Promise<unknown>>;
    };
  };
  let service: AuthService;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    service = new AuthService(() => Promise.resolve(mock));
  });

  describe('register', () => {
    it('calls signUp with correct data', async () => {
      mock.auth.signUp.mockResolvedValueOnce({
        data: {
          user: {
            id: '00000000-0000-0000-0000-000000000001',
            app_metadata: {},
          },
        },
        error: null,
      });

      const result = await service.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
      });

      expect(result.success).toBe(true);
      expect(mock.auth.signUp).toHaveBeenCalledWith({
        email: 'john@example.com',
        password: 'SecurePass1',
        options: {
          data: {
            name: 'John Doe',
            account_type: undefined,
          },
        },
      });
    });

    it.each([
      ['https://evil.example', undefined],
      ['start-quiz', 'start-quiz'],
    ])('stores the intent %s in the sign-up metadata as %s', async (intent, stored) => {
      mock.auth.signUp.mockResolvedValueOnce({ data: {}, error: null });

      await service.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        intent,
      });

      expect(firstCall(mock.auth.signUp)[0].options.data.signup_intent).toBe(stored);
    });

    it('returns neutral success for an already-registered e-mail', async () => {
      mock.auth.signUp.mockResolvedValueOnce({
        data: {},
        error: { status: 422, code: 'user_already_exists', message: 'User already registered' },
      });

      const result = await service.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
      });

      // #300: identical in every environment — the endpoint must not reveal
      // whether the address is taken.
      expect(result.success).toBe(true);
    });

    // ADR-0016 §4.5: the trigger no longer trusts the client-supplied type, so
    // the route writes the persona it validated through the service role.
    it('writes the validated persona through the service role for a new account', async () => {
      const userId = '00000000-0000-0000-0000-0000000000aa';
      mock.auth.signUp.mockResolvedValueOnce({
        data: {
          user: {
            id: userId,
            identities: [{ id: 'identity-1' }],
            app_metadata: { provider: 'email' },
          },
        },
        error: null,
      });
      const admin = mockSupabaseClient();
      const updateUserById = vi.fn().mockResolvedValue({ data: { user: null }, error: null });
      Object.assign(admin.auth, { admin: { updateUserById } });
      const typedService = new AuthService(
        () => Promise.resolve(mock),
        undefined,
        () => admin,
      );

      const result = await typedService.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'educator',
      });

      expect(result.success).toBe(true);
      // The write merges the current claim object; the admin panel does the
      // same, and a bare replacement would drop `provider`/`providers`.
      expect(updateUserById).toHaveBeenCalledWith(userId, {
        app_metadata: { provider: 'email', account_type: 'educator' },
      });
    });

    it('does not retype an existing address (empty identities)', async () => {
      mock.auth.signUp.mockResolvedValueOnce({
        data: {
          user: {
            id: '00000000-0000-0000-0000-0000000000bb',
            identities: [],
            app_metadata: {},
          },
        },
        error: null,
      });
      const admin = mockSupabaseClient();
      const updateUserById = vi.fn().mockResolvedValue({ data: { user: null }, error: null });
      Object.assign(admin.auth, { admin: { updateUserById } });
      const typedService = new AuthService(
        () => Promise.resolve(mock),
        undefined,
        () => admin,
      );

      const result = await typedService.register({
        name: 'John Doe',
        email: 'taken@example.com',
        password: 'SecurePass1',
        accountType: 'manager',
      });

      expect(result.success).toBe(true);
      expect(updateUserById).not.toHaveBeenCalled();
    });

    // Real GoTrue resends to an unconfirmed address and returns the existing
    // user *with* its identities, so the identities list alone does not guard.
    it('does not retype an existing unconfirmed address (identities present)', async () => {
      mock.auth.signUp.mockResolvedValueOnce({
        data: {
          user: {
            id: '00000000-0000-0000-0000-0000000000cc',
            identities: [{ id: 'identity-1' }],
            app_metadata: { account_type: 'student', provider: 'email' },
          },
        },
        error: null,
      });
      const admin = mockSupabaseClient();
      const updateUserById = vi.fn().mockResolvedValue({ data: { user: null }, error: null });
      Object.assign(admin.auth, { admin: { updateUserById } });
      const typedService = new AuthService(
        () => Promise.resolve(mock),
        undefined,
        () => admin,
      );

      const result = await typedService.register({
        name: 'John Doe',
        email: 'unconfirmed@example.com',
        password: 'SecurePass1',
        accountType: 'manager',
      });

      expect(result.success).toBe(true);
      expect(updateUserById).not.toHaveBeenCalled();
    });

    it('returns neutral success when only the legacy message is present', async () => {
      mock.auth.signUp.mockResolvedValueOnce({
        data: {},
        error: { status: 400, message: 'User already registered' },
      });

      const result = await service.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
      });

      expect(result.success).toBe(true);
    });

    it('does not mask other 422 sign-up errors', async () => {
      mock.auth.signUp.mockResolvedValueOnce({
        data: {},
        error: { status: 422, code: 'weak_password', message: 'Password is too weak' },
      });

      const result = await service.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
      });

      // A bare `status === 422` check would report "activation link sent" for a
      // registration that never happened; only the duplicate is neutralised.
      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('throws INTERNAL_SERVER when signUp fails unexpectedly', async () => {
      mock.auth.signUp.mockResolvedValueOnce({
        data: {},
        error: { status: 500, code: 'unexpected_failure', message: 'Server error' },
      });

      const result = await service.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  // #311 / ONB-08: the invite link must survive registration and be accepted
  // after the e-mail is verified, otherwise the invitee stays standalone.
  describe('register with an invitation token', () => {
    let invites: ReturnType<typeof stubInvitationService>;

    const registration = {
      name: 'John Doe',
      email: 'invitee@example.com',
      password: 'SecurePass1',
      accountType: 'student' as const,
    };

    const preview = {
      email: 'invitee@example.com',
      organizationId: 'org-1',
      organizationName: 'WSB Merito',
      targetRole: 'role-member',
      orgRoleName: 'member',
    };

    beforeEach(() => {
      invites = stubInvitationService();
      service = new AuthService(() => Promise.resolve(mock), invites);
    });

    it('leaves a plain registration untouched', async () => {
      mock.auth.signUp.mockResolvedValueOnce({ data: {}, error: null });

      const result = await service.register(registration);

      expect(result.success).toBe(true);
      expect(invites.getInvitationByToken).not.toHaveBeenCalled();
      expect(mock.auth.signUp).toHaveBeenCalledWith({
        email: 'invitee@example.com',
        password: 'SecurePass1',
        options: { data: { name: 'John Doe', account_type: 'student' } },
      });
      expect(firstCall(mock.auth.signUp)[0].options.data).not.toHaveProperty('invite_token');
    });

    it('stores a usable token in the sign-up metadata', async () => {
      // E-mail comparison is case-insensitive: the address is stored as typed
      // by the manager, the form may normalize it.
      invites.getInvitationByToken.mockResolvedValueOnce(success(preview));
      mock.auth.signUp.mockResolvedValueOnce({ data: {}, error: null });

      const result = await service.register({ ...registration, inviteToken: 'tok-1' });

      expect(result.success).toBe(true);
      expect(invites.getInvitationByToken).toHaveBeenCalledWith('tok-1');
      expect(mock.auth.signUp).toHaveBeenCalledWith({
        email: 'invitee@example.com',
        password: 'SecurePass1',
        options: {
          data: { name: 'John Doe', account_type: 'student', invite_token: 'tok-1' },
        },
      });
    });

    it('does not create an account when the invitation is gone', async () => {
      invites.getInvitationByToken.mockResolvedValueOnce(failure('GONE'));

      const result = await service.register({ ...registration, inviteToken: 'dead' });

      expect(result).toEqual({ success: false, error: 'GONE' });
      expect(mock.auth.signUp).not.toHaveBeenCalled();
    });

    it('propagates NOT_FOUND for an unknown token', async () => {
      invites.getInvitationByToken.mockResolvedValueOnce(failure('NOT_FOUND'));

      const result = await service.register({ ...registration, inviteToken: 'unknown' });

      expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
      expect(mock.auth.signUp).not.toHaveBeenCalled();
    });

    it('rejects a token issued to a different address without creating an account', async () => {
      invites.getInvitationByToken.mockResolvedValueOnce(
        success({ ...preview, email: 'someone-else@example.com' }),
      );

      const result = await service.register({ ...registration, inviteToken: 'foreign' });

      expect(result).toEqual({ success: false, error: 'BAD_REQUEST' });
      expect(mock.auth.signUp).not.toHaveBeenCalled();
    });
  });

  // #311: the callback calls this after verifyOtp; it must never block
  // activation/login, and it must not bypass the accept authorization.
  describe('claimInvitation', () => {
    let invites: ReturnType<typeof stubInvitationService>;

    const user = { id: 'user-1', user_metadata: { invite_token: 'tok-1' } };
    const membership = { id: 'org-1', name: 'WSB Merito', orgRoleId: 'role-member' };

    beforeEach(() => {
      invites = stubInvitationService();
      service = new AuthService(() => Promise.resolve(mock), invites);
    });

    it('returns null without calling the invitation service when no token was carried', async () => {
      expect(await service.claimInvitation({ id: 'user-1', user_metadata: {} })).toBeNull();
      expect(
        await service.claimInvitation({ id: 'user-1', user_metadata: { invite_token: '  ' } }),
      ).toBeNull();
      expect(invites.acceptInvitationForUser).not.toHaveBeenCalled();
    });

    it('accepts the invitation for the verified user and returns the org id', async () => {
      invites.acceptInvitationForUser.mockResolvedValueOnce(success(membership));

      const result = await service.claimInvitation(user);

      expect(result).toEqual({ orgId: 'org-1' });
      expect(invites.acceptInvitationForUser).toHaveBeenCalledWith('user-1', 'tok-1');
    });

    it('returns null when the invitation cannot be accepted', async () => {
      invites.acceptInvitationForUser.mockResolvedValueOnce(failure('GONE'));

      expect(await service.claimInvitation(user)).toBeNull();
    });

    it('swallows a thrown usage-limit error so activation still succeeds', async () => {
      invites.acceptInvitationForUser.mockRejectedValueOnce(new AppError('USAGE_LIMIT_EXCEEDED'));

      await expect(service.claimInvitation(user)).resolves.toBeNull();
    });
  });

  describe('login', () => {
    it('returns user when credentials are valid', async () => {
      const mockUser = { id: 'user-1', email: 'john@example.com' };
      mock.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: mockUser, session: { access_token: 'token' } },
        error: null,
      });

      const result = await service.login({
        email: 'john@example.com',
        password: 'SecurePass1',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.user).toEqual(mockUser);
      }
    });

    it('throws UNAUTHORIZED when credentials are invalid', async () => {
      mock.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: null },
        error: { message: 'Invalid credentials' },
      });

      const result = await service.login({ email: 'john@example.com', password: 'wrong' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNAUTHORIZED');
    });

    it('throws INTERNAL_SERVER when user is null after successful login', async () => {
      mock.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: null },
        error: null,
      });

      const result = await service.login({ email: 'john@example.com', password: 'SecurePass1' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('logout', () => {
    it('calls signOut with local scope', async () => {
      mock.auth.signOut.mockResolvedValueOnce({ error: null });

      const result = await service.logout();

      expect(result.success).toBe(true);
      expect(mock.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    });

    it('throws INTERNAL_SERVER when signOut fails', async () => {
      mock.auth.signOut.mockResolvedValueOnce({ error: { message: 'error' } });

      const result = await service.logout();

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('requestPasswordReset', () => {
    it('calls resetPasswordForEmail', async () => {
      mock.auth.resetPasswordForEmail.mockResolvedValueOnce({ error: null });

      const result = await service.requestPasswordReset('john@example.com');

      expect(result.success).toBe(true);
      expect(mock.auth.resetPasswordForEmail).toHaveBeenCalledWith('john@example.com');
    });

    it('throws BAD_REQUEST when reset fails', async () => {
      mock.auth.resetPasswordForEmail.mockResolvedValueOnce({
        error: { message: 'error' },
      });

      const result = await service.requestPasswordReset('john@example.com');

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
    });
  });

  describe('updatePassword', () => {
    const user = { id: 'user-1', email: 'john@example.com' };

    it('verifies the current password before updating it', async () => {
      mock.auth.getUser.mockResolvedValueOnce({ data: { user }, error: null });
      mock.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user, session: { access_token: 'token' } },
        error: null,
      });
      mock.auth.updateUser.mockResolvedValueOnce({ error: null });

      const result = await service.updatePassword({
        currentPassword: 'OldPass1',
        password: 'NewSecure1',
      });

      expect(result.success).toBe(true);
      expect(mock.auth.signInWithPassword).toHaveBeenCalledWith({
        email: 'john@example.com',
        password: 'OldPass1',
      });
      expect(mock.auth.updateUser).toHaveBeenCalledWith({ password: 'NewSecure1' });
      expect(mock.auth.signInWithPassword.mock.invocationCallOrder[0]).toBeLessThan(
        firstRecorded(mock.auth.updateUser.mock.invocationCallOrder, 'the updateUser call order'),
      );
    });

    it('returns INVALID_CURRENT_PASSWORD and keeps the password when it is wrong', async () => {
      mock.auth.getUser.mockResolvedValueOnce({ data: { user }, error: null });
      mock.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: null, session: null },
        error: { code: 'invalid_credentials', message: 'Invalid login credentials', status: 400 },
      });

      const result = await service.updatePassword({
        currentPassword: 'WrongPass1',
        password: 'NewSecure1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('INVALID_CURRENT_PASSWORD');
      expect(mock.auth.updateUser).not.toHaveBeenCalled();
    });

    it('returns RATE_LIMITED when the re-authentication is rate limited', async () => {
      mock.auth.getUser.mockResolvedValueOnce({ data: { user }, error: null });
      mock.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: null, session: null },
        error: {
          code: 'over_request_rate_limit',
          message: 'Too many requests',
          status: 429,
        },
      });

      const result = await service.updatePassword({
        currentPassword: 'OldPass1',
        password: 'NewSecure1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('RATE_LIMITED');
      expect(mock.auth.updateUser).not.toHaveBeenCalled();
    });

    it('returns UNAUTHORIZED when the session has no e-mail', async () => {
      mock.auth.getUser.mockResolvedValueOnce({ data: { user: { id: 'user-1' } }, error: null });

      const result = await service.updatePassword({
        currentPassword: 'OldPass1',
        password: 'NewSecure1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNAUTHORIZED');
      expect(mock.auth.signInWithPassword).not.toHaveBeenCalled();
      expect(mock.auth.updateUser).not.toHaveBeenCalled();
    });

    it('allows the reset flow with a fresh otp session', async () => {
      mock.auth.getClaims.mockResolvedValueOnce({
        data: { claims: { amr: [{ method: 'otp', timestamp: now() - 60 }] } },
        error: null,
      });
      mock.auth.updateUser.mockResolvedValueOnce({ error: null });

      const result = await service.updatePassword({ password: 'NewSecure1' });

      expect(result.success).toBe(true);
      expect(mock.auth.signInWithPassword).not.toHaveBeenCalled();
      expect(mock.auth.updateUser).toHaveBeenCalledWith({ password: 'NewSecure1' });
    });

    it('rejects the reset flow when the session was not established via otp', async () => {
      mock.auth.getClaims.mockResolvedValueOnce({
        data: { claims: { amr: [{ method: 'password', timestamp: now() - 60 }] } },
        error: null,
      });

      const result = await service.updatePassword({ password: 'NewSecure1' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
      expect(mock.auth.updateUser).not.toHaveBeenCalled();
    });

    it('rejects a stale otp session', async () => {
      mock.auth.getClaims.mockResolvedValueOnce({
        data: { claims: { amr: [{ method: 'otp', timestamp: now() - 31 * 60 }] } },
        error: null,
      });

      const result = await service.updatePassword({ password: 'NewSecure1' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
      expect(mock.auth.updateUser).not.toHaveBeenCalled();
    });

    it('rejects when the claims cannot be read', async () => {
      mock.auth.getClaims.mockResolvedValueOnce({ data: null, error: { message: 'no session' } });

      const result = await service.updatePassword({ password: 'NewSecure1' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
      expect(mock.auth.updateUser).not.toHaveBeenCalled();
    });

    it('rejects when the claims carry no session data', async () => {
      mock.auth.getClaims.mockResolvedValueOnce({ data: null, error: null });

      const result = await service.updatePassword({ password: 'NewSecure1' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
    });

    it('rejects a string-only amr claim (no timestamp to prove freshness)', async () => {
      mock.auth.getClaims.mockResolvedValueOnce({
        data: { claims: { amr: ['otp'] } },
        error: null,
      });

      const result = await service.updatePassword({ password: 'NewSecure1' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
      expect(mock.auth.updateUser).not.toHaveBeenCalled();
    });

    it('throws UNPROCESSABLE_ENTITY when same password', async () => {
      mock.auth.getUser.mockResolvedValueOnce({ data: { user }, error: null });
      mock.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user, session: { access_token: 'token' } },
        error: null,
      });
      mock.auth.updateUser.mockResolvedValueOnce({
        error: { code: 'same_password' },
      });

      const result = await service.updatePassword({
        currentPassword: 'OldPass1',
        password: 'OldPass1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('throws BAD_REQUEST when update fails with generic error', async () => {
      mock.auth.getUser.mockResolvedValueOnce({ data: { user }, error: null });
      mock.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user, session: { access_token: 'token' } },
        error: null,
      });
      mock.auth.updateUser.mockResolvedValueOnce({
        error: { message: 'Generic error' },
      });

      const result = await service.updatePassword({
        currentPassword: 'OldPass1',
        password: 'NewSecure1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
    });
  });

  // #1751: profiles.full_name is the account name every roster reads, so the save
  // must write it for the authenticated id — never the metadata write alone.
  describe('updateProfile', () => {
    let admin: ReturnType<typeof mockSupabaseClient>;

    beforeEach(() => {
      admin = mockSupabaseClient();
      service = new AuthService(
        () => Promise.resolve(mock),
        undefined,
        () => admin,
      );
    });

    it('writes the profile row for the caller and keeps the metadata in step', async () => {
      const profile = updateBuilder();
      admin.from.mockReturnValueOnce(profile.builder);
      mock.auth.updateUser.mockResolvedValueOnce({
        data: { user: { id: 'user-1' } },
        error: null,
      });

      const result = await service.updateProfile('user-1', { name: 'Anna Nowak' });

      expect(result).toEqual(success({ id: 'user-1' }));
      expect(admin.from).toHaveBeenCalledWith('profiles');
      expect(profile.update).toHaveBeenCalledWith({ full_name: 'Anna Nowak' });
      expect(profile.eq).toHaveBeenCalledWith('id', 'user-1');
      expect(mock.auth.updateUser).toHaveBeenCalledWith({ data: { name: 'Anna Nowak' } });
      // The user-scoped client cannot write profiles; the row goes through the admin client.
      expect(mock.from).not.toHaveBeenCalledWith('profiles');
    });

    it('scopes a repeated save to the same caller and reports success (AC6)', async () => {
      const first = updateBuilder();
      const second = updateBuilder();
      admin.from.mockReturnValueOnce(first.builder).mockReturnValueOnce(second.builder);
      mock.auth.updateUser.mockResolvedValue({
        data: { user: { id: 'user-1' } },
        error: null,
      });

      const firstSave = await service.updateProfile('user-1', { name: 'Anna Nowak' });
      const secondSave = await service.updateProfile('user-1', { name: 'Anna Nowak' });

      expect(firstSave.success).toBe(true);
      expect(secondSave.success).toBe(true);
      expect(first.eq).toHaveBeenCalledWith('id', 'user-1');
      expect(second.eq).toHaveBeenCalledWith('id', 'user-1');
    });

    it('fails the save and skips the metadata write when the profile row cannot be written', async () => {
      const profile = updateBuilder({ code: '42501', message: 'permission denied' });
      admin.from.mockReturnValueOnce(profile.builder);

      const result = await service.updateProfile('user-1', { name: 'Anna Nowak' });

      expect(result).toEqual({ success: false, error: 'FORBIDDEN' });
      expect(mock.auth.updateUser).not.toHaveBeenCalled();
    });

    it('reports success when the profile row is written but the metadata write fails', async () => {
      const profile = updateBuilder();
      admin.from.mockReturnValueOnce(profile.builder);
      mock.auth.updateUser.mockResolvedValueOnce({
        data: { user: null },
        error: { code: 'unexpected_failure', message: 'GoTrue is down' },
      });
      mock.auth.getUser.mockResolvedValueOnce({
        data: { user: { id: 'user-1', email: 'john@example.com' } },
        error: null,
      });

      const result = await service.updateProfile('user-1', { name: 'Anna Nowak' });

      // The profile row is the source of truth, so the save is not reported failed.
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data?.id).toBe('user-1');
      }
    });
  });

  describe('getProfile', () => {
    it('reads the signed-in row by id', async () => {
      const reader = profileReader({ full_name: 'Anna Nowak' });
      mock.from.mockReturnValueOnce(reader.builder);

      const result = await service.getProfile('user-1');

      expect(result).toEqual(success({ fullName: 'Anna Nowak' }));
      expect(mock.from).toHaveBeenCalledWith('profiles');
      expect(reader.select).toHaveBeenCalledWith('full_name');
      expect(reader.eq).toHaveBeenCalledWith('id', 'user-1');
      expect(reader.maybeSingle).toHaveBeenCalledOnce();
    });

    it('answers null when the row carries no name', async () => {
      const reader = profileReader({ full_name: null });
      mock.from.mockReturnValueOnce(reader.builder);

      expect(await service.getProfile('user-1')).toEqual(success({ fullName: null }));
    });

    it('answers null when no row is visible', async () => {
      const reader = profileReader(null);
      mock.from.mockReturnValueOnce(reader.builder);

      expect(await service.getProfile('user-1')).toEqual(success({ fullName: null }));
    });

    it('maps a read failure', async () => {
      const reader = profileReader(null, { code: '42501', message: 'permission denied' });
      mock.from.mockReturnValueOnce(reader.builder);

      expect(await service.getProfile('user-1')).toEqual({ success: false, error: 'FORBIDDEN' });
    });
  });
});
