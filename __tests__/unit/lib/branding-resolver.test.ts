import { AccountType, type EntitlementKey, type ResolvedEntitlements } from '@studiq/authz';
import {
  ACTIVE_ORG_COOKIE,
  ACTIVE_SCOPE_COOKIE,
  PERSONAL_SCOPE,
} from '@studiq/server/lib/active-org-cookie';
import { resolveActiveBranding, resolveMemberBranding } from '@studiq/server/lib/branding';
import { createClient } from '@studiq/server/lib/supabase/server';
import { entitlementResolver } from '@studiq/server/services/entitlement.resolver';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient, type MockSupabaseClient } from '#test/helpers/supabase-mock';

const cookiesState = vi.hoisted(() => ({
  values: new Map<string, string>(),
}));

vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) => {
      const value = cookiesState.values.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = 'u-1';
const ROLE_ID = 'role-1';

function resolved(entitlements: EntitlementKey[]): ResolvedEntitlements {
  return {
    entitlements,
    limits: {},
    limitSources: {},
    sources: {
      org: null,
      seat: null,
      personal: null,
      overrides: [],
      revokedOverrides: [],
      flagsOff: [],
    },
    plan: { primary: null, sources: [] },
  };
}

let mock: MockSupabaseClient;
const queryCalls = {
  membershipFilters: [] as Array<[string, string]>,
  membershipOrders: [] as Array<[string, unknown]>,
  orgFilters: [] as Array<[string, string]>,
};

/** Chainable query builder whose terminal answers the supplied result. */
function query(result: { data: unknown; error?: unknown }) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    order: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
  };
  return builder;
}

function signedIn(accountType?: AccountType) {
  mock.auth.getClaims.mockResolvedValue({
    data: {
      claims: {
        sub: USER_ID,
        app_metadata: accountType ? { account_type: accountType } : {},
      },
    },
    error: null,
  });
}

function stubReads(opts: {
  memberships: Record<string, { organization_id: string; org_role_id: string | null } | null>;
  fallback?: { organization_id: string; org_role_id: string | null } | null;
  org?: Record<string, unknown> | null;
  entitlement?: string[];
  membershipError?: unknown;
  orgError?: unknown;
}) {
  const membershipReads: string[] = [];
  mock.from.mockImplementation((table: string) => {
    if (table === 'org_members') {
      let cookieOrg: string | null = null;
      const builder = query({ data: null, error: opts.membershipError ?? null });
      builder.select = vi.fn(() => builder);
      builder.eq = vi.fn((column: string, value: string) => {
        queryCalls.membershipFilters.push([column, value]);
        if (column === 'organization_id') cookieOrg = value;
        return builder;
      });
      builder.order = vi.fn((column: string, options: unknown) => {
        queryCalls.membershipOrders.push([column, options]);
        return builder;
      });
      builder.limit = vi.fn(() => builder);
      builder.maybeSingle = vi.fn(() => {
        if (cookieOrg !== null) {
          membershipReads.push(cookieOrg);
          return Promise.resolve({
            data: opts.memberships[cookieOrg] ?? null,
            error: opts.membershipError ?? null,
          });
        }
        return Promise.resolve({
          data: opts.fallback ?? null,
          error: opts.membershipError ?? null,
        });
      });
      return builder;
    }
    if (table === 'organizations') {
      const builder = query({ data: opts.org ?? null, error: opts.orgError ?? null });
      builder.eq = vi.fn((column: string, value: string) => {
        queryCalls.orgFilters.push([column, value]);
        return builder;
      });
      return builder;
    }
    throw new Error(`unexpected table: ${table}`);
  });
  return membershipReads;
}

const ORG_ROW = {
  logo_url: null,
  brand_color: '#7C3AED',
  brand_background_color: '#FDF2F8',
  brand_accent_color: '#F59E0B',
  brand_scheme: 'light',
};

beforeEach(() => {
  vi.clearAllMocks();
  cookiesState.values.clear();
  queryCalls.membershipFilters.length = 0;
  queryCalls.membershipOrders.length = 0;
  queryCalls.orgFilters.length = 0;
  mock = mockSupabaseClient();
  vi.spyOn(entitlementResolver, 'resolveEntitlements').mockResolvedValue(resolved(['branding']));
});

describe('resolveActiveBranding', () => {
  it('returns null for an unauthenticated or untyped caller', async () => {
    mock.auth.getClaims.mockResolvedValue({ data: null, error: { message: 'no session' } });
    await expect(resolveActiveBranding()).resolves.toBeNull();

    signedIn();
    await expect(resolveActiveBranding()).resolves.toBeNull();
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('resolves the active org palette and scheme from the server', async () => {
    cookiesState.values.set(ACTIVE_ORG_COOKIE, ORG_ID);
    signedIn(AccountType.MANAGER);
    stubReads({
      memberships: { [ORG_ID]: { organization_id: ORG_ID, org_role_id: ROLE_ID } },
      org: ORG_ROW,
    });

    const snapshot = await resolveActiveBranding();

    expect(snapshot).toMatchObject({
      orgId: ORG_ID,
      primaryColor: '#7C3AED',
      backgroundColor: '#FDF2F8',
      accentColor: '#F59E0B',
      scheme: 'light',
    });
    expect(snapshot?.palette?.light.primary).toMatch(/^oklch\(/);
    expect(queryCalls.membershipFilters).toContainEqual(['organization_id', ORG_ID]);
    expect(queryCalls.membershipFilters).toContainEqual(['user_id', USER_ID]);
    expect(queryCalls.orgFilters).toContainEqual(['id', ORG_ID]);
  });

  it('refuses a forged or foreign org cookie instead of painting another tenant', async () => {
    cookiesState.values.set(ACTIVE_ORG_COOKIE, 'foreign-org');
    signedIn(AccountType.MANAGER);
    stubReads({
      memberships: {},
      org: ORG_ROW,
      fallback: { organization_id: ORG_ID, org_role_id: ROLE_ID },
    });

    await expect(resolveActiveBranding()).resolves.toBeNull();
    expect(mock.from).not.toHaveBeenCalledWith('organizations');
  });

  it('does not paint an org palette when the plan lacks the branding entitlement', async () => {
    cookiesState.values.set(ACTIVE_ORG_COOKIE, ORG_ID);
    signedIn(AccountType.MANAGER);
    stubReads({
      memberships: { [ORG_ID]: { organization_id: ORG_ID, org_role_id: ROLE_ID } },
      org: ORG_ROW,
    });
    vi.spyOn(entitlementResolver, 'resolveEntitlements').mockResolvedValue(
      resolved(['flashcards']),
    );

    await expect(resolveActiveBranding()).resolves.toBeNull();
    expect(mock.from).not.toHaveBeenCalledWith('organizations');
  });

  it('returns null when personal scope is selected without an org cookie', async () => {
    cookiesState.values.set(ACTIVE_SCOPE_COOKIE, PERSONAL_SCOPE);
    signedIn(AccountType.STUDENT);
    stubReads({
      memberships: {},
      fallback: { organization_id: ORG_ID, org_role_id: ROLE_ID },
      org: ORG_ROW,
    });

    await expect(resolveActiveBranding()).resolves.toBeNull();
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('falls back to the earliest membership when no org cookie is set', async () => {
    signedIn(AccountType.STUDENT);
    stubReads({
      memberships: {},
      fallback: { organization_id: ORG_ID, org_role_id: ROLE_ID },
      org: ORG_ROW,
    });

    const snapshot = await resolveActiveBranding();

    expect(snapshot?.orgId).toBe(ORG_ID);
    expect(mock.from).toHaveBeenCalledWith('org_members');
    expect(queryCalls.membershipFilters).toContainEqual(['user_id', USER_ID]);
    expect(queryCalls.membershipOrders).toEqual([
      ['joined_at', { ascending: true, nullsFirst: false }],
      ['organization_id', { ascending: true }],
    ]);
  });

  it('returns null instead of throwing when the membership read fails', async () => {
    cookiesState.values.set(ACTIVE_ORG_COOKIE, ORG_ID);
    signedIn(AccountType.MANAGER);
    stubReads({
      memberships: { [ORG_ID]: { organization_id: ORG_ID, org_role_id: ROLE_ID } },
      membershipError: { code: '42501', message: 'denied' },
      org: ORG_ROW,
    });

    await expect(resolveActiveBranding()).resolves.toBeNull();
  });
});

describe('resolveMemberBranding', () => {
  const member = {
    userId: USER_ID,
    accountType: AccountType.STUDENT,
    orgId: ORG_ID,
    orgRoleId: ROLE_ID,
    byokEnabled: false,
  };

  it('resolves the given organization, whatever the cookie still names', async () => {
    cookiesState.values.set(ACTIVE_ORG_COOKIE, 'previous-org');
    stubReads({ memberships: {}, org: ORG_ROW });
    const resolve = vi
      .spyOn(entitlementResolver, 'resolveEntitlements')
      .mockResolvedValue(resolved(['branding']));

    const snapshot = await resolveMemberBranding(await createClient(), member);

    expect(snapshot?.orgId).toBe(ORG_ID);
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({ activeOrgId: ORG_ID, orgRoleId: ROLE_ID }),
    );
  });

  it('paints nothing for a membership without a role or without the entitlement', async () => {
    stubReads({ memberships: {}, org: ORG_ROW });
    await expect(
      resolveMemberBranding(await createClient(), { ...member, orgRoleId: null }),
    ).resolves.toBeNull();

    vi.spyOn(entitlementResolver, 'resolveEntitlements').mockResolvedValue(resolved([]));
    await expect(resolveMemberBranding(await createClient(), member)).resolves.toBeNull();
    expect(mock.from).not.toHaveBeenCalledWith('organizations');
  });

  it('paints nothing when the organization read reports an error', async () => {
    stubReads({ memberships: {}, org: ORG_ROW, orgError: { code: '42501', message: 'denied' } });

    await expect(resolveMemberBranding(await createClient(), member)).resolves.toBeNull();
  });
});
