import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountTypeController } from '@studiq/server/controllers/account-type.controller';
import { AccountTypeService } from '@studiq/server/services/account-type.service';

function controllerWith(stub: {
  setAccountType: ReturnType<typeof vi.fn>;
  refreshSession: ReturnType<typeof vi.fn>;
}) {
  const service = new AccountTypeService();
  service.setAccountType = stub.setAccountType;
  service.refreshSession = stub.refreshSession;
  return new AccountTypeController(service);
}

describe('AccountTypeController.setAccountType', () => {
  let setAccountType: ReturnType<typeof vi.fn>;
  let refreshSession: ReturnType<typeof vi.fn>;
  let controller: AccountTypeController;

  beforeEach(() => {
    setAccountType = vi.fn();
    refreshSession = vi.fn().mockResolvedValue({ success: true, data: null });
    controller = controllerWith({ setAccountType, refreshSession });
  });

  it('rejects a body without a known persona, and writes nothing', async () => {
    const result = await controller.setAccountType({ accountType: 'typo', mode: 'complete' });

    expect(result).toMatchObject({ success: false, statusCode: 422 });
    expect(setAccountType).not.toHaveBeenCalled();
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it('rejects a body without a known mode, and writes nothing', async () => {
    const result = await controller.setAccountType({ accountType: 'student', mode: 'reset' });

    expect(result).toMatchObject({ success: false, statusCode: 422 });
    expect(setAccountType).not.toHaveBeenCalled();
  });

  it('passes only the parsed body — the user comes from the session', async () => {
    setAccountType.mockResolvedValue({ success: true, data: { accountType: 'educator' } });

    await controller.setAccountType({
      accountType: 'educator',
      mode: 'complete',
      userId: 'somebody-else',
    });

    expect(setAccountType).toHaveBeenCalledWith({ accountType: 'educator', mode: 'complete' });
  });

  it('answers the write failure and does not refresh', async () => {
    setAccountType.mockResolvedValue({ success: false, error: 'CONFLICT' });

    const result = await controller.setAccountType({
      accountType: 'student',
      mode: 'complete',
    });

    expect(result).toMatchObject({ success: false, statusCode: 409, error: 'CONFLICT' });
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it('answers 503 and does not report success when the session refresh fails', async () => {
    setAccountType.mockResolvedValue({ success: true, data: { accountType: 'student' } });
    refreshSession.mockResolvedValue({ success: false, error: 'SERVICE_UNAVAILABLE' });

    const result = await controller.setAccountType({
      accountType: 'student',
      mode: 'complete',
    });

    expect(result).toMatchObject({ success: false, statusCode: 503 });
  });

  it('refreshes the session after a successful write and returns the persona', async () => {
    setAccountType.mockResolvedValue({ success: true, data: { accountType: 'manager' } });

    const result = await controller.setAccountType({
      accountType: 'manager',
      mode: 'change',
    });

    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      success: true,
      statusCode: 200,
      data: { accountType: 'manager' },
    });
  });
});
