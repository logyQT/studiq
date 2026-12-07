import type { ActiveScope } from '@studiq/authz';
import { apiGet } from '@/lib/api';

export interface OrgMembership {
  id: string;
  name: string;
  slug: string;
  orgRoleName: string;
  /** Localised role label from `org_roles.display_name`, when the API sends it. */
  orgRoleDisplayName?: string;
  orgRoleId: string;
  isActive: boolean;
  /**
   * The membership's role carries `org.billing.manage` in that organization.
   * `/me/orgs` answers it because the client cannot read another org's map, and
   * the org checkout control must key on billing authority, not the role name.
   */
  canBill: boolean;
  /** Org branding (issue #108) — only honored when the `branding` feature is on. */
  logo_url?: string | null;
  brand_color?: string | null;
}

export interface OrgsPayload {
  activeScope: ActiveScope;
  orgs: OrgMembership[];
}

export function fetchOrgs(): Promise<OrgsPayload> {
  return apiGet<OrgsPayload>('/api/v1/me/orgs');
}

/** The cached answer after a switch: one active row, and the layer that row lives in. */
export function withActiveOrg(
  previous: OrgsPayload | undefined,
  orgId: string | null,
): OrgsPayload | undefined {
  if (!previous) return undefined;
  return {
    ...previous,
    activeScope: orgId ? 'org' : 'personal',
    orgs: previous.orgs.map((org) => ({ ...org, isActive: org.id === orgId })),
  };
}
