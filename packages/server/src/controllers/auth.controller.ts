import { type RequestContext } from '@studiq/authz';
import { isRegistrationEnabled } from '@studiq/server/lib/app-env';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { controllerResponse } from '@studiq/server/lib/controller-response';
import { wrapService } from '@studiq/server/lib/observability';
import { isFailure } from '@studiq/server/lib/service-result';
import {
  forgotPasswordSchema,
  LoginSchema,
  RegisterSchema,
  UpdateProfileSchema,
  updatePasswordSchema,
} from '@studiq/server/models/auth.model';
import { type AuthService, authService } from '@studiq/server/services/auth.service';

export class AuthController {
  constructor(private service: AuthService) {}

  async register(body: unknown): Promise<ControllerResponse> {
    const parsed = RegisterSchema.safeParse(body);

    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    // Staging is invite/seed only, and DISABLE_REGISTRATION can close signup in
    // any posture. An invite link carries a token and keeps working.
    if (!parsed.data.inviteToken && !isRegistrationEnabled()) {
      return controllerResponse.error('FORBIDDEN');
    }

    const result = await this.service.register(parsed.data);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success({ message: 'SUCCESS_ACTIVATION_LINK_SENT' }, 202);
  }

  async login(body: unknown): Promise<ControllerResponse> {
    const parsed = LoginSchema.safeParse(body);

    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    const result = await this.service.login(parsed.data);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success({ user: result.data.user, session: result.data.session });
  }

  async logout(): Promise<ControllerResponse> {
    const result = await this.service.logout();

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success({ message: 'SUCCESS_LOGOUT' });
  }

  async requestPasswordReset(body: unknown): Promise<ControllerResponse> {
    const parsed = forgotPasswordSchema.safeParse(body);

    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    const result = await this.service.requestPasswordReset(parsed.data.email);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success({ message: 'SUCCESS_PASSWORD_RESET_REQUESTED' });
  }

  async getProfile(ctx: RequestContext): Promise<ControllerResponse> {
    const result = await this.service.getProfile(ctx.userId);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async updateProfile(body: unknown, ctx: RequestContext): Promise<ControllerResponse> {
    const parsed = UpdateProfileSchema.safeParse(body);

    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    const result = await this.service.updateProfile(ctx.userId, parsed.data);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success({ user: result.data });
  }

  async updatePassword(body: unknown): Promise<ControllerResponse> {
    const parsed = updatePasswordSchema.safeParse(body);

    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    const result = await this.service.updatePassword({
      currentPassword: parsed.data.currentPassword,
      password: parsed.data.password,
    });

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success({ message: 'SUCCESS_PASSWORD_UPDATED' });
  }
}
export const authController = wrapService(new AuthController(authService), 'auth.controller');
