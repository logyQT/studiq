import { AccountType, type RequestContext } from '@studiq/authz';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { entitlementResolver } from '@studiq/server/services/entitlement.resolver';
import { OrgService } from '@studiq/server/services/org.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

type ChainMock = ReturnType<typeof vi.fn>;

/** A thenable PostgREST builder stand-in: every chain method returns itself. */
interface QueryBuilder {
  select: ChainMock;
  insert: ChainMock;
  update: ChainMock;
  delete: ChainMock;
  eq: ChainMock;
  in: ChainMock;
  order: ChainMock;
  single: ChainMock;
  maybeSingle: ChainMock;
  then: ChainMock;
  catch: ChainMock;
  finally: ChainMock;
}

const CHAIN_METHODS = ['select', 'insert', 'update', 'delete', 'eq', 'in', 'order'] as const;

function qb(data: unknown, error: unknown = null): QueryBuilder {
  const result = { data: data ?? null, error };
  const promise = Promise.resolve(result);
  const builder: QueryBuilder = {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    single: vi.fn().mockResolvedValue(result),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: vi.fn(promise.then.bind(promise)),
    catch: vi.fn(promise.catch.bind(promise)),
    finally: vi.fn(promise.finally.bind(promise)),
  };
  for (const method of CHAIN_METHODS) {
    builder[method].mockReturnValue(builder);
  }
  return builder;
}

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

describe('OrgService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: OrgService;
  const ctx: RequestContext = {
    userId: 'test-user-id',
    accountType: AccountType.STUDENT,
    traceId: 'test',
    url: '',
    method: 'GET',
    activeOrgId: 'org-1',
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    service = new OrgService(() => Promise.resolve(mock));
  });

  describe('listOrgs', () => {
    it('returns orgs for user', async () => {
      const memberships = [
        {
          organization_id: 'org-1',
          org_role_id: 'r-1',
          org_roles: [{ name: 'admin', display_name: 'Admin' }],
        },
      ];
      const orgs = [{ id: 'org-1', name: 'Test Org' }];
      mock.from.mockReturnValueOnce(qb(memberships));
      mock.from.mockReturnValueOnce(qb(orgs));

      const result = await service.listOrgs(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).orgs).toHaveLength(1);
      expect(expectSuccess(result).orgs[0]?.name).toBe('Test Org');
    });

    it('surfaces org branding fields for the navbar (issue #108)', async () => {
      const memberships = [
        {
          organization_id: 'org-1',
          org_role_id: 'r-1',
          org_roles: [{ name: 'admin', display_name: 'Admin' }],
        },
      ];
      const orgs = [
        {
          id: 'org-1',
          name: 'Branded Org',
          logo_url: 'https://cdn.example.com/logo.png',
          brand_color: '#FF6600',
          brand_background_color: '#FAF5EB',
          brand_accent_color: '#C1EC16',
          brand_scheme: 'dark',
        },
      ];
      mock.from.mockReturnValueOnce(qb(memberships));
      mock.from.mockReturnValueOnce(qb(orgs));

      const result = await service.listOrgs(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).orgs[0]).toMatchObject({
        logo_url: 'https://cdn.example.com/logo.png',
        brand_color: '#FF6600',
        brand_background_color: '#FAF5EB',
        brand_accent_color: '#C1EC16',
        brand_scheme: 'dark',
      });
    });

    it('defaults branding fields to null when the org has none set', async () => {
      const memberships = [
        {
          organization_id: 'org-1',
          org_role_id: 'r-1',
          org_roles: [{ name: 'admin', display_name: 'Admin' }],
        },
      ];
      const orgs = [
        {
          id: 'org-1',
          name: 'Plain Org',
          logo_url: null,
          brand_color: null,
          brand_background_color: null,
          brand_accent_color: null,
          brand_scheme: null,
        },
      ];
      mock.from.mockReturnValueOnce(qb(memberships));
      mock.from.mockReturnValueOnce(qb(orgs));

      const result = await service.listOrgs(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).orgs[0]).toMatchObject({
        logo_url: null,
        brand_color: null,
        brand_background_color: null,
        brand_accent_color: null,
        brand_scheme: 'user',
      });
    });

    it('normalizes blank legacy branding values to defaults', async () => {
      mock.from.mockReturnValueOnce(
        qb([
          {
            organization_id: 'org-1',
            org_role_id: 'r-1',
            org_roles: [{ name: 'admin', display_name: 'Admin' }],
          },
        ]),
      );
      mock.from.mockReturnValueOnce(
        qb([
          {
            id: 'org-1',
            name: 'Blank Branding Org',
            brand_background_color: '',
            brand_accent_color: '',
            brand_scheme: '',
          },
        ]),
      );

      const row = expectSuccess(await service.listOrgs(ctx)).orgs[0];

      expect(row?.brand_background_color).toBeNull();
      expect(row?.brand_accent_color).toBeNull();
      expect(row?.brand_scheme).toBe('user');
    });

    it('orders memberships deterministically for the first-org branding fallback', async () => {
      const membershipQuery = qb([
        {
          organization_id: 'org-1',
          org_role_id: 'r-1',
          org_roles: [{ name: 'admin', display_name: 'Admin' }],
        },
      ]);
      mock.from.mockReturnValueOnce(membershipQuery);
      mock.from.mockReturnValueOnce(qb([{ id: 'org-1', name: 'Branded Org' }]));

      expectSuccess(await service.listOrgs(ctx));

      expect(membershipQuery.order).toHaveBeenNthCalledWith(1, 'joined_at', {
        ascending: true,
        nullsFirst: false,
      });
      expect(membershipQuery.order).toHaveBeenNthCalledWith(2, 'organization_id', {
        ascending: true,
      });
    });

    it('marks a membership billable only when its role carries org.billing.manage', async () => {
      const memberships = [
        {
          organization_id: 'org-1',
          org_role_id: 'r-1',
          org_roles: {
            name: 'custom-billing',
            display_name: 'Billing',
            org_role_permissions: [{ permission_key: 'org.billing.manage' }],
          },
        },
        {
          organization_id: 'org-2',
          org_role_id: 'r-2',
          org_roles: {
            name: 'admin',
            display_name: 'Admin',
            org_role_permissions: [{ permission_key: 'org.member.manage' }],
          },
        },
      ];
      mock.from.mockReturnValueOnce(qb(memberships));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 'org-1', name: 'Billable Org' },
          { id: 'org-2', name: 'Other Org' },
        ]),
      );

      const rows = expectSuccess(await service.listOrgs(ctx)).orgs;

      // The key, not the name: `custom-billing` bills, and a role named `admin`
      // without the row does not.
      expect(rows.map((row) => row.canBill)).toEqual([true, false]);
    });

    it('defaults canBill to false when the role embed carries no permission rows', async () => {
      mock.from.mockReturnValueOnce(
        qb([{ organization_id: 'org-1', org_role_id: 'r-1', org_roles: { name: 'member' } }]),
      );
      mock.from.mockReturnValueOnce(qb([{ id: 'org-1', name: 'Plain Org' }]));

      const rows = expectSuccess(await service.listOrgs(ctx)).orgs;

      expect(rows[0]?.canBill).toBe(false);
    });

    it('reads the billing key from the role embed in the same query', async () => {
      const membershipQuery = qb([
        {
          organization_id: 'org-1',
          org_role_id: 'r-1',
          org_roles: {
            name: 'admin',
            display_name: 'Admin',
            org_role_permissions: [{ permission_key: 'org.billing.manage' }],
          },
        },
      ]);
      mock.from.mockReturnValueOnce(membershipQuery);
      mock.from.mockReturnValueOnce(qb([{ id: 'org-1', name: 'Billable Org' }]));

      expectSuccess(await service.listOrgs(ctx));

      // The client cannot read another organization's map, so the row that names
      // the membership must carry its own answer: dropping the embed leaves
      // `canBill` false for every row, and no assertion above would notice.
      expect(membershipQuery.select).toHaveBeenCalledWith(
        expect.stringContaining('org_role_permissions(permission_key)'),
      );
    });

    it('returns empty when no memberships', async () => {
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.listOrgs(ctx);

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ activeScope: 'org', orgs: [] });
    });

    it('returns error on membership query failure', async () => {
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.listOrgs(ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('reports the personal scope when the personal cookie is set and no org is active', async () => {
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.listOrgs({ ...ctx, activeOrgId: null }, true);

      expect(expectSuccess(result)).toEqual({ activeScope: 'personal', orgs: [] });
    });

    it('reports unset with neither cookie', async () => {
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.listOrgs({ ...ctx, activeOrgId: null }, false);

      expect(expectSuccess(result).activeScope).toBe('unset');
    });

    it('reports org for a verified active org, even with the personal cookie', async () => {
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.listOrgs(ctx, true);

      expect(expectSuccess(result).activeScope).toBe('org');
    });

    it('reports unset for a manager even with the personal cookie', async () => {
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.listOrgs(
        { ...ctx, activeOrgId: null, accountType: AccountType.MANAGER },
        true,
      );

      expect(expectSuccess(result).activeScope).toBe('unset');
    });

    it('returns error on org query failure', async () => {
      const memberships = [
        { organization_id: 'org-1', org_role_id: 'r-1', org_roles: [{ name: 'admin' }] },
      ];
      mock.from.mockReturnValueOnce(qb(memberships));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.listOrgs(ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('verifyMembership', () => {
    it('returns membership when found', async () => {
      mock.from.mockReturnValueOnce(qb({ organization_id: 'org-1', org_role_id: 'role-1' }));

      const result = await service.verifyMembership('user-1', 'org-1');

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ organization_id: 'org-1', org_role_id: 'role-1' });
    });

    it('returns NOT_FOUND when not a member', async () => {
      mock.from.mockReturnValueOnce(qb(null, null));

      const result = await service.verifyMembership('user-1', 'org-1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('returns error on DB failure', async () => {
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.verifyMembership('user-1', 'org-1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('resolveBranding', () => {
    it('answers what the member’s organization paints', async () => {
      vi.spyOn(entitlementResolver, 'resolveEntitlements').mockResolvedValue({
        entitlements: ['branding'],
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
      });
      const orgId = '00000000-0000-4000-8000-000000000001';
      mock.from.mockReturnValueOnce(
        qb({
          logo_url: null,
          brand_color: '#7C3AED',
          brand_background_color: null,
          brand_accent_color: null,
          brand_scheme: 'light',
        }),
      );

      const snapshot = await service.resolveBranding({
        userId: 'user-1',
        accountType: AccountType.STUDENT,
        orgId,
        orgRoleId: 'role-1',
      });

      expect(snapshot).toMatchObject({ orgId, primaryColor: '#7C3AED' });
    });
  });
});
