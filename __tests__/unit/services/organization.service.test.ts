import { AccountType, type RequestContext } from '@studiq/authz';
import { OrganizationService } from '@studiq/server/services/organization.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

function chain(data: unknown, error: { code: string; message: string } | null = null) {
  const resolved = { data, error };
  const terminal = vi.fn().mockResolvedValue(resolved);
  const c: Record<string, unknown> = {};
  c.select = vi.fn(() => c);
  c.eq = vi.fn(() => c);
  c.in = vi.fn(() => c);
  c.or = vi.fn(() => c);
  c.order = vi.fn(() => c);
  c.filter = vi.fn(() => c);
  c.limit = vi.fn(() => c);
  c.single = terminal;
  c.maybeSingle = terminal;
  c.insert = vi.fn(() => c);
  c.update = vi.fn(() => c);
  c.delete = vi.fn(() => c);
  c.upsert = vi.fn(() => c);
  c.then = (onfulfilled: (value: unknown) => unknown) =>
    Promise.resolve(resolved).then(onfulfilled);
  return c;
}

describe('OrganizationService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: OrganizationService;

  const ctx: RequestContext = {
    userId: 'user-1',
    accountType: AccountType.EDUCATOR,
    traceId: 't',
    url: '',
    method: 'POST',
    activeOrgId: null,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    service = new OrganizationService(
      () => Promise.resolve(mock),
      () => mock,
    );
  });

  describe('createAndJoin', () => {
    it('creates org and adds creator as admin member', async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: 'org-1', name: 'Test Org' }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain({ id: 'group-1' }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(
          chain([
            { id: 'role-admin', name: 'admin' },
            { id: 'role-teacher', name: 'teacher' },
            { id: 'role-member', name: 'member' },
          ]),
        )
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain({ id: 'group-1' }));

      const result = await service.createAndJoin(ctx, { name: 'Test Org' });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.id).toBe('org-1');
        expect(result.data.name).toBe('Test Org');
        expect(result.data.adminRoleId).toBe('role-admin');
        expect(result.data.teacherRoleId).toBe('role-teacher');
        expect(result.data.memberRoleId).toBe('role-member');
        expect(result.data.defaultGroupId).toBe('group-1');
      }
    });

    it('returns INTERNAL_SERVER when admin role is missing', async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: 'org-1' }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain({ id: 'group-1' }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain(null));

      const result = await service.createAndJoin(ctx, { name: 'Test Org' });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe('INTERNAL_SERVER');
      }
    });

    it('returns error when org_members insert fails', async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: 'org-1' }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain({ id: 'group-1' }))
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(
          chain([
            { id: 'role-admin', name: 'admin' },
            { id: 'role-teacher', name: 'teacher' },
            { id: 'role-member', name: 'member' },
          ]),
        )
        .mockReturnValueOnce(chain(null, { code: '23505', message: 'duplicate key' }))
        .mockReturnValueOnce(chain(null));

      const result = await service.createAndJoin(ctx, { name: 'Test Org' });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe('CONFLICT');
      }
    });

    it('removes the organization when group creation fails in create()', async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: 'org-1' }))
        .mockReturnValueOnce(chain(null, { code: '23502', message: 'not null violation' }))
        .mockReturnValueOnce(chain(null));

      const result = await service.createAndJoin(ctx, { name: 'Test Org' });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe('BAD_REQUEST');
      }
      expect(mock.from).toHaveBeenNthCalledWith(3, 'organizations');
    });
  });

  describe('delete', () => {
    const orgAdminCtx: RequestContext = {
      ...ctx,
      activeOrgId: 'org-1',
      permissionScopes: { 'org.admin': 'organization' },
    };

    it('returns FORBIDDEN without touching the admin client when the active org differs', async () => {
      const userClient = { rpc: vi.fn(), from: vi.fn() };
      const adminClient = { from: vi.fn() };
      service = new OrganizationService(
        () => Promise.resolve(userClient),
        () => adminClient,
      );

      const result = await service.delete({ ...orgAdminCtx, activeOrgId: 'other-org' }, 'org-1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(userClient.rpc).not.toHaveBeenCalled();
      expect(adminClient.from).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN for a caller holding only org.member.manage, not org.admin', async () => {
      const userClient = { rpc: vi.fn(), from: vi.fn() };
      const adminClient = { from: vi.fn() };
      service = new OrganizationService(
        () => Promise.resolve(userClient),
        () => adminClient,
      );

      const result = await service.delete(
        {
          ...orgAdminCtx,
          permissionScopes: { 'org.member.manage': 'organization' },
        },
        'org-1',
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(userClient.rpc).not.toHaveBeenCalled();
      expect(adminClient.from).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN when org.admin is held below organization scope', async () => {
      const adminClient = { from: vi.fn() };
      service = new OrganizationService(
        () => Promise.resolve({ from: vi.fn() }),
        () => adminClient,
      );

      const result = await service.delete(
        { ...orgAdminCtx, permissionScopes: { 'org.admin': 'group' } },
        'org-1',
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(adminClient.from).not.toHaveBeenCalled();
    });

    it('returns NOT_FOUND for a missing organization, after the authority checks', async () => {
      const adminClient = { from: vi.fn() };
      adminClient.from.mockReturnValueOnce(chain(null, { code: 'PGRST116', message: 'no rows' }));
      service = new OrganizationService(
        () => Promise.resolve({ from: vi.fn() }),
        () => adminClient,
      );

      const result = await service.delete(orgAdminCtx, 'org-1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('deletes the organization for an org.admin holder at organization scope', async () => {
      const userClient = { rpc: vi.fn(), from: vi.fn() };
      const adminClient = { from: vi.fn() };
      adminClient.from.mockReturnValueOnce(chain({ id: 'org-1' })).mockReturnValueOnce(chain(null));
      service = new OrganizationService(
        () => Promise.resolve(userClient),
        () => adminClient,
      );

      const result = await service.delete(orgAdminCtx, 'org-1');

      expect(result.success).toBe(true);
      // No marker RPC is called anymore: the context permission is the whole gate.
      expect(userClient.rpc).not.toHaveBeenCalled();
      expect(adminClient.from).toHaveBeenNthCalledWith(1, 'organizations');
      expect(adminClient.from).toHaveBeenNthCalledWith(2, 'organizations');
    });
  });

  describe('update', () => {
    it('writes logo_url and brand_color when provided', async () => {
      let capturedUpdate: unknown;
      const c = chain({
        id: 'org-1',
        name: 'Org',
        logo_url: 'https://x/logo.png',
        brand_color: '#112233',
      });
      c.update = vi.fn((data: unknown) => {
        capturedUpdate = data;
        return c;
      });
      mock.from.mockReturnValueOnce(c);

      const result = await service.update('org-1', {
        logoUrl: 'https://x/logo.png',
        brandColor: '#112233',
      });

      expect(result.success).toBe(true);
      expect(capturedUpdate).toEqual({
        logo_url: 'https://x/logo.png',
        brand_color: '#112233',
      });
    });

    it('only writes fields that are actually provided', async () => {
      let capturedUpdate: unknown;
      const c = chain({ id: 'org-1', name: 'Renamed' });
      c.update = vi.fn((data: unknown) => {
        capturedUpdate = data;
        return c;
      });
      mock.from.mockReturnValueOnce(c);

      await service.update('org-1', { name: 'Renamed' });

      expect(capturedUpdate).toEqual({ name: 'Renamed' });
    });
  });
});
