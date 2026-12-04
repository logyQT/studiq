import { AccountType, type RequestContext } from '@studiq/authz';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getUsageMock = vi.fn<(...args: unknown[]) => unknown>();

vi.mock('@studiq/server/services/limits', () => ({
  AI_TOKENS_LIMIT_KEY: 'max_ai_tokens_per_month',
  limitsResolver: {
    getUsage: (...args: unknown[]) => getUsageMock(...args),
  },
}));

import { AiUsageController } from '@studiq/server/controllers/ai-usage.controller';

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

const usage = {
  plan: 'pro',
  limitKey: 'max_ai_tokens_per_month',
  binding: { scope: 'member', window: 'month' },
  member: {
    session: { kind: 'session', used: 0, limit: 10_000, resetsAt: null },
    week: { kind: 'week', used: 0, limit: 60_000, resetsAt: null },
    month: {
      kind: 'month',
      used: 1200,
      limit: 200000,
      resetsAt: '2026-10-26T00:00:00.000Z',
    },
  },
  pool: null,
};

describe('AiUsageController', () => {
  let controller: AiUsageController;

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new AiUsageController();
    getUsageMock.mockResolvedValue(usage);
  });

  describe('myUsage', () => {
    it('returns the caller usage resolved with the shared limit key', async () => {
      const response = await controller.myUsage(mockCtx);

      expect(getUsageMock).toHaveBeenCalledWith(mockCtx, 'max_ai_tokens_per_month');
      expect(response).toEqual({ success: true, statusCode: 200, data: usage });
    });

    it('propagates a resolver failure (withAuth maps it to a response)', async () => {
      getUsageMock.mockRejectedValueOnce(new Error('db down'));

      await expect(controller.myUsage(mockCtx)).rejects.toThrow('db down');
    });
  });
});
