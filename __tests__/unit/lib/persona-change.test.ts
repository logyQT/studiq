import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, apiPost } from '@/lib/api';
import { changePersona } from '@/lib/persona-change';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
});

describe('changePersona', () => {
  it('asks for a change, not a first write', async () => {
    vi.mocked(apiPost).mockResolvedValue({ accountType: 'educator' });

    await expect(changePersona('educator')).resolves.toBe('changed');
    expect(apiPost).toHaveBeenCalledWith('/api/v1/setup/account-type', {
      accountType: 'educator',
      mode: 'change',
    });
  });

  it.each([
    [1999, 'paid_plan'],
    [1, 'paid_plan'],
    [0, 'seat'],
  ])('names the block of a refusal by the plan price %d', async (priceMonthly, reason) => {
    vi.mocked(apiPost).mockRejectedValue(new ApiError('CONFLICT', 409));
    vi.mocked(apiGet).mockResolvedValue({ priceMonthly });

    await expect(changePersona('educator')).resolves.toBe(reason);
  });

  it('stays a refusal when the plan cannot be read', async () => {
    vi.mocked(apiPost).mockRejectedValue(new ApiError('CONFLICT', 409));
    vi.mocked(apiGet).mockRejectedValue(new ApiError('INTERNAL_SERVER', 500));

    await expect(changePersona('educator')).resolves.toBe('refused');
  });

  it.each([
    [new ApiError('SERVICE_UNAVAILABLE', 503), 'retry'],
    [new ApiError('INTERNAL_SERVER', 500), 'failed'],
    [new TypeError('offline'), 'failed'],
    // Only an API answer carries a status worth reading.
    [Object.assign(new TypeError('offline'), { status: 503 }), 'failed'],
  ])('reads %s', async (error, result) => {
    vi.mocked(apiPost).mockRejectedValue(error);

    await expect(changePersona('student')).resolves.toBe(result);
  });
});
