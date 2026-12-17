import {
  AccountType,
  isGroupRole,
  type GroupRole,
  type PermissionScope,
  type RequestContext,
  type SessionContext,
} from '@studiq/authz';
import { ACTIVE_ORG_COOKIE } from '@studiq/server/lib/active-org-cookie';
import { isAccountType, isPermissionScope } from '@studiq/server/lib/authz';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { normalizeOrgId } from '@studiq/server/lib/org-id';
import { withRequestInstrumentation } from '@studiq/server/lib/request-instrumentation';
import { dbNested, dbRows } from '@studiq/server/lib/supabase/rows';
import { createClient } from '@studiq/server/lib/supabase/server';
import type { NextRequest, NextResponse } from 'next/server';

export { ERROR_CODE_HEADER, TRACE_ID_HEADER } from '@studiq/server/lib/request-instrumentation';

export interface WithAuthOptions {
  allowedAccountTypes?: AccountType[];
}

/**
 * The one Supabase client a request uses, and the verified claims that prove
 * the caller. `withAuth` keeps the client for its org/group reads; `withSession`
 * needs only the subject.
 *
 * `getClaims()` replaces `getUser()` here: with an asymmetric signing key
 * auth-js verifies the JWT signature locally against the cached JWKS, so an
 * authenticated request costs no `/auth/v1/user` round trip. With a symmetric
 * (HS256) key it falls back to a server check and returns the token payload.
 * Local verification trusts `exp` and the signature only, so a session revoked
 * elsewhere stays usable until the access token expires; the proxy's refresh
 * keeps that window at the token lifetime.
 */
async function resolveCaller() {
  const supabase = await createClient();
  try {
    const { data, error } = await supabase.auth.getClaims();
    return { supabase, claims: error ? null : data?.claims };
  } catch {
    // A malformed or unsupported JWT makes `getClaims` throw where `getUser`
    // returned an error. An unverifiable token is an unauthenticated caller, not
    // a 500: fail closed with the same 401.
    return { supabase, claims: null };
  }
}

function unauthorized() {
  return toNextResponse({ success: false, statusCode: 401, error: 'UNAUTHORIZED' });
}

/**
 * Authenticated request wrapper.
 *
 * The per-request observability lifecycle (root span, `x-trace-id`, metrics,
 * 4xx/5xx logs, error envelope) lives in `withRequestInstrumentation` — shared
 * with the deliberately public routes via `withPublicTracing`. This function
 * only resolves the caller (verified claims, account type, org/group/permission
 * scopes) and then runs the handler.
 */
export async function withAuth(
  req: NextRequest,
  handler: (ctx: RequestContext) => Promise<NextResponse | Response>,
  options?: WithAuthOptions,
): Promise<NextResponse | Response> {
  return withRequestInstrumentation(req, async ({ traceId, span }) => {
    const { supabase, claims } = await resolveCaller();

    // The claims are the proof: without a subject there is no caller. `sub` is
    // typed `string`, so the runtime check reads it through `unknown` — a forged
    // or hand-built payload is not bound by the type.
    const rawUserId: unknown = claims?.sub;
    if (typeof rawUserId !== 'string') {
      return unauthorized();
    }
    const userId = rawUserId;

    // An untyped session carries no valid claim, so the request fails closed
    // until setup writes the persona.
    const rawAccountType: unknown = claims?.app_metadata?.account_type;
    if (!isAccountType(rawAccountType)) {
      return unauthorized();
    }
    const accountType: AccountType = rawAccountType;
    const rawCookieOrgId = req.cookies.get(ACTIVE_ORG_COOKIE)?.value ?? null;
    // The cookie is stored verbatim, while PostgREST returns uuids in lowercase,
    // so the context carries the canonical form. Every comparison against a
    // row's `organization_id` is then a plain string compare (#1759).
    const cookieOrgId = rawCookieOrgId ? normalizeOrgId(rawCookieOrgId) : null;
    // The cookie is only a *hint*. It becomes the tenant scope exclusively when
    // the caller has an `org_members` row for that exact org — membership-row
    // presence is the proof (same rule as the entitlement resolver), so a forged or
    // stale id from a previous session can never widen the tenant scope.
    let activeOrgId: string | null = null;
    let orgRoleId: string | null = null;
    const groupIds: string[] = [];
    const groupRoles: Record<string, GroupRole> = {};
    const permissionScopes: Partial<Record<string, PermissionScope>> = {};

    if (cookieOrgId) {
      // The permission rows ride on the membership read: one round trip answers
      // both the role and its scopes, where a second `org_role_permissions`
      // query cost ~50 ms per request that carried an active org. The join is a
      // left join on purpose: a role the caller cannot read leaves the scopes
      // empty and keeps the membership, which is the old failure mode, instead
      // of dropping the org and group scope with it.
      const [membershipResult, groupsResult] = await Promise.all([
        supabase
          .from('org_members')
          .select('org_role_id, org_roles(org_role_permissions(permission_key, scope))')
          .eq('organization_id', cookieOrgId)
          .eq('user_id', userId)
          .maybeSingle(),
        // The join is the org filter: an embedded `groups` row is filtered by
        // `groups.organization_id`, so a membership in another org's group
        // never reaches the context (ADR-0015 §7.1 — no cross-org union).
        supabase
          .from('group_members')
          .select('group_id, role, groups!inner(organization_id)')
          .eq('user_id', userId)
          .eq('groups.organization_id', cookieOrgId),
      ]);

      const membership = dbNested(membershipResult.data);
      if (membership) {
        activeOrgId = cookieOrgId;
        orgRoleId = membership.org_role_id;

        for (const row of dbRows(dbNested(membership.org_roles)?.org_role_permissions)) {
          if (!isPermissionScope(row.scope)) continue;
          permissionScopes[row.permission_key] = row.scope;
        }

        for (const row of groupsResult.data ?? []) {
          groupIds.push(row.group_id);
          if (isGroupRole(row.role)) groupRoles[row.group_id] = row.role;
        }
      }
    }

    if (options?.allowedAccountTypes && !options.allowedAccountTypes.includes(accountType)) {
      return toNextResponse({ success: false, statusCode: 403, error: 'FORBIDDEN' });
    }

    const ctx: RequestContext = {
      traceId,
      userId,
      accountType,
      orgRoleId,
      activeOrgId,
      url: req.url,
      method: req.method,
      groupIds,
      groupRoles,
      permissionScopes,
      // `app_metadata` is server-owned; `user_metadata` is user-writable and
      // must never turn a feature on (ADR: staging BYOK).
      byokEnabled: claims?.app_metadata?.ai_byok === true,
    };

    span.setAttributes({
      'user.id': userId,
      'user.account_type': accountType,
    });

    return handler(ctx);
  });
}

/**
 * Session-only request wrapper (ADR-0016 §4.2).
 *
 * Proves a user and nothing else: it reads no `account_type` claim, resolves no
 * org or group scope and runs no permission check. It exists for the two
 * surfaces an untyped session must reach — accepting an invitation and writing
 * the first persona — so a wider match cannot be mistaken for an authorizing
 * guard. Permission-bearing routes keep `withAuth()`, unchanged and
 * fail-closed.
 */
export async function withSession(
  req: NextRequest,
  handler: (ctx: SessionContext) => Promise<NextResponse | Response>,
): Promise<NextResponse | Response> {
  return withRequestInstrumentation(req, async ({ traceId, span }) => {
    const { claims } = await resolveCaller();

    const rawUserId: unknown = claims?.sub;
    if (typeof rawUserId !== 'string') {
      return unauthorized();
    }

    span.setAttributes({ 'user.id': rawUserId });

    return handler({
      traceId,
      userId: rawUserId,
      url: req.url,
      method: req.method,
    });
  });
}
