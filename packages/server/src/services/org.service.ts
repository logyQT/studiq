import { type BrandingMember, resolveMemberBranding } from '@studiq/server/lib/branding';
import type { BrandingSnapshot } from '@studiq/palette';
import { AccountType, type ActiveScope, Permission, type RequestContext } from '@studiq/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { sameOrgId } from '@studiq/server/lib/org-id';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbNested, dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

export interface MyOrg {
  id: string;
  name: string;
  orgRoleName: string;
  orgRoleDisplayName?: string;
  orgRoleId: string;
  isActive: boolean;
  logo_url: string | null;
  brand_color: string | null;
  brand_background_color: string | null;
  brand_accent_color: string | null;
  brand_scheme: string;
  /**
   * Whether this membership's role carries `org.billing.manage` in that
   * organization — what the org checkout control is allowed to key on.
   * The client cannot read another organization's permission map, so the
   * row that names the membership carries its own answer (design §2.3).
   * Presence, not scope: `org.*` keys are `organization`-only in the
   * catalog, and the nav gate asks the same question.
   */
  canBill: boolean;
}

export class OrgService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async listOrgs(
    ctx: RequestContext,
    personalRequested = false,
  ): Promise<ServiceResult<{ activeScope: ActiveScope; orgs: MyOrg[] }>> {
    const supabase = await this.clientFactory();

    const { data: membershipRows, error: mError } = await supabase
      .from('org_members')
      .select(
        'organization_id, org_role_id, joined_at, org_roles(name, display_name, org_role_permissions(permission_key))',
      )
      .eq('user_id', ctx.userId)
      // Deterministic first membership for the client auto-select and the
      // server's pre-cookie branding fallback.
      .order('joined_at', { ascending: true, nullsFirst: false })
      .order('organization_id', { ascending: true });

    if (mError) return toDbFailure(mError);

    const activeScope: ActiveScope =
      ctx.activeOrgId != null
        ? 'org'
        : ctx.accountType === AccountType.MANAGER
          ? 'unset'
          : personalRequested
            ? 'personal'
            : 'unset';

    const memberships = dbRows(membershipRows);
    if (memberships.length === 0) {
      return success({ activeScope, orgs: [] });
    }

    const orgIds = memberships.map((m) => m.organization_id);

    // The branding seeds and scheme ride along so the navbar and the client
    // palette provider can render org branding without a second request.
    const { data: orgs, error: oError } = await supabase
      .from('organizations')
      .select(
        'id, name, logo_url, brand_color, brand_background_color, brand_accent_color, brand_scheme',
      )
      .in('id', orgIds);

    if (oError) return toDbFailure(oError);

    const orgMap = new Map(orgs.map((o) => [o.id, o]));

    return success({
      activeScope,
      orgs: memberships.map((m) => {
        const orgRole = dbNested(m.org_roles);
        const org = orgMap.get(m.organization_id);
        const roleName = orgRole?.name ?? 'member';
        return {
          id: m.organization_id,
          name: org?.name ?? 'Unknown',
          orgRoleName: roleName,
          orgRoleDisplayName: orgRole?.display_name ?? roleName,
          orgRoleId: m.org_role_id,
          isActive: sameOrgId(m.organization_id, ctx.activeOrgId),
          logo_url: org?.logo_url ?? null,
          brand_color: org?.brand_color ?? null,
          brand_background_color: org?.brand_background_color || null,
          brand_accent_color: org?.brand_accent_color || null,
          brand_scheme: org?.brand_scheme || 'user',
          canBill: dbRows(orgRole?.org_role_permissions).some(
            (row) => row.permission_key === Permission.ORG_BILLING_MANAGE,
          ),
        };
      }),
    });
  }

  async verifyMembership(
    userId: string,
    orgId: string,
  ): Promise<ServiceResult<{ organization_id: string; org_role_id: string | null }>> {
    const supabase = await this.clientFactory();

    const { data, error } = await supabase
      .from('org_members')
      .select('organization_id, org_role_id')
      .eq('user_id', userId)
      .eq('organization_id', orgId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return failure('NOT_FOUND');

    return success(data);
  }

  /** What the switched-to organization paints, so the client has it before its own reads answer. */
  async resolveBranding(member: BrandingMember): Promise<BrandingSnapshot | null> {
    return resolveMemberBranding(await this.clientFactory(), member);
  }
}
export const orgService = wrapService(new OrgService(createClient), 'org.service');
