import { AccountType, type RequestContext, type SessionContext } from '@studiq/authz';
import { isAccountType } from '@studiq/server/lib/authz';
import { groupInOrg, type GroupInOrgRow } from '@studiq/server/lib/group-in-org';
import { normalizeInviteToken } from '@studiq/server/lib/invite-token';
import { error as logError, log, warn } from '@studiq/server/lib/log';
import { getMailer } from '@studiq/server/lib/mailer';
import type { Mailer, MailLocale } from '@studiq/server/lib/mailer/mailer';
import { wrapService } from '@studiq/server/lib/observability';
import { createRateLimiter } from '@studiq/server/lib/rate-limiter';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import type { CreateInviteInput, UpdateInviteInput } from '@studiq/server/models/invitation.model';
import { limitsResolver } from '@studiq/server/services/limits';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';
import type { ZodIssue } from 'zod';
import {
  invitationExpiryFrom,
  invitationRenewableAt,
  invitationRenewalCutoff,
} from '@studiq/server/lib/invitation-renewal';
import {
  type Notifier,
  noopNotifier,
  notificationService,
} from '@studiq/server/services/notification.service';

function expiryFromNow(): Date {
  return invitationExpiryFrom(new Date());
}

export interface RenewInvitationsResult {
  renewed: Array<{ id: string; expiresAt: string }>;
  skipped: Array<{ id: string; reason: 'NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT' }>;
}

/** The one place the copyable registration link is built, so link and code cannot drift. */
function buildInviteLink(baseUrl: string, token: string): string {
  return `${baseUrl}/join?token=${token}`;
}

/**
 * The persona a target role invites when the inviter names none (ADR-0016
 * §4.5). The role name is the only signal a row carries: `teacher` and `admin`
 * are staff, `member` is a learner. A custom role says nothing, so its
 * invitation must name the type explicitly — `null` here is the refusal.
 */
const ACCOUNT_TYPE_BY_ROLE_NAME: Readonly<Record<string, AccountType>> = {
  teacher: AccountType.EDUCATOR,
  admin: AccountType.EDUCATOR,
  member: AccountType.STUDENT,
};

/**
 * The value when it is defined, the fallback when it is not. A persona is a
 * non-empty `AccountType`, so `??` and `||` answer the same thing here and no
 * test can tell one from the other; the explicit check keeps the difference
 * observable.
 */
function firstDefined<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

function defaultAccountTypeForRole(roleName: string): AccountType | null {
  return firstDefined(
    Object.hasOwn(ACCOUNT_TYPE_BY_ROLE_NAME, roleName)
      ? ACCOUNT_TYPE_BY_ROLE_NAME[roleName]
      : undefined,
    null,
  );
}

/**
 * Invitation e-mails per organization per hour (#604). Past the limit the
 * invitation is still created and its link returned; only the message is skipped.
 * In-memory, like every limiter here, so it is per server process.
 */
export const INVITE_MAIL_LIMIT_PER_HOUR = 200;
const inviteMailLimiter = createRateLimiter(60 * 60 * 1000, INVITE_MAIL_LIMIT_PER_HOUR);

interface InviteMailJob {
  invitationId: string;
  email: string;
  token: string;
  locale?: MailLocale;
}

/** Only a code or a class name is logged: provider messages can quote the address. */
function mailErrorCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return 'UNKNOWN';
}

/** Internal invitation shape used by preview + accept. Never sent to a caller. */
interface LoadedInvite {
  email: string;
  /** Null for legacy rows; such an invite can never be accepted into authority. */
  inviterId: string | null;
  isAccepted: boolean;
  expiresAt: string;
  organizationId: string | null;
  targetOrgRoleId: string;
  organizationName: string;
  orgRoleName: string;
  /** Organization the target role belongs to — must match `organizationId`. */
  roleOrganizationId: string | null;
  /** Class target (ADR-0015 §4.3): null for an org invite. */
  groupId: string | null;
  targetGroupRole: string | null;
  groupName: string | null;
  /** Organization the target group belongs to — must match `organizationId`. */
  groupOrganizationId: string | null;
  /** The persona the invitation types an untyped caller into (ADR-0016 §4.5). */
  targetAccountType: AccountType | null;
}

export class InvitationService {
  constructor(
    private clientFactory: () => Promise<SupabaseClient<Database>>,
    private createAdminClient: () => SupabaseClient<Database> = createServiceClient,
    /** Null when no mail adapter is configured: the copyable link is then the only delivery path. */
    private mailerFactory: () => Mailer | null = () => null,
    /** Tells the inviter that the invitation was accepted; none in unit tests. */
    private notifier: Notifier = noopNotifier,
  ) {}

  /**
   * Best-effort e-mail delivery of new and renewed invitations (#604). It never
   * throws and never touches the rows or the links the caller already holds, so a
   * missing mailer, a bad config, the rate limit or a provider outage all degrade
   * to the #313 copy-link fallback. One audit log line per message, no address.
   *
   * Idempotency: this runs once after the INSERT or the renewal that asked for it,
   * and nothing retries it.
   */
  private async sendInvitationMails(
    ctx: RequestContext,
    organizationId: string,
    baseUrl: string,
    expiresAt: Date,
    jobs: InviteMailJob[],
  ): Promise<void> {
    try {
      const mailer = this.mailerFactory();
      if (!mailer || jobs.length === 0) return;

      const allowed = jobs.filter(() => inviteMailLimiter.check(organizationId).allowed);
      if (allowed.length < jobs.length) {
        warn('invitation.mail_rate_limited', {
          traceId: ctx.traceId,
          organizationId,
          skipped: jobs.length - allowed.length,
        });
      }
      if (allowed.length === 0) return;

      const admin = this.createAdminClient();
      const [org, inviter] = await Promise.all([
        admin.from('organizations').select('name').eq('id', organizationId).maybeSingle(),
        admin.from('profiles').select('full_name').eq('id', ctx.userId).maybeSingle(),
      ]);
      const orgName = org.data?.name ?? 'StudiQ';
      const inviterName = inviter.data?.full_name ?? null;

      const outcomes = await Promise.allSettled(
        allowed.map((job) =>
          mailer.sendInvitation({
            to: job.email,
            orgName,
            inviterName,
            joinUrl: buildInviteLink(baseUrl, job.token),
            expiresAt,
            locale: job.locale ?? 'pl',
          }),
        ),
      );

      outcomes.forEach((outcome, index) => {
        const job = allowed[index];
        if (!job) return;
        const attributes = {
          traceId: ctx.traceId,
          organizationId,
          invitationId: job.invitationId,
        };
        if (outcome.status === 'fulfilled') log('invitation.mail_sent', attributes);
        else
          logError('invitation.mail_failed', {
            ...attributes,
            errorCode: mailErrorCode(outcome.reason),
          });
      });
    } catch (err) {
      logError('invitation.mail_failed', {
        traceId: ctx.traceId,
        organizationId,
        errorCode: mailErrorCode(err),
      });
    }
  }

  /**
   * Read an invitation on the service-role client. Public preview and accept both
   * run before the caller is a member, so the invitation, its organization and
   * its role are invisible under RLS. The 32-hex token is the capability.
   */
  private async loadInvite(token: string): Promise<LoadedInvite | null> {
    const supabase = this.createAdminClient();

    const { data, error } = await supabase
      .from('invitations')
      .select(
        'email, inviter_id, is_accepted, expires_at, organization_id, target_org_role_id, target_account_type, group_id, target_group_role, organizations!inner(name), org_roles!inner(name, organization_id), groups(name, organization_id)',
      )
      .eq('token', token)
      .maybeSingle();

    if (error || !data) return null;

    return {
      email: data.email,
      inviterId: data.inviter_id ?? null,
      isAccepted: data.is_accepted === true,
      expiresAt: data.expires_at,
      organizationId: data.organization_id ?? null,
      targetOrgRoleId: data.target_org_role_id,
      organizationName: data.organizations.name,
      orgRoleName: data.org_roles.name,
      roleOrganizationId: data.org_roles.organization_id,
      groupId: data.group_id ?? null,
      targetGroupRole: data.target_group_role ?? null,
      groupName: data.groups?.name ?? null,
      groupOrganizationId: data.groups?.organization_id ?? null,
      targetAccountType: isAccountType(data.target_account_type) ? data.target_account_type : null,
    };
  }

  /**
   * Common validity gate for preview and accept. An invitation is gone once it
   * is expired, already used, or points at a role or group that is not part of
   * its own organization (a cross-tenant reference would leak that org's
   * permission scopes / class through the member row).
   */
  private isInviteUsable(
    invite: LoadedInvite,
  ): invite is LoadedInvite & { organizationId: string } {
    return (
      !invite.isAccepted &&
      new Date(invite.expiresAt) >= new Date() &&
      invite.organizationId !== null &&
      invite.roleOrganizationId === invite.organizationId &&
      (invite.groupId === null || invite.groupOrganizationId === invite.organizationId)
    );
  }

  /**
   * A token read for its live row, behind every gate a caller must pass before
   * the row's contents mean anything: it names an existing invitation, that
   * invitation is usable, and the inviter may still grant what it grants.
   */
  private async resolveUsableInvite(
    token: string,
  ): Promise<ServiceResult<LoadedInvite & { organizationId: string }, 'NOT_FOUND' | 'GONE'>> {
    const inviteToken = normalizeInviteToken(token);
    if (!inviteToken) return failure('NOT_FOUND');

    const invite = await this.loadInvite(inviteToken);
    if (!invite) return failure('NOT_FOUND');
    if (!this.isInviteUsable(invite)) return failure('GONE');
    if (!(await this.isInviteAuthorized(invite))) return failure('GONE');

    return success(invite);
  }

  /**
   * The caller's membership proof for one organization: a cookie that names a
   * foreign org, or a body-selected id the caller does not belong to, is
   * rejected before any write (#242).
   */
  private async resolveMemberOrganization(
    supabase: SupabaseClient<Database>,
    ctx: RequestContext,
    organizationId: string | undefined,
  ): Promise<ServiceResult<string>> {
    if (!organizationId) return failure('FORBIDDEN');

    const { data: membership, error } = await supabase
      .from('org_members')
      .select('organization_id')
      .eq('organization_id', organizationId)
      .eq('user_id', ctx.userId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!membership) return failure('FORBIDDEN');

    return success(organizationId);
  }

  /**
   * Resolve the organization an invitation is written to and prove the caller
   * may act in it.
   *
   * `organizationId` may name any org the caller belongs to (API contract),
   * never a foreign one. `ctx.activeOrgId` is a client-controlled cookie, so
   * membership is always verified against `org_members` — a cookie pointing at
   * a foreign org must not become a write target (#242).
   *
   * The capability is decided by the controller from the context alone
   * (`org.invitation.manage` for an org invite, `group.invite` on the class for
   * a class invite — ADR-0015 §7, D13: persona is not authority), so this
   * method carries no persona check of its own.
   *
   * Note for future work: `ctx.permissionScopes` is resolved for `activeOrgId`
   * only. A class invite therefore targets a group of the ACTIVE org — the
   * controller resolves the group there before the permission, and this method
   * re-scopes the group lookup to the resolved target org, so a body naming a
   * different member org cannot retarget the invite.
   */
  private async resolveTargetOrganization(
    supabase: SupabaseClient<Database>,
    ctx: RequestContext,
    requestedOrganizationId?: string,
  ): Promise<ServiceResult<string>> {
    return this.resolveMemberOrganization(
      supabase,
      ctx,
      requestedOrganizationId ?? ctx.activeOrgId ?? undefined,
    );
  }

  /**
   * The group a class invite targets, resolved inside the caller's ACTIVE org
   * (the only org `ctx.groupRoles`/`ctx.permissionScopes` answer for). A group
   * of another org — or an unknown id — is NOT_FOUND, so the caller does not
   * learn whether another tenant has it (§7.1).
   */
  async resolveInvitableGroup(
    ctx: RequestContext,
    groupId: string,
  ): Promise<ServiceResult<GroupInOrgRow>> {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');
    return groupInOrg(await this.clientFactory(), ctx.activeOrgId, groupId);
  }

  /**
   * D7: a class invite targets an EXISTING org member — external invites are a
   * later phase. The email must name a profile that already holds an
   * `org_members` row in the target org; anything else is a 422 on the entry,
   * never a silent org invite.
   */
  private async findOrgMemberByEmail(
    supabase: SupabaseClient<Database>,
    organizationId: string,
    email: string,
  ): Promise<ServiceResult<{ userId: string }>> {
    const { data: member, error } = await supabase
      .from('org_members')
      .select('user_id, profiles!inner(email)')
      .eq('organization_id', organizationId)
      .eq('profiles.email', email)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!member) {
      return failure('UNPROCESSABLE_ENTITY', [
        {
          code: 'custom',
          message: ValidationErrorCode.INVALID_INPUT,
          path: ['email'],
        },
      ]);
    }
    return success({ userId: member.user_id });
  }

  /**
   * An invite may only grant a role that belongs to the target organization.
   * The name comes back too: it is the default persona's only signal (§4.5).
   */
  private async loadOrgRole(
    supabase: SupabaseClient<Database>,
    organizationId: string,
    orgRoleId: string,
  ): Promise<ServiceResult<{ name: string }>> {
    const { data, error } = await supabase
      .from('org_roles')
      .select('id, name')
      .eq('id', orgRoleId)
      .eq('organization_id', organizationId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return failure('FORBIDDEN');
    return success({ name: data.name });
  }

  /**
   * Single source of truth for "may `userId` grant `orgRoleId`?" — the same
   * function the invitations INSERT/UPDATE policies call on their org branch.
   * Runs on the service-role client with an explicit actor, so it also works
   * under the integration harness (whose user client is a service client) and
   * cannot be spoofed: `p_actor` is always `ctx.userId` from the verified JWT.
   *
   * Since 2b-5 its manager half is `org.invitation.manage`; the teacher-name
   * exception is deleted (a teacher invites through a class invite's
   * `group.invite` instead).
   */
  private async canAssignRole(userId: string, orgRoleId: string): Promise<ServiceResult<boolean>> {
    const { data, error } = await this.createAdminClient().rpc('can_assign_org_role', {
      p_actor: userId,
      p_role_id: orgRoleId,
    });

    if (error) return toDbFailure(error);
    return success(data);
  }

  /**
   * The actor-parameterized twin of 2b-2's `rls_caller_has_group_permission`, for
   * the service-role preview/accept re-check of a CLASS invite's inviter.
   */
  private async hasGroupPermission(
    userId: string,
    groupId: string,
    permission: string,
  ): Promise<ServiceResult<boolean>> {
    const { data, error } = await this.createAdminClient().rpc('has_group_permission', {
      p_actor: userId,
      p_group_id: groupId,
      p_permission: permission,
    });

    if (error) return toDbFailure(error);
    return success(data);
  }

  /**
   * App-layer mirror of the invitations INSERT policy: rejects before any write.
   * All-or-nothing, so one un-grantable role rejects the whole batch and nothing
   * is inserted (same contract as the 422 role check above it).
   */
  private async assertCanAssignRoles(
    ctx: RequestContext,
    orgRoleIds: string[],
  ): Promise<ServiceResult<void>> {
    for (const orgRoleId of new Set(orgRoleIds)) {
      const authority = await this.canAssignRole(ctx.userId, orgRoleId);
      if (!authority.success) return authority;
      if (!authority.data) return failure('FORBIDDEN');
    }
    return success(undefined);
  }

  /**
   * The inviter must still be allowed to grant the invite. Re-checked at
   * preview and accept: an invitation minted by someone whose authority was
   * later revoked is dead. An ORG invite re-checks the org-role grant
   * (`can_assign_org_role`, now `org.invitation.manage`); a CLASS invite
   * re-checks `group.invite` on its group, because that — not an org-role
   * grant — is what authorizes a class invite (ADR-0015 §4.3, D7).
   */
  private async isInviteAuthorized(
    invite: Pick<LoadedInvite, 'inviterId' | 'groupId' | 'targetOrgRoleId'>,
  ): Promise<boolean> {
    if (!invite.inviterId) return false;

    const authority = invite.groupId
      ? await this.hasGroupPermission(invite.inviterId, invite.groupId, 'group.invite')
      : await this.canAssignRole(invite.inviterId, invite.targetOrgRoleId);
    // An RPC error means the invitation cannot be proven valid, as before.
    return authority.success && authority.data;
  }

  async createInvitation(
    ctx: RequestContext,
    data: CreateInviteInput,
  ): Promise<
    ServiceResult<{
      success: boolean;
      invitationId: string;
      inviteLink: string;
      inviteCode: string;
    }>
  > {
    const supabase = await this.clientFactory();

    // The body may only *select* one of the caller's memberships, never extend
    // the tenant: a foreign `organizationId` (or a forged `active_org_id`
    // cookie) is rejected before any write (#242).
    const targetOrg = await this.resolveTargetOrganization(supabase, ctx, data.organizationId);
    if (!targetOrg.success) return targetOrg;

    const roleCheck = await this.loadOrgRole(supabase, targetOrg.data, data.targetOrgRoleId);
    if (!roleCheck.success) return roleCheck;

    const isClassInvite = data.groupId !== undefined;

    if (isClassInvite) {
      // The controller resolved the group in the ACTIVE org before its
      // `group.invite` check; re-scope the lookup to the resolved target org so
      // a body naming a different member org cannot retarget the invite
      // (a foreign group is 404, §7.1).
      const group = await groupInOrg(supabase, targetOrg.data, data.groupId!);
      if (!group.success) return group;

      // D7: a class invite targets an existing org member only.
      const invitee = await this.findOrgMemberByEmail(supabase, targetOrg.data, data.email);
      if (!invitee.success) return invitee;
    } else {
      // May this caller grant that role at all? The INSERT policy asks the same
      // question on its org branch, but RLS is bypassed by the service-role
      // client (integration harness, admin flows), so the endpoint must not
      // rely on it (#189). A class invite needs no org-role grant: the accept
      // flow never applies `target_org_role_id` to an existing member.
      const authority = await this.assertCanAssignRoles(ctx, [data.targetOrgRoleId]);
      if (!authority.success) return authority;
    }

    // A class invite never creates an account, so it names no persona (the
    // schema already rejected an explicit one); an org invite always writes
    // one, from the explicit choice or the target role (§4.5). Resolved after
    // the authority checks so a caller who may not grant the role still gets
    // the permission answer, not a validation one.
    const targetAccountType = isClassInvite
      ? null
      : firstDefined(data.targetAccountType, defaultAccountTypeForRole(roleCheck.data.name));

    if (!isClassInvite && !targetAccountType) {
      // A custom role carries no persona signal, so the inviter must name one.
      // Refusing here keeps the row from landing with a null type.
      return failure('UNPROCESSABLE_ENTITY', [
        {
          code: 'custom',
          message: ValidationErrorCode.INVALID_INPUT,
          path: ['targetAccountType'],
        },
      ]);
    }

    const expiresAt = expiryFromNow();

    // The link is the only delivery path for an invitation (#313, e-mail is
    // #604), so a missing public origin must fail before the row is written —
    // same position the bulk path uses. Otherwise the manager is left with an
    // "Oczekujące" row that can never be handed to the invitee.
    const baseUrl = process.env.NEXT_PUBLIC_SITE_URL;
    if (!baseUrl) return failure('INTERNAL_SERVER');

    const { data: invitation, error: insertError } = await supabase
      .from('invitations')
      .insert({
        email: data.email,
        target_org_role_id: data.targetOrgRoleId,
        organization_id: targetOrg.data,
        inviter_id: ctx.userId,
        expires_at: expiresAt.toISOString(),
        // An org invite carries the persona its invitee becomes; a class invite
        // leaves the column to its null default (the pair CHECK enforces it).
        ...(isClassInvite
          ? { group_id: data.groupId, target_group_role: data.groupRole }
          : { target_account_type: targetAccountType }),
      })
      .select('id, token')
      .single();

    if (insertError) return toDbFailure(insertError);

    // E-mail is best effort on top of the link (#604): the message carries this
    // same link, and a failed send never affects the row or the response (#313).
    await this.sendInvitationMails(ctx, targetOrg.data, baseUrl, expiresAt, [
      {
        invitationId: invitation.id,
        email: data.email,
        token: invitation.token,
        locale: data.locale,
      },
    ]);

    return success({
      success: true,
      invitationId: invitation.id,
      inviteLink: buildInviteLink(baseUrl, invitation.token),
      // The creator already holds the token inside `inviteLink`; returning it
      // separately lets the UI show/copy the bare code without widening the
      // sensitive list endpoint.
      inviteCode: invitation.token,
    });
  }

  /**
   * Bulk invite is all-or-nothing: every entry is checked before anything is
   * written, and the rows land in a single multi-row INSERT (atomic in
   * PostgreSQL), so a rejected entry can never leave a half-sent batch behind
   * (MGR-INV-02).
   *
   * A batch is single-tenant by contract: the organization is resolved once and
   * every entry with an explicit `organizationId` must name that same org.
   */
  async createInvitationsBulk(
    ctx: RequestContext,
    invitations: CreateInviteInput[],
  ): Promise<
    ServiceResult<
      Array<{
        email: string;
        success: true;
        data: { success: true; invitationId: string; inviteLink: string; inviteCode: string };
      }>
    >
  > {
    const [firstInvitation] = invitations;
    if (!firstInvitation) return failure('BAD_REQUEST');

    const supabase = await this.clientFactory();

    // Same membership gate as the single create: the body may only select one
    // of the caller's orgs, never extend the tenant (#242).
    const targetOrg = await this.resolveTargetOrganization(
      supabase,
      ctx,
      firstInvitation.organizationId,
    );
    if (!targetOrg.success) return targetOrg;

    const organizationId = targetOrg.data;

    const foreignOrgIssues: ZodIssue[] = [];
    invitations.forEach((invite, index) => {
      if (invite.organizationId && invite.organizationId !== organizationId) {
        foreignOrgIssues.push({
          code: 'custom',
          message: ValidationErrorCode.INVALID_INPUT,
          path: ['invitations', index, 'organizationId'],
        });
      }
      // Bulk is the org-invitation surface: the batch's authority is one
      // `org.invitation.manage` check for the whole batch, so an entry may not
      // carry a class target. Class invites go through the single POST, whose
      // controller decides `group.invite` on each entry's group.
      if (invite.groupId !== undefined || invite.groupRole !== undefined) {
        foreignOrgIssues.push({
          code: 'custom',
          message: ValidationErrorCode.INVALID_INPUT,
          path: ['invitations', index, 'groupId'],
        });
      }
    });
    if (foreignOrgIssues.length > 0) return failure('UNPROCESSABLE_ENTITY', foreignOrgIssues);

    // Checked before any write: an invite that was inserted before this check
    // could not have produced a usable link anyway, so it would be an orphan.
    const baseUrl = process.env.NEXT_PUBLIC_SITE_URL;
    if (!baseUrl) return failure('INTERNAL_SERVER');

    const roleIds = [...new Set(invitations.map((invite) => invite.targetOrgRoleId))];
    const { data: orgRoles, error: roleError } = await supabase
      .from('org_roles')
      .select('id, name')
      .eq('organization_id', organizationId)
      .in('id', roleIds);

    if (roleError) return toDbFailure(roleError);

    const roleNameById = new Map(dbRows(orgRoles).map((role) => [role.id, role.name] as const));
    const roleIssues: ZodIssue[] = [];
    const typeIssues: ZodIssue[] = [];
    const targetTypes: Array<AccountType | null> = [];

    invitations.forEach((invite, index) => {
      if (!roleNameById.has(invite.targetOrgRoleId)) {
        roleIssues.push({
          code: 'custom',
          message: ValidationErrorCode.INVALID_ROLE,
          path: ['invitations', index, 'targetOrgRoleId'],
        });
        targetTypes.push(null);
        return;
      }

      const targetAccountType = firstDefined(
        invite.targetAccountType,
        defaultAccountTypeForRole(roleNameById.get(invite.targetOrgRoleId)!),
      );
      targetTypes.push(targetAccountType);

      if (!targetAccountType) {
        // A custom role carries no persona signal; the batch names one or is
        // refused before any row is written (all-or-nothing, like a bad role).
        typeIssues.push({
          code: 'custom',
          message: ValidationErrorCode.INVALID_INPUT,
          path: ['invitations', index, 'targetAccountType'],
        });
      }
    });
    if (roleIssues.length > 0) return failure('UNPROCESSABLE_ENTITY', roleIssues);
    if (typeIssues.length > 0) return failure('UNPROCESSABLE_ENTITY', typeIssues);

    // Grant authority for every distinct target role, before any write. RLS
    // enforces the same predicate on INSERT, but the endpoint must not depend on
    // RLS being in the path (#189).
    const authority = await this.assertCanAssignRoles(ctx, roleIds);
    if (!authority.success) return authority;

    const expiresAt = expiryFromNow();

    // One statement = one transaction: per-row RLS still applies, so a denied
    // role fails the whole insert and leaves zero rows behind.
    const { data: created, error: insertError } = await supabase
      .from('invitations')
      .insert(
        invitations.map((invite, index) => ({
          email: invite.email,
          target_org_role_id: invite.targetOrgRoleId,
          organization_id: organizationId,
          inviter_id: ctx.userId,
          expires_at: expiresAt.toISOString(),
          target_account_type: firstDefined(targetTypes[index], null),
        })),
      )
      .select('id, token, email');

    if (insertError) return toDbFailure(insertError);
    if (created.length !== invitations.length) return failure('INTERNAL_SERVER');

    // `INSERT ... SELECT` does not promise result order, so map by e-mail back
    // to the input order the page renders. Duplicate addresses are
    // interchangeable (each still gets its own row and token).
    const createdByEmail = new Map<string, Array<{ id: string; token: string }>>();
    for (const row of created) {
      const key = row.email;
      const bucket = createdByEmail.get(key) ?? [];
      bucket.push({ id: row.id, token: row.token });
      createdByEmail.set(key, bucket);
    }

    // Each result carries the submitted address: it is the only identifier the
    // manager sees in „Wyniki”, and the invite table is sorted newest-first, so
    // position alone cannot attribute a status (MGR-INV-02).
    const results: Array<{
      email: string;
      success: true;
      data: { success: true; invitationId: string; inviteLink: string; inviteCode: string };
    }> = [];

    const mailJobs: InviteMailJob[] = [];
    for (const invite of invitations) {
      const row = createdByEmail.get(invite.email)?.shift();
      if (!row) return failure('INTERNAL_SERVER');

      mailJobs.push({
        invitationId: row.id,
        email: invite.email,
        token: row.token,
        locale: invite.locale,
      });

      results.push({
        email: invite.email,
        success: true,
        data: {
          success: true,
          invitationId: row.id,
          // Always returned, in every environment: the copy button stays the
          // fallback when no e-mail is sent or delivery fails (#313, #604).
          inviteLink: buildInviteLink(baseUrl, row.token),
          // Same value as the token inside `inviteLink`, exposed so the manager
          // can also copy the bare code the join field accepts.
          inviteCode: row.token,
        },
      });
    }

    // One message per created row, after every row has its link; a send failure
    // cannot fail the batch (#604).
    await this.sendInvitationMails(ctx, organizationId, baseUrl, expiresAt, mailJobs);

    return success(results);
  }

  async getInvitationByToken(token: string): Promise<
    ServiceResult<
      {
        email: string;
        organizationId: string;
        organizationName: string;
        targetRole: string;
        orgRoleName: string;
        /** Class target (ADR-0015 §4.3): null for an org invite. */
        groupId: string | null;
        groupName: string | null;
        groupRole: string | null;
      },
      'NOT_FOUND' | 'GONE'
    >
  > {
    // The join screens ask for a „kod”, but „Kopiuj link” copies a URL. Accept
    // either: both surfaces converge here, and a link is never sent to the DB.
    const resolved = await this.resolveUsableInvite(token);
    if (isFailure(resolved)) return resolved;
    const invite = resolved.data;

    // `inviterId` deliberately stays server-side: the public preview only needs
    // the org/role names — and, for a class invite, the class name/role of the
    // SAME org (the group-org check in `isInviteUsable` guarantees it), so no
    // other tenant's data can leak through the preview.
    return success({
      email: invite.email,
      organizationId: invite.organizationId,
      organizationName: invite.organizationName,
      targetRole: invite.targetOrgRoleId,
      orgRoleName: invite.orgRoleName,
      groupId: invite.groupId,
      groupName: invite.groupName,
      groupRole: invite.targetGroupRole,
    });
  }

  async acceptInvitation(
    ctx: SessionContext,
    token: string,
  ): Promise<ServiceResult<{ id: string; name: string; orgRoleId: string }>> {
    return this.acceptInvitationForUser(ctx.userId, token);
  }

  /**
   * The persona an invitation types an untyped caller into (ADR-0016 §4.5).
   *
   * The setup packet carries no `accountType` when an untyped caller joins, so
   * the row is the one source of the type. The usability and authority gates of
   * the accept run first, or a spent token would type from a row the accept then
   * refuses. `null` is a class invitation: it never types an account, and the
   * caller answers that with a bounded refusal.
   */
  async targetAccountTypeForToken(
    token: string,
  ): Promise<ServiceResult<AccountType | null, 'NOT_FOUND' | 'GONE'>> {
    const resolved = await this.resolveUsableInvite(token);
    if (isFailure(resolved)) return resolved;

    return success(resolved.data.targetAccountType);
  }

  /**
   * Same accept flow, addressed by user id instead of a `RequestContext`. Used by
   * the activation callback, where the user is proven by the OTP but there is no
   * `withAuth()` context yet (#311). Every authorization check below still runs:
   * this is not a privileged shortcut.
   */
  async acceptInvitationForUser(
    userId: string,
    token: string,
  ): Promise<ServiceResult<{ id: string; name: string; orgRoleId: string }>> {
    // The accepting user is not a member yet, and org_members has no INSERT
    // policy, so the whole accept flow runs on the service-role client. That
    // bypasses RLS, so this method is the authorization choke point: the token
    // must be live, unused, internally consistent, and the INVITER must still be
    // allowed to grant the target role (#191 B1/B6). The member-count limit
    // (#182) is still enforced below, in the same order as before.
    const supabase = this.createAdminClient();

    // Preview and claim share one gate: the token must name a live, unused,
    // internally consistent invitation, and the INVITER must still be allowed to
    // grant the target role (#191 B1/B6). A forged token answers `NOT_FOUND` or
    // `GONE`, never a 500, so it cannot probe the inviter's role.
    const resolved = await this.resolveUsableInvite(token);
    if (isFailure(resolved)) return resolved;
    const invite = resolved.data;

    // The RPC must match the row the gate just read, so it takes the same
    // normalised code the preview computes.
    const inviteToken = normalizeInviteToken(token);
    if (!inviteToken) return failure('NOT_FOUND');

    const organizationId = invite.organizationId;

    // The accepting user is not a member yet, and org_members has RLS, so a
    // user-scoped count would always see 0 rows and never hit the limit. The
    // caller is excluded: re-accepting an invitation (or a manager re-inviting
    // an existing member) updates that member's own row inside the function's
    // upsert and must not consume a second seat.
    const { count: otherMemberCount, error: countError } = await supabase
      .from('org_members')
      .select('*', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .neq('user_id', userId);
    if (countError) return toDbFailure(countError);
    await limitsResolver.checkOrgLimit(
      organizationId,
      'max_students',
      otherMemberCount ?? 0,
      1,
      supabase,
    );

    // The seat/provisioning reads above stay in the app layer (they need
    // `limits.checkOrgLimit`). Everything that writes is one statement: the function
    // claims the token, upserts the membership and joins the default group in a
    // single transaction, so a failure at any step rolls the claim back and the
    // invitation stays usable for a retry (#1067).
    //
    // The single-use claim is still the first write and still wins the race:
    // `SELECT … FOR UPDATE` serialises concurrent accepts, and the loser gets
    // zero rows -> GONE, exactly like an expired token.
    const { data, error } = await supabase.rpc('accept_org_invitation', {
      p_token: inviteToken,
      p_user_id: userId,
    });

    if (error) return toDbFailure(error);

    const [accepted] = data;
    if (!accepted) return failure('GONE');

    if (invite.inviterId) {
      await this.notifier.invitationAccepted({
        inviterId: invite.inviterId,
        memberId: userId,
        organizationId,
      });
    }

    return success({
      id: accepted.organization_id,
      name: accepted.organization_name,
      orgRoleId: accepted.org_role_id,
    });
  }

  async listInvitations(
    ctx: RequestContext,
    isAccepted = false,
  ): Promise<
    ServiceResult<
      Array<{
        id: string;
        email: string;
        targetOrgRoleId: string;
        orgRoleName: string;
        isAccepted: boolean | null;
        expiresAt: string;
        /** The first instant at which the server accepts a renewal of this row. */
        renewableAt: string;
        createdAt: string;
      }>
    >
  > {
    const supabase = await this.clientFactory();

    // Tenant boundary only: the cookie is client-controlled, so the list scope
    // is the caller's verified membership, not the raw cookie (#242). The
    // capability is `org.invitation.manage`, already decided by the controller
    // from the context alone — no persona and no invite-authority RPC here
    // (ADR-0015 §7, D13).
    const targetOrg = await this.resolveMemberOrganization(
      supabase,
      ctx,
      ctx.activeOrgId ?? undefined,
    );
    if (!targetOrg.success) return targetOrg;

    let query = supabase
      .from('invitations')
      .select('*, org_roles!inner(name)')
      .eq('organization_id', targetOrg.data)
      .order('created_at', { ascending: false });

    if (!isAccepted) query = query.eq('is_accepted', false);

    const { data, error } = await query;
    if (error) return toDbFailure(error);

    return success(
      dbRows(data).map((inv) => {
        return {
          id: inv.id,
          email: inv.email,
          targetOrgRoleId: inv.target_org_role_id,
          orgRoleName: inv.org_roles.name,
          isAccepted: inv.is_accepted,
          expiresAt: inv.expires_at,
          renewableAt: invitationRenewableAt(inv.expires_at).toISOString(),
          createdAt: inv.created_at,
        };
      }),
    );
  }

  /**
   * The org-scoped "pending invitation" guard shared by the update and delete
   * paths. withAuth only sets activeOrgId (and orgRoleId) when a real
   * org_members row exists for that exact org+user, so the pair is the
   * membership proof — without it a forged cookie would let any manager
   * retarget another tenant's pending invitation (MGR-INV-03). A foreign id and
   * an unknown id are the same NOT_FOUND (no existence oracle), and an accepted
   * invitation is never rewritten.
   */
  private async loadPendingInvitation(
    ctx: RequestContext,
    id: string,
  ): Promise<
    ServiceResult<{ supabase: SupabaseClient<Database>; orgId: string; groupId: string | null }>
  > {
    if (!ctx.activeOrgId || !ctx.orgRoleId) return failure('FORBIDDEN');
    const orgId = ctx.activeOrgId;

    const supabase = await this.clientFactory();

    const { data: invite, error } = await supabase
      .from('invitations')
      .select('id, is_accepted, group_id')
      .eq('id', id)
      .eq('organization_id', ctx.activeOrgId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!invite) return failure('NOT_FOUND');
    if (invite.is_accepted) return failure('FORBIDDEN');

    return success({ supabase, orgId, groupId: invite.group_id });
  }

  async updateInvitation(
    ctx: RequestContext,
    id: string,
    data: UpdateInviteInput,
  ): Promise<ServiceResult<void>> {
    const pending = await this.loadPendingInvitation(ctx, id);
    if (isFailure(pending)) return pending;
    const { supabase, orgId, groupId } = pending.data;

    // A class invite targets an existing account (its invitee already has a
    // persona), so the pair CHECK refuses a type on it; refuse it here first.
    if (groupId !== null && data.targetAccountType !== undefined) {
      return failure('UNPROCESSABLE_ENTITY', [
        {
          code: 'custom',
          message: ValidationErrorCode.INVALID_INPUT,
          path: ['targetAccountType'],
        },
      ]);
    }

    const updateData: Database['public']['Tables']['invitations']['Update'] = {};

    if (data.targetOrgRoleId) {
      // A role from another organization would let the acceptor inherit that
      // tenant's permission scopes — reject it before the update.
      const role = await this.loadOrgRole(supabase, orgId, data.targetOrgRoleId);
      if (!role.success) {
        return role.error === 'FORBIDDEN' ? failure('UNPROCESSABLE_ENTITY') : role;
      }

      updateData.target_org_role_id = data.targetOrgRoleId;

      if (groupId === null) {
        // A role edit derives the new persona unless the caller named one, so
        // the pair can never disagree after the update (§4.5).
        const derived = firstDefined(
          data.targetAccountType,
          defaultAccountTypeForRole(role.data.name),
        );
        if (!derived) {
          return failure('UNPROCESSABLE_ENTITY', [
            {
              code: 'custom',
              message: ValidationErrorCode.INVALID_INPUT,
              path: ['targetAccountType'],
            },
          ]);
        }
        updateData.target_account_type = derived;
      }
    } else if (data.targetAccountType !== undefined) {
      updateData.target_account_type = data.targetAccountType;
    }

    if (Object.keys(updateData).length === 0) return success(undefined);

    const { error } = await supabase
      .from('invitations')
      .update(updateData)
      .eq('id', id)
      .eq('organization_id', orgId);
    if (error) return toDbFailure(error);

    return success(undefined);
  }

  async deleteInvitation(ctx: RequestContext, id: string): Promise<ServiceResult<void>> {
    const pending = await this.loadPendingInvitation(ctx, id);
    if (isFailure(pending)) return pending;
    const { supabase, orgId } = pending.data;

    const { error } = await supabase
      .from('invitations')
      .delete()
      .eq('id', id)
      .eq('organization_id', orgId);
    if (error) return toDbFailure(error);

    return success(undefined);
  }

  /**
   * Gives pending invitations a new expiry and mails them again (#1322). The token
   * stays, so a link that was already shared works again. A foreign id and an
   * unknown id are the same NOT_FOUND, as in `loadPendingInvitation`.
   *
   * The expiry also records the last send: an expiry that is nearly a full TTL
   * away means that the message left within the cooldown.
   */
  async renewInvitations(
    ctx: RequestContext,
    ids: string[],
    locale?: MailLocale,
  ): Promise<ServiceResult<RenewInvitationsResult>> {
    if (!ctx.activeOrgId || !ctx.orgRoleId) return failure('FORBIDDEN');
    const orgId = ctx.activeOrgId;
    const baseUrl = process.env.NEXT_PUBLIC_SITE_URL;
    if (!baseUrl) return failure('INTERNAL_SERVER');

    const supabase = await this.clientFactory();
    const { data, error } = await supabase
      .from('invitations')
      .select('id, email, token, is_accepted, inviter_id, group_id, target_org_role_id')
      .eq('organization_id', orgId)
      .in('id', ids);
    if (error) return toDbFailure(error);
    const rows = new Map(dbRows(data).map((row) => [row.id, row]));

    // One instant for the new expiry and the write's cutoff: a row sent at this
    // moment is above the cutoff, so the cooldown refuses it (#1322).
    const now = new Date();
    const expiresAt = invitationExpiryFrom(now);
    const sentBefore = invitationRenewalCutoff(now);
    const result: RenewInvitationsResult = { renewed: [], skipped: [] };
    const jobs: InviteMailJob[] = [];

    for (const id of new Set(ids)) {
      const row = rows.get(id);
      if (!row) {
        result.skipped.push({ id, reason: 'NOT_FOUND' });
        continue;
      }
      // An invitation whose inviter lost the authority stays dead at accept time.
      const authorized =
        !row.is_accepted &&
        (await this.isInviteAuthorized({
          inviterId: row.inviter_id,
          groupId: row.group_id,
          targetOrgRoleId: row.target_org_role_id,
        }));
      if (!authorized) {
        result.skipped.push({ id, reason: 'FORBIDDEN' });
        continue;
      }
      // The condition is part of the write, so two requests cannot both renew.
      const updated = await supabase
        .from('invitations')
        .update({ expires_at: expiresAt.toISOString() })
        .eq('id', id)
        .eq('organization_id', orgId)
        .eq('is_accepted', false)
        .lt('expires_at', sentBefore.toISOString())
        .select('id');
      if (updated.error) return toDbFailure(updated.error);
      if (dbRows(updated.data).length === 0) {
        result.skipped.push({ id, reason: 'CONFLICT' });
        continue;
      }
      result.renewed.push({ id, expiresAt: expiresAt.toISOString() });
      jobs.push({ invitationId: id, email: row.email, token: row.token, locale });
    }

    await this.sendInvitationMails(ctx, orgId, baseUrl, expiresAt, jobs);

    return success(result);
  }
}
export const invitationService = wrapService(
  new InvitationService(createClient, createServiceClient, getMailer, notificationService),
  'invitation.service',
);
