import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isFailure } from '@studiq/server/lib/service-result';
import { AccountTypeService } from '@studiq/server/services/account-type.service';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

describe('AccountTypeService.setAccountType', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: AccountTypeService;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    service = new AccountTypeService();
  });

  it.each(['applied', 'unchanged'])('answers success for the status %s', async (status) => {
    mock.rpc.mockResolvedValue({ data: status, error: null });

    const result = await service.setAccountType({ accountType: 'student', mode: 'complete' });

    expect(isFailure(result)).toBe(false);
    if (isFailure(result)) throw new Error('expected success');
    expect(result.data).toEqual({ accountType: 'student' });
  });

  it('calls the self wrapper with the type and the mode, and never a user id', async () => {
    mock.rpc.mockResolvedValue({ data: 'applied', error: null });

    await service.setAccountType({ accountType: 'educator', mode: 'change' });

    expect(mock.rpc).toHaveBeenCalledWith('set_account_type_self', {
      p_type: 'educator',
      p_mode: 'change',
    });
  });

  it('answers CONFLICT when another tab already typed the account differently', async () => {
    mock.rpc.mockResolvedValue({ data: 'conflict', error: null });

    const result = await service.setAccountType({ accountType: 'educator', mode: 'complete' });

    expect(isFailure(result) && result.error).toBe('CONFLICT');
  });

  it('answers CONFLICT when the change is refused on a paid plan or a seat', async () => {
    mock.rpc.mockResolvedValue({ data: 'refused', error: null });

    const result = await service.setAccountType({ accountType: 'manager', mode: 'change' });

    expect(isFailure(result) && result.error).toBe('CONFLICT');
  });

  it('answers NOT_FOUND when the profile row is missing', async () => {
    mock.rpc.mockResolvedValue({ data: 'missing', error: null });

    const result = await service.setAccountType({ accountType: 'student', mode: 'complete' });

    expect(isFailure(result) && result.error).toBe('NOT_FOUND');
  });

  it('does not read an unknown or empty status as a write', async () => {
    mock.rpc.mockResolvedValue({ data: null, error: null });

    const result = await service.setAccountType({ accountType: 'student', mode: 'complete' });

    expect(isFailure(result) && result.error).toBe('CONFLICT');
  });

  it('maps a database error instead of answering success', async () => {
    mock.rpc.mockResolvedValue({ data: null, error: { code: '22023', message: 'invalid' } });

    const result = await service.setAccountType({ accountType: 'student', mode: 'complete' });

    expect(isFailure(result) && result.error).toBe('BAD_REQUEST');
  });
});

describe('AccountTypeService.refreshSession', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: AccountTypeService;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    service = new AccountTypeService();
  });

  it('answers SERVICE_UNAVAILABLE when the refresh fails', async () => {
    mock.auth.refreshSession.mockResolvedValue({ data: { session: null }, error: { name: 'x' } });

    const result = await service.refreshSession();

    expect(isFailure(result) && result.error).toBe('SERVICE_UNAVAILABLE');
  });

  it('answers success when the refresh mints a session', async () => {
    mock.auth.refreshSession.mockResolvedValue({ data: { session: {} }, error: null });

    const result = await service.refreshSession();

    expect(isFailure(result)).toBe(false);
  });
});
