import { SetupController } from '@studiq/server/controllers/setup.controller';
import type { SessionContext } from '@studiq/authz';
import { beforeEach, describe, expect, it, vi } from 'vitest';

function createMockService() {
  return {
    finalize: vi.fn(),
    getState: vi.fn(),
    recordEvent: vi.fn().mockResolvedValue(undefined),
    refreshSession: vi.fn().mockResolvedValue({ success: true, data: null }),
  };
}

let service: ReturnType<typeof createMockService>;
let controller: SetupController;

const ctx: SessionContext = {
  traceId: 'trace',
  userId: 'user-1',
  url: 'http://localhost/api/v1/setup/finalize',
  method: 'POST',
};

beforeEach(() => {
  vi.clearAllMocks();
  service = createMockService();
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a partial service test double
  controller = new SetupController(service as never);
});

describe('SetupController.finalize', () => {
  it('rejects a create action with no name before calling the service', async () => {
    const response = await controller.finalize(ctx, {
      accountType: 'educator',
      action: 'create',
      idempotencyKey: 'key-12345678',
    });

    expect(response).toMatchObject({ success: false, statusCode: 422 });
    expect(service.finalize).not.toHaveBeenCalled();
  });

  it('returns the destination after the session refresh', async () => {
    service.finalize.mockResolvedValue({
      success: true,
      data: { destination: '/edu', organizationId: 'org-1' },
    });

    const response = await controller.finalize(ctx, {
      accountType: 'educator',
      action: 'create',
      create: { name: 'Matematyka' },
      idempotencyKey: 'key-12345678',
    });

    expect(response).toMatchObject({
      success: true,
      data: { destination: '/edu', organizationId: 'org-1' },
    });
    expect(service.refreshSession).toHaveBeenCalledTimes(1);
  });

  it('answers 503 when the refresh fails after the writes', async () => {
    service.finalize.mockResolvedValue({
      success: true,
      data: { destination: '/app', organizationId: null },
    });
    service.refreshSession.mockResolvedValue({ success: false, error: 'SERVICE_UNAVAILABLE' });

    const response = await controller.finalize(ctx, {
      accountType: 'student',
      action: 'skip',
      idempotencyKey: 'key-12345678',
    });

    expect(response).toMatchObject({ success: false, statusCode: 503 });
  });

  it('does not refresh when the packet failed', async () => {
    service.finalize.mockResolvedValue({ success: false, error: 'GONE' });

    const response = await controller.finalize(ctx, {
      accountType: 'student',
      action: 'join',
      join: { token: 'abc' },
      idempotencyKey: 'key-12345678',
    });

    expect(response).toMatchObject({ success: false, statusCode: 410 });
    expect(service.refreshSession).not.toHaveBeenCalled();
  });
});

describe('SetupController.recordEvent', () => {
  it('answers 422 for an unknown event', async () => {
    const response = await controller.recordEvent(ctx, { event: 'setup.unknown' });

    expect(response).toMatchObject({ success: false, statusCode: 422 });
    expect(service.recordEvent).not.toHaveBeenCalled();
  });

  it('drops a token smuggled beside a known event', async () => {
    const response = await controller.recordEvent(ctx, {
      event: 'setup.join_failed',
      reason: 'invalid-code',
      token: 'secret-token',
    });

    expect(response.success).toBe(true);
    expect(service.recordEvent).toHaveBeenCalledWith('user-1', {
      event: 'setup.join_failed',
      reason: 'invalid-code',
    });
    expect(JSON.stringify(service.recordEvent.mock.calls)).not.toContain('secret-token');
  });

  it('answers 422 for an unknown reason label', async () => {
    const response = await controller.recordEvent(ctx, {
      event: 'setup.join_failed',
      reason: 'free text',
    });

    expect(response).toMatchObject({ success: false, statusCode: 422 });
  });
});

describe('SetupController.refreshSession', () => {
  it('refreshes the session once and answers success', async () => {
    const response = await controller.refreshSession();

    expect(response).toEqual({ success: true, statusCode: 200, data: null });
    expect(service.refreshSession).toHaveBeenCalledTimes(1);
  });

  it('answers 503 instead of success when the refresh fails', async () => {
    service.refreshSession.mockResolvedValue({ success: false, error: 'SERVICE_UNAVAILABLE' });

    const response = await controller.refreshSession();

    expect(response).toMatchObject({ success: false, statusCode: 503 });
  });
});
