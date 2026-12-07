import { isSignupIntent } from '@studiq/server/lib/signup-intent';
import { AppError } from '@studiq/server/lib/errors';
import { log, warn } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  AccountProfile,
  LoginInput,
  RegisterInput,
  User,
} from '@studiq/server/models/auth.model';
import {
  // Aliased: the constructor parameter below shadows the barrel name, and a
  // self-referencing default would be a TDZ error at module init.
  invitationService as defaultInvitationService,
  type InvitationService,
} from '@studiq/server/services/invitation.service';
import type { AuthError, Session, SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * GoTrue reports a sign-up for an existing e-mail as `user_already_exists`
 * (422); older gateways only carry the message. Deliberately *not*
 * `status === 422`: weak passwords / disabled sign-ups / invalid addresses are
 * 4xx too and must not be reported to the user as "activation link sent" (#300).
 */
function isExistingEmail(error: AuthError): boolean {
  return (
    error.code === 'user_already_exists' ||
    error.code === 'email_exists' ||
    error.message.toLowerCase().includes('already registered')
  );
}

export class AuthService {
  /**
   * How long a session established by verifying an e-mail token (recovery link)
   * may be used to set a password without re-entering the current one.
   */
  private static readonly OTP_SESSION_MAX_AGE_SECONDS = 30 * 60;

  constructor(
    private clientFactory: () => Promise<SupabaseClient<Database>>,
    private invitationService: InvitationService = defaultInvitationService,
    // `authenticated` has no UPDATE grant on `profiles` (20261022000001), so the
    // account-name write runs on the service-role client and scopes itself by
    // the authenticated user id.
    private createAdminClient: () => SupabaseClient<Database> = createServiceClient,
  ) {}

  async register(
    data: RegisterInput,
  ): Promise<ServiceResult<void, 'INTERNAL_SERVER' | 'NOT_FOUND' | 'GONE' | 'BAD_REQUEST'>> {
    // Invite-link registration (/join?token=…): refuse a token that is already
    // dead or was issued to a different address *before* creating an account, so
    // the invitee never ends up as a silent standalone account (ONB-08, #311).
    let inviteToken: string | undefined;

    if (data.inviteToken) {
      const preview = await this.invitationService.getInvitationByToken(data.inviteToken);

      if (isFailure(preview)) {
        return failure(preview.error);
      }

      if (preview.data.email.toLowerCase() !== data.email.toLowerCase()) {
        return failure('BAD_REQUEST');
      }

      inviteToken = data.inviteToken;
    }

    const supabase = await this.clientFactory();

    const metadata: Record<string, unknown> = {
      name: data.name,
      account_type: data.accountType,
    };
    // Only present on the invite flow, so a plain registration stays identical.
    if (inviteToken) metadata.invite_token = inviteToken;
    // In the account, not in the browser: the activation link is often opened on another device.
    if (isSignupIntent(data.intent)) {
      metadata.signup_intent = data.intent;
      log('Registration with a sign-up intent', { 'signup.intent': data.intent });
    }

    const { data: signUpData, error } = await supabase.auth.signUp({
      email: data.email,
      password: data.password,
      options: {
        data: metadata,
      },
    });

    if (error) {
      // Public endpoint: a duplicate must be indistinguishable from a fresh
      // registration (no account enumeration). GoTrue creates no user and sends
      // no mail here, so the caller still gets the neutral 202 from the
      // controller — in every environment.
      if (isExistingEmail(error)) return success(undefined);

      return failure('INTERNAL_SERVER');
    }

    // The trigger no longer trusts the client-supplied user metadata
    // (ADR-0016 §4.5), so the persona this route validated is written through
    // the service role, and the trigger types the row from the claim. The
    // trigger never retypes an account that already has a persona, so the route
    // must not either: GoTrue answers a confirmed existing address with an
    // error, but resends to an unconfirmed one and returns the existing user
    // with its identities, so the persona already on the account is the
    // reliable signal, not the identities list alone.
    const created = signUpData.user;
    const alreadyTyped = typeof created?.app_metadata.account_type === 'string';
    if (created && (created.identities?.length ?? 0) > 0 && !alreadyTyped) {
      const { error: typeError } = await this.createAdminClient().auth.admin.updateUserById(
        created.id,
        { app_metadata: { ...created.app_metadata, account_type: data.accountType } },
      );

      if (typeError) {
        warn('auth.register: account-type write failed', {
          'user.id': created.id,
          'error.code': typeError.code ?? 'unknown',
        });
        return failure('INTERNAL_SERVER');
      }
    }

    return success(undefined);
  }

  /**
   * Accept the invitation carried in `user_metadata.invite_token` after the
   * e-mail address has been proven (the activation callback). Best-effort by
   * design: a dead invitation, a demoted inviter or a full organization must
   * never block activation or login — the invitation simply stays pending and
   * can still be accepted later via `/app/join`. Never throws.
   */
  async claimInvitation(
    user: Pick<User, 'id' | 'user_metadata'>,
  ): Promise<{ orgId: string } | null> {
    const token: unknown = user.user_metadata.invite_token;
    if (typeof token !== 'string' || token.trim() === '') return null;

    try {
      // Same authorization as the explicit accept path: the token must be live,
      // unused and internally consistent, and the inviter must still be allowed
      // to grant the target role. Nothing is bypassed here (#311).
      const result = await this.invitationService.acceptInvitationForUser(user.id, token);

      if (isFailure(result)) {
        warn('Invitation not accepted during activation', {
          'user.id': user.id,
          'error.code': result.error,
        });
        return null;
      }

      return { orgId: result.data.id };
    } catch (error) {
      warn('Invitation acceptance failed during activation', {
        'user.id': user.id,
        'error.code': error instanceof AppError ? error.code : 'INTERNAL_SERVER',
      });
      return null;
    }
  }

  async login(
    data: LoginInput,
  ): Promise<ServiceResult<{ user: User; session: Session }, 'UNAUTHORIZED' | 'INTERNAL_SERVER'>> {
    const supabase = await this.clientFactory();

    const response = await supabase.auth.signInWithPassword({
      email: data.email,
      password: data.password,
    });

    if (response.error) {
      return failure('UNAUTHORIZED');
    }

    // The SDK declares a non-null user/session pair whenever `error` is null,
    // but GoTrue has answered 200 with an empty body; a null user must never
    // reach the session layer, so the pair is widened to what can arrive.
    const authData: { user: User | null; session: Session | null } = response.data;

    if (!authData.user || !authData.session) {
      return failure('INTERNAL_SERVER');
    }

    return success({ user: authData.user, session: authData.session });
  }

  async logout(): Promise<ServiceResult<void, 'INTERNAL_SERVER'>> {
    const supabase = await this.clientFactory();

    const { error } = await supabase.auth.signOut({ scope: 'local' });

    if (error) {
      return failure('INTERNAL_SERVER');
    }

    return success(undefined);
  }

  async requestPasswordReset(email: string): Promise<ServiceResult<void, 'BAD_REQUEST'>> {
    const supabase = await this.clientFactory();

    const { error } = await supabase.auth.resetPasswordForEmail(email);

    if (error) {
      return failure('BAD_REQUEST');
    }

    return success(undefined);
  }

  /**
   * The caller's own account name, read from `profiles.full_name`. The row is
   * visible under the "Own or same-org profile read" policy, so this stays on
   * the user-scoped client.
   */
  async getProfile(userId: string): Promise<ServiceResult<AccountProfile>> {
    const supabase = await this.clientFactory();

    const { data, error } = await supabase
      .from('profiles')
      .select('full_name')
      .eq('id', userId)
      .maybeSingle();

    if (error) return toDbFailure(error);

    return success({ fullName: data?.full_name ?? null });
  }

  /**
   * Save the account name. `profiles.full_name` is the name every roster reads,
   * so its write runs first and its failure fails the save. The GoTrue metadata
   * write keeps `user_metadata.name` in step but does not decide the result: the
   * profile row is the source of truth (#1751).
   */
  async updateProfile(userId: string, data: { name: string }): Promise<ServiceResult<User | null>> {
    const { error: profileError } = await this.createAdminClient()
      .from('profiles')
      .update({ full_name: data.name })
      .eq('id', userId);

    if (profileError) return toDbFailure(profileError);

    const supabase = await this.clientFactory();

    const { data: updatedUser, error } = await supabase.auth.updateUser({
      data: { name: data.name },
    });

    if (error) {
      warn('Profile name saved, auth metadata write failed', {
        'user.id': userId,
        'error.code': error.code ?? 'unknown',
      });

      const { data: current } = await supabase.auth.getUser();
      return success(current.user);
    }

    return success(updatedUser.user);
  }

  async updatePassword(data: {
    currentPassword?: string;
    password: string;
  }): Promise<
    ServiceResult<
      void,
      | 'INVALID_CURRENT_PASSWORD'
      | 'RATE_LIMITED'
      | 'UNAUTHORIZED'
      | 'UNPROCESSABLE_ENTITY'
      | 'BAD_REQUEST'
    >
  > {
    const supabase = await this.clientFactory();

    if (data.currentPassword !== undefined) {
      // Account flow: prove the caller knows the current password before
      // replacing it. `signInWithPassword` is the only check Supabase exposes
      // for this; it also rotates the session cookies (same as a login).
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user?.email) {
        return failure('UNAUTHORIZED');
      }

      const { error: reauthError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: data.currentPassword,
      });

      if (reauthError) {
        if (reauthError.status === 429 || reauthError.code === 'over_request_rate_limit') {
          return failure('RATE_LIMITED');
        }

        return failure('INVALID_CURRENT_PASSWORD');
      }
    } else if (!(await this.isFreshOtpSession(supabase))) {
      // Password-reset flow: only allowed right after the recovery link was
      // verified, so a hijacked session cannot skip the current-password check.
      return failure('BAD_REQUEST');
    }

    const { error } = await supabase.auth.updateUser({ password: data.password });

    if (error) {
      if (error.code === 'same_password') {
        return failure('UNPROCESSABLE_ENTITY');
      }

      return failure('BAD_REQUEST');
    }

    return success(undefined);
  }

  /**
   * True when the current session was established by verifying an e-mail token
   * (recovery link) less than 30 minutes ago. The `amr` claim is signed by
   * Supabase, so a session hijacker cannot forge it; the timestamp bounds how
   * long an old OTP session can be replayed. Fails closed when the claim is
   * missing or carries no timestamp.
   */
  private async isFreshOtpSession(supabase: SupabaseClient<Database>): Promise<boolean> {
    const { data, error } = await supabase.auth.getClaims();

    if (error || !data?.claims) {
      return false;
    }

    const amr = data.claims.amr;

    if (!Array.isArray(amr)) {
      return false;
    }

    const now = Date.now() / 1000;

    return amr.some((entry) => {
      if (typeof entry === 'string' || entry.method !== 'otp') {
        return false;
      }

      return (
        typeof entry.timestamp === 'number' &&
        now - entry.timestamp <= AuthService.OTP_SESSION_MAX_AGE_SECONDS
      );
    });
  }
}
export const authService = wrapService(new AuthService(createClient), 'auth.service');
