import { Permission, scopeCovers, type RequestContext } from '@studiq/authz';
import { generatePalette, type BrandScheme } from '@studiq/palette';
import { wrapService } from '@studiq/server/lib/observability';
import { sameOrgId } from '@studiq/server/lib/org-id';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  CreateOrganizationInput,
  UpdateOrganizationInput,
} from '@studiq/server/models/organization.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ZodIssue } from 'zod';
import type { Database } from '../types/database';

export class OrganizationService {
  constructor(
    private clientFactory: () => Promise<SupabaseClient<Database>>,
    // RLS makes `organizations` / `groups` / `group_members` / `org_members`
    // invisible until the caller is a member of the org, so the provisioning
    // sequence (and org deletion, which has no DELETE policy at all) has to run
    // on the service-role client. `delete` therefore re-checks `org.admin` in
    // the request context explicitly before touching the admin client.
    private createAdminClient: () => SupabaseClient<Database> = createServiceClient,
  ) {}

  async create(ctx: RequestContext, data: CreateOrganizationInput) {
    return this.createForUser(ctx.userId, data);
  }

  /**
   * Same provisioning, addressed by user id. The first-run finalize route has
   * only a `SessionContext` (a proven user, no persona) and must create the
   * space before the refreshed claim is available, so it cannot build a
   * `RequestContext`. Nothing below reads the context beyond the user id.
   */
  /**
   * The organization, its default group and the creator as that group's teacher.
   * A failure deletes the organization, so this step never leaves a space with
   * no membership: the first-run retry then creates a fresh one instead of
   * adopting an orphan (R1).
   */
  async createForUser(userId: string, data: CreateOrganizationInput) {
    const supabase = this.createAdminClient();

    const { data: organization, error } = await supabase
      .from('organizations')
      .insert({ name: data.name })
      .select()
      .single();

    if (error) return toDbFailure(error);

    const newOrg = organization;

    const defaultGroupName = 'Członkowie';
    const { error: ge } = await supabase.from('groups').insert({
      organization_id: newOrg.id,
      name: defaultGroupName,
      description: null,
      is_default: true,
    });
    if (ge) {
      await supabase.from('organizations').delete().eq('id', newOrg.id);
      return toDbFailure(ge);
    }

    const { data: defaultGroup, error: groupError } = await supabase
      .from('groups')
      .select('id')
      .eq('organization_id', newOrg.id)
      .eq('is_default', true)
      .single();
    if (groupError) {
      await supabase.from('organizations').delete().eq('id', newOrg.id);
      return toDbFailure(groupError);
    }

    const { error: me } = await supabase.from('group_members').insert({
      group_id: defaultGroup.id,
      user_id: userId,
      role: 'teacher',
    });
    if (me) {
      await supabase.from('organizations').delete().eq('id', newOrg.id);
      return toDbFailure(me);
    }

    return success(newOrg);
  }

  async createAndJoin(
    ctx: RequestContext,
    data: CreateOrganizationInput,
  ): Promise<ServiceResult<Record<string, unknown>>> {
    return this.createAndJoinForUser(ctx.userId, data);
  }

  /** `createAndJoin` for a caller the route knows only by id (first-run finalize). */
  async createAndJoinForUser(
    userId: string,
    data: CreateOrganizationInput,
  ): Promise<ServiceResult<Record<string, unknown>>> {
    const base = await this.createForUser(userId, data);
    if (!base.success) return base;

    const org = base.data;
    const joined = await this.joinOrganizationForUser(userId, org.id);

    if (isFailure(joined)) {
      // The direct create path is all or nothing: a role read or membership
      // insert failure removes the space it just made.
      const supabase = this.createAdminClient();
      await supabase.from('organizations').delete().eq('id', org.id);
      return joined;
    }

    return success({ ...org, ...joined.data });
  }

  /**
   * The rest of provisioning for an organization that already exists: the
   * system roles and the creator's admin membership. It is idempotent on
   * `org_members`, so a first-run retry repairs a half-provisioned space
   * instead of creating a second one (R1). It does not delete the organization
   * on failure; the caller owns that decision.
   */
  async joinOrganizationForUser(
    userId: string,
    organizationId: string,
  ): Promise<ServiceResult<Record<string, unknown>>> {
    const supabase = this.createAdminClient();

    const { data: roles, error: rolesError } = await supabase
      .from('org_roles')
      .select('id, name')
      .eq('organization_id', organizationId)
      .eq('is_system', true);

    if (rolesError) return failure('INTERNAL_SERVER');

    const systemRoles = dbRows(roles);
    const adminRole = systemRoles.find((r) => r.name === 'admin');
    const teacherRole = systemRoles.find((r) => r.name === 'teacher');
    const memberRole = systemRoles.find((r) => r.name === 'member');

    if (!adminRole || !teacherRole || !memberRole) return failure('INTERNAL_SERVER');

    const { error: memberError } = await supabase.from('org_members').upsert(
      {
        organization_id: organizationId,
        user_id: userId,
        org_role_id: adminRole.id,
      },
      { onConflict: 'organization_id,user_id' },
    );

    if (memberError) return toDbFailure(memberError);

    const { data: defaultGroup } = await supabase
      .from('groups')
      .select('id')
      .eq('organization_id', organizationId)
      .eq('is_default', true)
      .maybeSingle();

    return success({
      adminRoleId: adminRole.id,
      teacherRoleId: teacherRole.id,
      memberRoleId: memberRole.id,
      defaultGroupId: defaultGroup?.id ?? null,
    });
  }

  async getAll() {
    const supabase = await this.clientFactory();

    const { data: organizations, error } = await supabase
      .from('organizations')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) return toDbFailure(error);

    const orgIds = organizations.map((o: { id: string }) => o.id);

    if (orgIds.length === 0) return success([]);

    const [memberResult, groupResult, roleResult] = await Promise.all([
      supabase.from('org_members').select('organization_id').in('organization_id', orgIds),
      supabase.from('groups').select('organization_id').in('organization_id', orgIds),
      supabase.from('org_roles').select('organization_id').in('organization_id', orgIds),
    ]);

    const memberCounts: Record<string, number> = {};
    for (const m of memberResult.data ?? []) {
      memberCounts[m.organization_id] = (memberCounts[m.organization_id] ?? 0) + 1;
    }

    const groupCounts: Record<string, number> = {};
    for (const g of groupResult.data ?? []) {
      groupCounts[g.organization_id] = (groupCounts[g.organization_id] ?? 0) + 1;
    }

    const roleCounts: Record<string, number> = {};
    for (const r of roleResult.data ?? []) {
      roleCounts[r.organization_id] = (roleCounts[r.organization_id] ?? 0) + 1;
    }

    return success(
      organizations.map((org: { id: string }) => ({
        ...org,
        member_count: memberCounts[org.id] ?? 0,
        group_count: groupCounts[org.id] ?? 0,
        role_count: roleCounts[org.id] ?? 0,
      })),
    );
  }

  async getById(id: string) {
    const supabase = await this.clientFactory();

    const { data: organization, error } = await supabase
      .from('organizations')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!organization) return failure('NOT_FOUND');

    return success(organization);
  }

  async getByIdWithDetails(id: string) {
    const supabase = await this.clientFactory();

    const { data: org, error } = await supabase
      .from('organizations')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!org) return failure('NOT_FOUND');

    const [membersResult, groupsResult, rolesResult] = await Promise.all([
      supabase
        .from('org_members')
        .select('user_id, joined_at, profiles!inner(full_name, email), org_roles!inner(name)')
        .eq('organization_id', id)
        .order('joined_at', { ascending: false }),
      supabase.from('groups').select('id, name').eq('organization_id', id).order('name'),
      supabase
        .from('org_roles')
        .select('id, name, description, is_system')
        .eq('organization_id', id)
        .order('is_system', { ascending: false })
        .order('name'),
    ]);

    const roleIds = (rolesResult.data ?? []).map((r: { id: string }) => r.id);
    const permCounts =
      roleIds.length > 0
        ? await supabase
            .from('org_role_permissions')
            .select('org_role_id')
            .in('org_role_id', roleIds)
        : { data: [] as { org_role_id: string }[] };

    const permCountMap: Record<string, number> = {};
    for (const p of permCounts.data ?? []) {
      permCountMap[p.org_role_id] = (permCountMap[p.org_role_id] ?? 0) + 1;
    }

    const groupIds = (groupsResult.data ?? []).map((g: { id: string }) => g.id);
    const groupMembersResult =
      groupIds.length > 0
        ? await supabase.from('group_members').select('group_id, role').in('group_id', groupIds)
        : { data: [] as { group_id: string; role: string }[] };

    const memberCountMap: Record<string, number> = {};
    const teacherCountMap: Record<string, number> = {};
    for (const gm of groupMembersResult.data ?? []) {
      memberCountMap[gm.group_id] = (memberCountMap[gm.group_id] ?? 0) + 1;
      if (gm.role === 'teacher') {
        teacherCountMap[gm.group_id] = (teacherCountMap[gm.group_id] ?? 0) + 1;
      }
    }

    return success({
      ...org,
      members: (membersResult.data ?? []).map((m) => ({
        id: m.user_id,
        full_name: m.profiles.full_name ?? null,
        email: m.profiles.email,
        role_name: m.org_roles.name,
        joined_at: m.joined_at,
      })),
      groups: (groupsResult.data ?? []).map((g: { id: string; name: string }) => ({
        id: g.id,
        name: g.name,
        member_count: memberCountMap[g.id] ?? 0,
        teacher_count: teacherCountMap[g.id] ?? 0,
      })),
      roles: (rolesResult.data ?? []).map(
        (r: {
          id: string;
          name: string;
          description: string | null;
          is_system: boolean | null;
        }) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          is_system: r.is_system,
          permission_count: permCountMap[r.id] ?? 0,
        }),
      ),
    });
  }

  async update(id: string, data: UpdateOrganizationInput) {
    const supabase = await this.clientFactory();

    const hasSeedField =
      data.brandColor !== undefined ||
      data.brandBackgroundColor !== undefined ||
      data.brandAccentColor !== undefined;
    if (hasSeedField) {
      // The seeds are validated together, so a partial update merges over the
      // stored row before the generator runs.
      const { data: current, error: currentError } = await supabase
        .from('organizations')
        .select('brand_color, brand_background_color, brand_accent_color')
        .eq('id', id)
        .maybeSingle();
      if (currentError) return toDbFailure(currentError);
      if (!current) return failure('NOT_FOUND');

      const result = generatePalette({
        primary: data.brandColor !== undefined ? data.brandColor : current.brand_color,
        background:
          data.brandBackgroundColor !== undefined
            ? data.brandBackgroundColor
            : current.brand_background_color,
        accent:
          data.brandAccentColor !== undefined ? data.brandAccentColor : current.brand_accent_color,
      });
      if (!result.ok) {
        const issues: ZodIssue[] = result.errors.map((error) => ({
          code: 'custom',
          path: [error.field],
          message: error.code,
        }));
        return failure('UNPROCESSABLE_ENTITY', issues);
      }
    }

    const updateData: {
      name?: string;
      logo_url?: string;
      brand_color?: string | null;
      brand_background_color?: string | null;
      brand_accent_color?: string | null;
      brand_scheme?: BrandScheme;
    } = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.logoUrl !== undefined) updateData.logo_url = data.logoUrl;
    if (data.brandColor !== undefined) updateData.brand_color = data.brandColor;
    if (data.brandBackgroundColor !== undefined)
      updateData.brand_background_color = data.brandBackgroundColor;
    if (data.brandAccentColor !== undefined) updateData.brand_accent_color = data.brandAccentColor;
    if (data.brandScheme !== undefined) updateData.brand_scheme = data.brandScheme;

    const { data: organization, error } = await supabase
      .from('organizations')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (error) return toDbFailure(error);

    return success(organization);
  }

  async delete(ctx: RequestContext, id: string) {
    // organizations deliberately has no DELETE policy (provisioning/deletion
    // is service-role only), so a user-session delete would silently affect
    // zero rows and there is no RLS twin by construction. Because the delete
    // itself bypasses RLS, authorization happens here: the caller must hold
    // `org.admin` at organization scope in their active org (the cookie is
    // client-controlled), and the active org must be the one being deleted.
    if (!sameOrgId(ctx.activeOrgId, id)) return failure('FORBIDDEN');
    if (!scopeCovers(ctx.permissionScopes[Permission.ORG_ADMIN], 'organization')) {
      return failure('FORBIDDEN');
    }

    const supabase = this.createAdminClient();

    const { data: exists } = await supabase
      .from('organizations')
      .select('id')
      .eq('id', id)
      .single();

    if (!exists) {
      return failure('NOT_FOUND');
    }

    const { error } = await supabase.from('organizations').delete().eq('id', id);

    if (error) return toDbFailure(error);

    return success({ success: true });
  }
}
export const organizationService = wrapService(
  new OrganizationService(createClient, createServiceClient),
  'organization.service',
);
