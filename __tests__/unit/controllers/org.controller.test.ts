import { AccountType, type RequestContext } from '@studiq/authz';
import { OrgController } from '@studiq/server/controllers/org.controller';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import type { OrgService } from '@studiq/server/services/org.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asService } from '#test/helpers/service-double';

function createMockService() {
  return { listOrgs: vi.fn(), verifyMembership: vi.fn(), resolveBranding: vi.fn() };
}

let mockService: ReturnType<typeof createMockService>;
let controller: OrgController;
const mockCtx: RequestContext = {
  traceId: 'test',
  userId: 'u-1',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '',
  method: 'GET',
  groupIds: [],
  permissionScopes: {},
};

function dataOf<T>(response: ControllerResponse<T>): T | undefined {
  return response.success ? response.data : undefined;
}

describe('OrgController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockService = createMockService();
    controller = new OrgController(asService<OrgService>(mockService));
  });

  describe('listOrgs', () => {
    it('returns orgs', async () => {
      mockService.listOrgs.mockResolvedValueOnce({ success: true, data: [] });
      const response = await controller.listOrgs(mockCtx);
      expect(response.success).toBe(true);
    });
    it('returns error on failure', async () => {
      mockService.listOrgs.mockResolvedValueOnce({ success: false, error: 'INTERNAL_SERVER' });
      const response = await controller.listOrgs(mockCtx);
      expect(response.success).toBe(false);
    });
  });

  describe('switchOrg', () => {
    it('answers the membership row’s canonical id, not the posted spelling', async () => {
      mockService.verifyMembership.mockResolvedValueOnce({
        success: true,
        data: { organization_id: '550e8400-e29b-41d4-a716-446655440000', org_role_id: 'role-1' },
      });
      mockService.resolveBranding.mockResolvedValueOnce({ orgId: 'branded' });
      const response = await controller.switchOrg(mockCtx, {
        orgId: '550E8400-E29B-41D4-A716-446655440000',
      });
      expect(response.success).toBe(true);
      expect(dataOf(response)).toEqual({
        scope: 'org',
        orgId: '550e8400-e29b-41d4-a716-446655440000',
        branding: { orgId: 'branded' },
      });
      expect(mockService.resolveBranding).toHaveBeenCalledWith({
        userId: 'u-1',
        accountType: AccountType.STUDENT,
        orgId: '550e8400-e29b-41d4-a716-446655440000',
        orgRoleId: 'role-1',
        byokEnabled: undefined,
      });
    });
    it('accepts a personal scope body and answers scope personal with a null orgId', async () => {
      const response = await controller.switchOrg(mockCtx, { scope: 'personal' });

      expect(response.success).toBe(true);
      expect(dataOf(response)).toEqual({ scope: 'personal', orgId: null, branding: null });
      expect(mockService.verifyMembership).not.toHaveBeenCalled();
    });
    it('refuses a personal switch for a manager', async () => {
      const response = await controller.switchOrg(
        { ...mockCtx, accountType: AccountType.MANAGER },
        { scope: 'personal' },
      );

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(403);
      expect(mockService.verifyMembership).not.toHaveBeenCalled();
    });
    it('returns 422 on invalid body', async () => {
      const response = await controller.switchOrg(mockCtx, { orgId: 'not-a-uuid' });
      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
    });
    it('returns error when not a member', async () => {
      mockService.verifyMembership.mockResolvedValueOnce({ success: false, error: 'NOT_FOUND' });
      const response = await controller.switchOrg(mockCtx, {
        orgId: '550e8400-e29b-41d4-a716-446655440000',
      });
      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(404);
    });
  });
});
