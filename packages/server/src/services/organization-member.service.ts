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

/** One `org_members` row as the roster reads select it (with its joins). */
interface MemberRow {
  user_id: string;
  org_role_id: string;
  joined_at: string | null;
  org_roles: { name: string; display_name: string | null; entitlement_profile: string };
  profiles: {
    email: string;
    full_name: string | null;
    created_at: string | null;
    account_type: Database['public']['Enums']['account_type'] | null;
  };
}

type GroupMembership = { id: string; name: string; role: string };

/** PostgREST answers at most 1000 rows, so both roster reads page by page. */
const ROW_PAGE = 1000;
/** Ids in one `in()` filter; more would make the request URL too long. */
const ID_CHUNK = 200;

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
      /** The persona seat assignment validates against (D33); null for an untyped member (ADR-0016 §4.4). */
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

    // PostgREST answers at most ROW_PAGE rows and drops the rest, so the roster
    // reads every page (#1715).
    const rows: MemberRow[] = [];
    for (let from = 0; ; from += ROW_PAGE) {
      const page = await this.memberPage(supabase, ctx.activeOrgId, roleFilter, from);
      if (!page.success) return page;
      rows.push(...page.data);
      if (page.data.length < ROW_PAGE) break;
    }

    const groups = await this.groupMemberships(
      supabase,
      rows.map((member) => member.user_id),
      ctx.activeOrgId,
    );
    if (!groups.success) return groups;

    return success(toMemberRows(rows, ctx.activeOrgId, groups.data));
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
    const matched: MemberRow[] = [];
    for (let from = 0; ; from += ROW_PAGE) {
      const page = await this.memberPage(supabase, organizationId, options.role, from);
      if (!page.success) return page;
      matched.push(
        ...page.data.filter(({ profiles }) =>
          [profiles.email, profiles.full_name ?? ''].some((text) =>
            text.toLowerCase().includes(needle),
          ),
        ),
      );
      if (matched.length > MEMBER_EXPORT_MAX_ROWS) return failure('UNPROCESSABLE_ENTITY');
      if (page.data.length < ROW_PAGE) break;
    }

    const userIds = matched.map((member) => member.user_id);
    const groups: Record<string, GroupMembership[]> = {};
    const seatPlans = new Map<string, string>();
    for (let from = 0; from < userIds.length; from += ID_CHUNK) {
      const chunk = userIds.slice(from, from + ID_CHUNK);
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

  /**
   * One page of the roster. `joined_at` is not unique, so `user_id` makes the
   * order total and a page boundary cannot repeat or skip a member (#1715).
   */
  private async memberPage(
    supabase: SupabaseClient<Database>,
    organizationId: string,
    roleFilter: string | undefined,
    from: number,
  ): Promise<ServiceResult<MemberRow[]>> {
    let query = supabase
      .from('org_members')
      .select(
        'user_id, org_role_id, joined_at, org_roles!inner(name, display_name, entitlement_profile), profiles!inner(id, email, full_name, created_at, account_type)',
      )
      .eq('organization_id', organizationId);

    if (roleFilter) query = query.eq('org_roles.name', roleFilter);

    const { data, error } = await query
      .order('joined_at', { ascending: false })
      .order('user_id')
      .range(from, from + ROW_PAGE - 1);
    if (error) return toDbFailure(error);

    return success(dbRows(data));
  }

  /**
   * Group chips for a member list, which can hold every member of a large
   * organisation. The ids go in filters of ID_CHUNK, and each filter still
   * reads pages of ROW_PAGE: 200 members in six groups is more rows than
   * PostgREST answers at once, and a chip loop must not lose the rest.
   */
  private async groupMemberships(
    supabase: SupabaseClient<Database>,
    userIds: string[],
    organizationId: string,
  ): Promise<ServiceResult<Record<string, GroupMembership[]>>> {
    const groupsByUserId: Record<string, GroupMembership[]> = {};

    for (let start = 0; start < userIds.length; start += ID_CHUNK) {
      const chunk = userIds.slice(start, start + ID_CHUNK);
      for (let from = 0; ; from += ROW_PAGE) {
        const { data, error } = await supabase
          .from('group_members')
          .select('user_id, role, groups!inner(id, name)')
          .in('user_id', chunk)
          .eq('groups.organization_id', organizationId)
          .order('id')
          .range(from, from + ROW_PAGE - 1);

        if (error) return toDbFailure(error);

        const page = dbRows(data);
        for (const gm of page) {
          const group = gm.groups;
          const memberships = (groupsByUserId[gm.user_id] ??= []);
          memberships.push({ id: group.id, name: group.name, role: gm.role });
        }
        if (page.length < ROW_PAGE) break;
      }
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
