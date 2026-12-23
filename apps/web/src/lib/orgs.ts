import type { ActiveScope } from '@studiq/authz';
import type { BrandingSnapshot } from '@studiq/palette';
import type { QueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '@/lib/api';
import {
  rearmSupersededAutoSelect,
  resetAutoSelect,
  settleChosenAutoSelect,
  supersedeAutoSelect,
} from '@/lib/org-auto-select';
import { brandingKeys, entitlementKeys } from '@/lib/query-keys';

export interface OrgMembership {
  id: string;
  name: string;
  slug?: string;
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
  /** Primary seed, or null when unset. */
  brand_color?: string | null;
  /** Background seed, or null for the default surface tint. */
  brand_background_color?: string | null;
  /** Accent seed, or null to derive the accent from the primary hue. */
  brand_accent_color?: string | null;
  /** `user`, `system`, `light` or `dark`; enforced while this org is active. */
  brand_scheme?: string | null;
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

export interface SwitchOrgAnswer {
  scope: 'org' | 'personal';
  orgId: string | null;
  /** What the target organization paints; null for personal scope and without the entitlement. */
  branding: BrandingSnapshot | null;
}

/**
 * Put a switch answer into the cache. The branding goes in first, so no render
 * sees the new organization without it. Only the latest switch is kept: an
 * older snapshot must not paint when its organization is entered another way.
 *
 * Entitlements cached from an earlier visit to the target are dropped for the
 * same reason: they predate this answer and would outrank it until the refetch.
 * An entry on screen belongs to the organization already active and stays.
 */
export function applySwitchAnswer(
  queryClient: QueryClient,
  orgId: string | null,
  branding: BrandingSnapshot | null,
): void {
  queryClient.removeQueries({ queryKey: brandingKeys.all });
  queryClient.removeQueries({
    queryKey: entitlementKeys.org(orgId),
    exact: true,
    type: 'inactive',
  });
  if (orgId) queryClient.setQueryData(brandingKeys.switched(orgId), branding);
  queryClient.setQueryData<OrgsPayload>(['orgs'], (previous) => withActiveOrg(previous, orgId));
  void queryClient.invalidateQueries({ queryKey: ['orgs'] });
}

/**
 * Switch the active scope from a page that does not own `useOrgs`' mutation (the
 * post-checkout pages). Those pages post the switch themselves, so they must run
 * the same first-org handover: the explicit choice cancels the selection in
 * flight, and a failed choice reopens the cancelled attempt instead of leaving
 * the gate on a record nothing will settle (#1852).
 *
 * The cache flip matches the hook: the new scope is live in the cookies, so the
 * cached active flag must change on this tick, before the refetch answers.
 */
export async function switchScope(
  queryClient: QueryClient,
  userId: string | null,
  body: { orgId: string } | { scope: 'personal' },
): Promise<SwitchOrgAnswer> {
  if (userId) supersedeAutoSelect(userId);
  let answer: SwitchOrgAnswer;
  try {
    answer = await apiPost<SwitchOrgAnswer>('/api/v1/me/orgs/switch', body);
  } catch (error) {
    if (userId) rearmSupersededAutoSelect(userId);
    throw error;
  }
  const orgId =
    answer.scope === 'personal' ? null : (answer.orgId ?? ('orgId' in body ? body.orgId : null));
  if (userId) {
    if (answer.scope === 'personal') resetAutoSelect(userId);
    else settleChosenAutoSelect(userId);
  }
  applySwitchAnswer(queryClient, orgId, answer.branding);
  return answer;
}
