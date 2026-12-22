import { isAccountType, type RequestContext } from '@studiq/authz';
import { buildBrandingSnapshot, isBrandScheme, type BrandingSnapshot } from '@studiq/palette';
import { ACTIVE_ORG_COOKIE, isPersonalScopeSelected } from '@studiq/server/lib/active-org-cookie';
import { normalizeOrgId } from '@studiq/server/lib/org-id';
import { isRecord } from '@studiq/server/lib/record';
import { createClient } from '@studiq/server/lib/supabase/server';
import { entitlementResolver } from '@studiq/server/services/entitlement.resolver';
import { cookies } from 'next/headers';

/**
 * Resolve the active organization's branding for server rendering.
 *
 * The membership proof and org selection follow `withAuth`: the
 * `active_org_id` cookie is honoured only with an `org_members` row, and a
 * personal-scope choice clears the tenant. With no cookie and no personal
 * choice, the earliest membership (the same order `org.service.listOrgs`
 * returns) is used, so the first-org auto-selection lands on the branding
 * already painted.
 *
 * Returns null when the caller is unauthenticated, not a member, or the org's
 * plan lacks the `branding` entitlement. A failed read returns null instead of
 * failing the page: branding is presentation and the design defaults apply.
 */
export async function resolveActiveBranding(): Promise<BrandingSnapshot | null> {
  try {
    const jar = await cookies();
    const supabase = await createClient();

    let rawClaims: unknown = null;
    try {
      const { data, error } = await supabase.auth.getClaims();
      if (!error) rawClaims = data?.claims ?? null;
    } catch {
      rawClaims = null;
    }
    const claims = isRecord(rawClaims) ? rawClaims : null;

    const rawUserId = claims?.sub;
    const appMetadata: unknown = claims?.app_metadata;
    const metadata = isRecord(appMetadata) ? appMetadata : null;
    const rawAccountType = metadata?.account_type;
    if (typeof rawUserId !== 'string' || !isAccountType(rawAccountType)) return null;

    const rawCookieOrgId = jar.get(ACTIVE_ORG_COOKIE)?.value ?? null;
    let membership: { organization_id: string; org_role_id: string | null } | null = null;

    if (rawCookieOrgId) {
      const cookieOrgId = normalizeOrgId(rawCookieOrgId);
      const { data, error } = await supabase
        .from('org_members')
        .select('organization_id, org_role_id')
        .eq('organization_id', cookieOrgId)
        .eq('user_id', rawUserId)
        .maybeSingle();
      if (error) return null;
      membership = data;
    } else if (!isPersonalScopeSelected(jar)) {
      const { data, error } = await supabase
        .from('org_members')
        .select('organization_id, org_role_id')
        .eq('user_id', rawUserId)
        .order('joined_at', { ascending: true, nullsFirst: false })
        .order('organization_id', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (error) return null;
      membership = data;
    }

    if (!membership) return null;

    const orgId = membership.organization_id;
    const orgRoleId = membership.org_role_id;
    if (!orgRoleId) return null;

    const ctx: RequestContext = {
      traceId: '',
      userId: rawUserId,
      accountType: rawAccountType,
      orgRoleId,
      activeOrgId: orgId,
      url: '',
      method: 'GET',
      groupIds: [],
      groupRoles: {},
      permissionScopes: {},
      byokEnabled: metadata?.ai_byok === true,
    };

    const resolved = await entitlementResolver.resolveEntitlements(ctx);
    if (!resolved.entitlements.includes('branding')) return null;

    const { data: org, error } = await supabase
      .from('organizations')
      .select('logo_url, brand_color, brand_background_color, brand_accent_color, brand_scheme')
      .eq('id', orgId)
      .maybeSingle();
    if (error || !org) return null;

    const scheme = isBrandScheme(org.brand_scheme) ? org.brand_scheme : 'user';
    const result = buildBrandingSnapshot({
      orgId,
      logoUrl: org.logo_url,
      seeds: {
        primary: org.brand_color,
        background: org.brand_background_color,
        accent: org.brand_accent_color,
      },
      scheme,
    });
    return result.ok ? result.snapshot : null;
  } catch {
    return null;
  }
}
