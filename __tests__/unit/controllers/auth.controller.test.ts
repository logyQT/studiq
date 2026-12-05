import { AccountType, type RequestContext } from '@studiq/authz';
import { AuthController } from '@studiq/server/controllers/auth.controller';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { failure, success } from '@studiq/server/lib/service-result';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import type { AuthService } from '@studiq/server/services/auth.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asService } from '#test/helpers/service-double';

type FailureResponse = Extract<ControllerResponse, { success: false }>;

const ctx: RequestContext = {
  traceId: 'test',
  userId: 'user-1',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '',
  method: 'PUT',
  groupIds: [],
  permissionScopes: {},
};

/**
 * The controller answers with a union. Tests assert the branch themselves first,
 * then read the payload through this view instead of casting the response to `any`.
 */
function envelope(response: ControllerResponse) {
  return response as {
    success: boolean;
    statusCode: number;
    data?: unknown;
    error?: FailureResponse['error'];
    details?: FailureResponse['details'];
  };
}

function createMockAuthService() {
  return {
    register: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    requestPasswordReset: vi.fn(),
    getProfile: vi.fn(),
    updateProfile: vi.fn(),
    updatePassword: vi.fn(),
  };
}

describe('AuthController', () => {
  let mockService: ReturnType<typeof createMockAuthService>;
  let controller: AuthController;

  beforeEach(() => {
    vi.clearAllMocks();
    mockService = createMockAuthService();
    controller = new AuthController(asService<AuthService>(mockService));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('register', () => {
    it('returns success when registration succeeds', async () => {
      mockService.register.mockResolvedValueOnce(success(undefined));

      const response = await controller.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
      });

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(202);
      expect(envelope(response).data).toEqual({ message: 'SUCCESS_ACTIVATION_LINK_SENT' });
    });

    it('returns UNPROCESSABLE_ENTITY for invalid input', async () => {
      const response = await controller.register({ name: '', email: 'bad', password: 'x' });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns error when service returns failure', async () => {
      mockService.register.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(envelope(response).error).toBe('INTERNAL_SERVER');
    });

    // #311: an invite token that died between the /join preview and submit maps
    // to 410 so the client can tell the invitee the link is no longer usable.
    it('maps a GONE invite token to 410', async () => {
      mockService.register.mockResolvedValueOnce(failure('GONE'));

      const response = await controller.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
        inviteToken: 'dead-token',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(410);
      expect(envelope(response).error).toBe('GONE');
    });

    // #303 / AUT-04: a whitespace-only name is not a name — the shared schema
    // must reject it before the service (and GoTrue) ever sees it.
    it('returns UNPROCESSABLE_ENTITY for a whitespace-only name (#303)', async () => {
      const response = await controller.register({
        name: '  ',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
      });

      expect(response.success).toBe(false);
      if (!response.success) {
        expect(response.statusCode).toBe(422);
        expect(response.error).toBe('UNPROCESSABLE_ENTITY');
        expect(response.details?.[0]?.path).toEqual(['name']);
        expect(response.details?.[0]?.message).toBe(ValidationErrorCode.NAME_REQUIRED);
      }
      expect(mockService.register).not.toHaveBeenCalled();
    });

    it('forwards the trimmed name to the service (#303)', async () => {
      mockService.register.mockResolvedValueOnce(success(undefined));

      await controller.register({
        name: '  Jan Kowalski  ',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
      });

      expect(mockService.register).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Jan Kowalski' }),
      );
    });

    it('refuses public registration on staging', async () => {
      vi.stubEnv('APP_ENV', 'staging');

      const response = await controller.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(403);
      expect(envelope(response).error).toBe('FORBIDDEN');
      expect(mockService.register).not.toHaveBeenCalled();
    });

    it('keeps invite registration open on staging', async () => {
      vi.stubEnv('APP_ENV', 'staging');
      mockService.register.mockResolvedValueOnce(success(undefined));

      const response = await controller.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
        inviteToken: 'live-token',
      });

      expect(response.success).toBe(true);
      expect(mockService.register).toHaveBeenCalledOnce();
    });

    it('refuses public registration when DISABLE_REGISTRATION is set', async () => {
      vi.stubEnv('APP_ENV', 'production');
      vi.stubEnv('DISABLE_REGISTRATION', '1');

      const response = await controller.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(403);
      expect(mockService.register).not.toHaveBeenCalled();
    });

    it('allows public registration outside staging', async () => {
      vi.stubEnv('APP_ENV', 'development');
      mockService.register.mockResolvedValueOnce(success(undefined));

      const response = await controller.register({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'SecurePass1',
        accountType: 'student',
      });

      expect(response.success).toBe(true);
      expect(mockService.register).toHaveBeenCalledOnce();
    });
  });

  // `PUT /api/v1/auth/profile` reuses `NameSchema`, so it gets the same
  // guarantee as the register form (#303).
  describe('updateProfile', () => {
    it('returns UNPROCESSABLE_ENTITY for a whitespace-only name (#303)', async () => {
      const response = await controller.updateProfile({ name: '   ' }, ctx);

      expect(response.success).toBe(false);
      if (!response.success) {
        expect(response.statusCode).toBe(422);
        expect(response.error).toBe('UNPROCESSABLE_ENTITY');
        expect(response.details?.[0]?.path).toEqual(['name']);
        expect(response.details?.[0]?.message).toBe(ValidationErrorCode.NAME_REQUIRED);
      }
      expect(mockService.updateProfile).not.toHaveBeenCalled();
    });

    it('forwards the trimmed name and the authenticated id to the service (#303)', async () => {
      mockService.updateProfile.mockResolvedValueOnce(success({ id: 'user-1' }));

      const response = await controller.updateProfile({ name: '  Jan Kowalski  ' }, ctx);

      expect(response.success).toBe(true);
      // The id is the request context's, never a value from the body (#1751).
      expect(mockService.updateProfile).toHaveBeenCalledWith('user-1', {
        name: 'Jan Kowalski',
      });
    });

    it('returns 403 when the profile write is refused by the database', async () => {
      mockService.updateProfile.mockResolvedValueOnce(failure('FORBIDDEN'));

      const response = await controller.updateProfile({ name: 'Jan Kowalski' }, ctx);

      expect(response.success).toBe(false);
      if (!response.success) {
        expect(response.statusCode).toBe(403);
        expect(response.error).toBe('FORBIDDEN');
      }
    });
  });

  describe('getProfile', () => {
    it('returns the signed-in account profile', async () => {
      mockService.getProfile.mockResolvedValueOnce(success({ fullName: 'Anna Nowak' }));

      const response = await controller.getProfile(ctx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(envelope(response).data).toEqual({ fullName: 'Anna Nowak' });
      expect(mockService.getProfile).toHaveBeenCalledWith('user-1');
    });

    it('returns error when the profile read fails', async () => {
      mockService.getProfile.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.getProfile(ctx);

      expect(response.success).toBe(false);
      if (!response.success) {
        expect(response.statusCode).toBe(500);
        expect(response.error).toBe('INTERNAL_SERVER');
      }
    });
  });

  describe('login', () => {
    const mockSession = { access_token: 'token', refresh_token: 'refresh' };
    const mockUser = { id: 'user-1', email: 'john@example.com' };

    it('returns user when login succeeds', async () => {
      mockService.login.mockResolvedValueOnce(success({ user: mockUser, session: mockSession }));

      const response = await controller.login({
        email: 'john@example.com',
        password: 'SecurePass1',
      });

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(envelope(response).data).toEqual({ user: mockUser, session: mockSession });
    });

    it('returns UNPROCESSABLE_ENTITY for invalid input', async () => {
      const response = await controller.login({ email: 'bad', password: '' });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns error when service returns failure', async () => {
      mockService.login.mockResolvedValueOnce(failure('UNAUTHORIZED'));

      const response = await controller.login({
        email: 'john@example.com',
        password: 'wrong',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(401);
      expect(envelope(response).error).toBe('UNAUTHORIZED');
    });
  });

  describe('logout', () => {
    it('returns success when logout succeeds', async () => {
      mockService.logout.mockResolvedValueOnce(success(undefined));

      const response = await controller.logout();

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
    });

    it('returns error when service returns failure', async () => {
      mockService.logout.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.logout();

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
    });
  });

  describe('requestPasswordReset', () => {
    it('returns success when reset email sent', async () => {
      mockService.requestPasswordReset.mockResolvedValueOnce(success(undefined));

      const response = await controller.requestPasswordReset({ email: 'john@example.com' });

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
    });

    it('returns UNPROCESSABLE_ENTITY for invalid email', async () => {
      const response = await controller.requestPasswordReset({ email: 'bad' });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
    });

    it('returns error when service returns failure', async () => {
      mockService.requestPasswordReset.mockResolvedValueOnce(failure('BAD_REQUEST'));

      const response = await controller.requestPasswordReset({ email: 'john@example.com' });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(400);
    });
  });

  describe('updatePassword', () => {
    it('returns success when password updated', async () => {
      mockService.updatePassword.mockResolvedValueOnce(success(undefined));

      const response = await controller.updatePassword({
        password: 'NewSecure1',
        confirmPassword: 'NewSecure1',
      });

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
    });

    it('forwards currentPassword to the service', async () => {
      mockService.updatePassword.mockResolvedValueOnce(success(undefined));

      await controller.updatePassword({
        currentPassword: 'pass',
        password: 'NewSecure1',
        confirmPassword: 'NewSecure1',
      });

      expect(mockService.updatePassword).toHaveBeenCalledWith({
        currentPassword: 'pass',
        password: 'NewSecure1',
      });
    });

    it('returns UNPROCESSABLE_ENTITY when currentPassword is empty', async () => {
      const response = await controller.updatePassword({
        currentPassword: '',
        password: 'NewSecure1',
        confirmPassword: 'NewSecure1',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(mockService.updatePassword).not.toHaveBeenCalled();
    });

    it('returns UNPROCESSABLE_ENTITY when passwords do not match', async () => {
      const response = await controller.updatePassword({
        password: 'NewSecure1',
        confirmPassword: 'Different1',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
    });

    it('returns 400 INVALID_CURRENT_PASSWORD when the current password is wrong', async () => {
      mockService.updatePassword.mockResolvedValueOnce(failure('INVALID_CURRENT_PASSWORD'));

      const response = await controller.updatePassword({
        currentPassword: 'WrongPass1',
        password: 'NewSecure1',
        confirmPassword: 'NewSecure1',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(400);
      expect(envelope(response).error).toBe('INVALID_CURRENT_PASSWORD');
    });

    it('returns UNPROCESSABLE_ENTITY when service returns same_password', async () => {
      mockService.updatePassword.mockResolvedValueOnce(failure('UNPROCESSABLE_ENTITY'));

      const response = await controller.updatePassword({
        password: 'OldSecure1',
        confirmPassword: 'OldSecure1',
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
    });
  });
});
