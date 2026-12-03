import type { RequestContext } from '@studiq/authz';
import {
  type ExportedMember,
  MEMBER_EXPORT_MAX_ROWS,
  memberExportFilename,
  membersToCsv,
} from '@studiq/server/lib/member-export';
import { wrapService } from '@studiq/server/lib/observability';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/** One `org_members` row as `listMembers` selects it (with its joins). */
interface MemberRow {
  user_id: string;
  org_role_id: string;
  org_roles: { name: string; display_name: string | null; entitlement_profile: string };
  profiles: {
    email: string;
    full_name: string | null;
    created_at: string | null;
    account_type: string;
  };
}

type GroupMembership = { id: string; name: string; role: string };

/** PostgREST answers at most 1000 rows, so the export reads page by page. */
const EXPORT_PAGE = 1000;
/** Ids in one `in()` filter; more would make the request URL too long. */
const EXPORT_ID_CHUNK = 200;

export interface MemberExportOptions {
  role?: string;
  search?: string;
  includeSeats: boolean;
}

/** One response shape for the member list, so its fields cannot drift. */
export function toMemberRows(
  rows: MemberRow[],
  organizationId: string,
  groupsByUserId: Record<string, GroupMembership[]>,
) {
  return rows.map((row) => {
    const profile = row.profiles;
    const orgRole = row.org_roles;
    const roleName = orgRole.name;
    return {
      id: row.user_id,
      email: profile.email,
      full_name: profile.full_name,
      /** The persona seat assignment validates against (D33); NOT NULL. */
      accountType: profile.account_type,
      orgRoleName: roleName,
      orgRoleDisplayName: orgRole.display_name ?? roleName,
      // The role's entitlement profile (`all`/`learner`/`none`), which is what
      // "is this holder a learner" means (ADR-0015 §5.3). The name is
      // user-editable and a custom role carries any name, so a surface that
      // classifies members must read this field, never `orgRoleName`.
      entitlementProfile: orgRole.entitlement_profile,
      orgRoleId: row.org_role_id,
      organization_id: organizationId,
      created_at: profile.created_at,
      groups: groupsByUserId[row.user_id] ?? [],
    };
  });
}

export class OrganizationMemberService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async getProfile(ctx: RequestContext) {
    const supabase = await this.clientFactory();

    const { data: profile, error } = await supabase
      .from('profiles')
      .select('id, email, full_name, created_at')
      .eq('id', ctx.userId)
      .maybeSingle();

    if (error || !profile) {
      return failure('NOT_FOUND');
    }

    return success(profile);
  }

  async listMembers(ctx: RequestContext, roleFilter?: string) {
    const supabase = await this.clientFactory();

    if (!ctx.activeOrgId) {
      return failure('FORBIDDEN');
    }

    let query = supabase
      .from('org_members')
      .select(
        'user_id, org_role_id, org_roles!inner(name, display_name, entitlement_profile), profiles!inner(id, email, full_name, created_at, account_type)',
      )
      .eq('organization_id', ctx.activeOrgId);

    if (roleFilter) {
      query = query.eq('org_roles.name', roleFilter);
    }

    const { data, error } = await query.order('joined_at', { ascending: false });
    if (error) return toDbFailure(error);

    const groups = await this.groupMemberships(
      supabase,
      data.map((m) => m.user_id),
      ctx.activeOrgId,
    );
    if (!groups.success) return groups;

    return success(toMemberRows(data, ctx.activeOrgId, groups.data));
  }

  /**
   * The member list as a CSV file (#1348), filtered as the members page filters it: the role name,
   * and a case-insensitive part of the full name or the e-mail.
   */
  async exportMembers(
    ctx: RequestContext,
    options: MemberExportOptions,
    now: Date = new Date(),
  ): Promise<ServiceResult<{ body: string; filename: string }>> {
    const organizationId = ctx.activeOrgId;
    if (!organizationId) return failure('FORBIDDEN');
    const supabase = await this.clientFactory();

    const { data: organization, error: organizationError } = await supabase
      .from('organizations')
      .select('name')
      .eq('id', organizationId)
      .maybeSingle();
    if (organizationError) return toDbFailure(organizationError);
    if (!organization) return failure('NOT_FOUND');

    const needle = options.search?.toLowerCase() ?? '';
    const matched = [];
    for (let from = 0; ; from += EXPORT_PAGE) {
      let query = supabase
        .from('org_members')
        .select(
          'user_id, joined_at, org_roles!inner(name, display_name), profiles!inner(email, full_name)',
        )
        .eq('organization_id', organizationId);
      if (options.role) query = query.eq('org_roles.name', options.role);
      const { data, error } = await query
        .order('joined_at', { ascending: false })
        .order('user_id')
        .range(from, from + EXPORT_PAGE - 1);
      if (error) return toDbFailure(error);

      const page = dbRows(data);
      matched.push(
        ...page.filter(({ profiles }) =>
          [profiles.email, profiles.full_name ?? ''].some((text) =>
            text.toLowerCase().includes(needle),
          ),
        ),
      );
      if (matched.length > MEMBER_EXPORT_MAX_ROWS) return failure('UNPROCESSABLE_ENTITY');
      if (page.length < EXPORT_PAGE) break;
    }

    const userIds = matched.map((member) => member.user_id);
    const groups: Record<string, GroupMembership[]> = {};
    const seatPlans = new Map<string, string>();
    for (let from = 0; from < userIds.length; from += EXPORT_ID_CHUNK) {
      const chunk = userIds.slice(from, from + EXPORT_ID_CHUNK);
      const memberships = await this.groupMemberships(supabase, chunk, organizationId);
      if (!memberships.success) return memberships;
      Object.assign(groups, memberships.data);

      if (!options.includeSeats) continue;
      const { data, error } = await supabase
        .from('org_seat_assignments')
        .select('user_id, pool:org_seat_pools!inner(plan_key)')
        .eq('organization_id', organizationId)
        .in('user_id', chunk);
      if (error) return toDbFailure(error);
      for (const seat of dbRows(data)) seatPlans.set(seat.user_id, seat.pool.plan_key);
    }

    const members: ExportedMember[] = matched.map((member) => ({
      fullName: member.profiles.full_name,
      email: member.profiles.email,
      role: member.org_roles.display_name || member.org_roles.name,
      groups: (groups[member.user_id] ?? []).map((group) => group.name),
      seatPlan: seatPlans.get(member.user_id) ?? null,
      joinedAt: member.joined_at,
    }));

    return success({
      body: membersToCsv(members, options.includeSeats),
      filename: memberExportFilename(organization.name, now),
    });
  }

  /** Group chips for a member list: one read covers every member on the page. */
  private async groupMemberships(
    supabase: SupabaseClient<Database>,
    userIds: string[],
    organizationId: string,
  ): Promise<ServiceResult<Record<string, GroupMembership[]>>> {
    const { data, error } = await supabase
      .from('group_members')
      .select('user_id, role, groups!inner(id, name)')
      .in('user_id', userIds)
      .eq('groups.organization_id', organizationId);

    if (error) return toDbFailure(error);

    const groupsByUserId: Record<string, GroupMembership[]> = {};
    for (const gm of dbRows(data)) {
      const group = gm.groups;
      const memberships = (groupsByUserId[gm.user_id] ??= []);
      memberships.push({ id: group.id, name: group.name, role: gm.role });
    }
    return success(groupsByUserId);
  }

  async changeRole(ctx: RequestContext, targetUserId: string, newOrgRoleId: string) {
    const supabase = await this.clientFactory();

    if (!ctx.activeOrgId) {
      return failure('FORBIDDEN');
    }

    if (targetUserId === ctx.userId) {
      return failure('FORBIDDEN');
    }

    // The RLS manager predicate + validate_org_member_org_role trigger are the
    // authoritative gates; this lookup turns a cross-org role id into a clean
    // 403 instead of a database error and avoids a pointless update.
    const { data: role, error: roleError } = await supabase
      .from('org_roles')
      .select('id, organization_id')
      .eq('id', newOrgRoleId)
      .eq('organization_id', ctx.activeOrgId)
      .maybeSingle();
    if (roleError) return toDbFailure(roleError);
    if (!role) return failure('FORBIDDEN');

    // §4.4 "grant only what you hold": the new role must be one the caller may
    // assign (org.admin holder, or every target-role key covered). The UPDATE
    // policy's WITH CHECK enforces the same predicate at the table (R4 twin);
    // the wrapper runs as the signed-in caller on this user client.
    const { data: mayAssign, error: assignError } = await supabase.rpc(
      'rls_caller_may_assign_org_role',
      { p_role_id: newOrgRoleId },
    );
    if (assignError || !mayAssign) return failure('FORBIDDEN');

    const { data: updated, error } = await supabase
      .from('org_members')
      .update({ org_role_id: newOrgRoleId })
      .eq('organization_id', ctx.activeOrgId)
      .eq('user_id', targetUserId)
      .select('user_id');

    if (error) return toDbFailure(error);
    if (dbRows(updated).length === 0) return failure('NOT_FOUND');

    return success({ success: true });
  }

  async removeMember(ctx: RequestContext, targetUserId: string) {
    const supabase = await this.clientFactory();

    if (!ctx.activeOrgId) {
      return failure('FORBIDDEN');
    }

    if (targetUserId === ctx.userId) {
      return failure('FORBIDDEN');
    }

    // group_members rows for this org are removed by the
    // cleanup_group_members_on_org_member_delete trigger (no FK exists — see
    // #249). Do not add a duplicate DELETE here: it would be filtered by the
    // `group.manage` permission policy while removal is gated on `org.member.manage`.
    const { data: removed, error } = await supabase
      .from('org_members')
      .delete()
      .eq('organization_id', ctx.activeOrgId)
      .eq('user_id', targetUserId)
      .select('user_id');

    if (error) return toDbFailure(error);

    // Same contract as changeRole: a foreign/unknown target is NOT_FOUND, never
    // a silent no-op 200 (#189). The row is already scoped to the verified
    // active org, so this cannot distinguish "exists elsewhere" from "does not
    // exist". Returning here also keeps seats untouched for a no-op.
    if (dbRows(removed).length === 0) return failure('NOT_FOUND');

    // A removed member keeps no license. Without this the assignment survives
    // (there is no FK cascade), the pool's `assigned` counter stays consumed,
    // and the RLS-narrowed `profiles` read hides the orphan from /manage/seats.
    // The manager-only DELETE policy on org_seat_assignments is the
    // authoritative gate and `maintain_seat_counts` returns the seat to the
    // pool. Member first, seat second: a failure here leaves a visible orphan
    // the manager can still unassign, not a member without a license.
    const { error: seatError } = await supabase
      .from('org_seat_assignments')
      .delete()
      .eq('organization_id', ctx.activeOrgId)
      .eq('user_id', targetUserId);

    if (seatError) return toDbFailure(seatError);

    return success({ success: true });
  }
}
export const organizationMemberService = wrapService(
  new OrganizationMemberService(createClient),
  'organization-member.service',
);
