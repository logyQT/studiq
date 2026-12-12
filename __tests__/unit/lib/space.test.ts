import { notFound } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient, type MockSupabaseClient } from '#test/helpers/supabase-mock';
import { readSpace, requireSharedSpace } from '@/lib/space';

vi.mock('next/navigation', () => ({ notFound: vi.fn() }));

let mock: MockSupabaseClient;

function membershipRead(result: { data: unknown; error: unknown }) {
  const limit = vi.fn().mockResolvedValue(result);
  const select = vi.fn().mockReturnValue({ limit });
  mock.from.mockReturnValue({ select });
  return { select, limit };
}

beforeEach(() => {
  vi.clearAllMocks();
  mock = mockSupabaseClient();
});

describe('readSpace', () => {
  it('reads the caller memberships once and answers shared for a non-empty row set', async () => {
    const { select, limit } = membershipRead({
      data: [{ organization_id: '00000000-0000-4000-8000-000000000001' }],
      error: null,
    });

    await expect(readSpace()).resolves.toBe('shared');
    expect(mock.from).toHaveBeenCalledWith('org_members');
    expect(select).toHaveBeenCalledWith('organization_id');
    expect(limit).toHaveBeenCalledWith(1);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('answers personal when the caller has no membership row', async () => {
    membershipRead({ data: [], error: null });

    await expect(readSpace()).resolves.toBe('personal');
  });

  it('answers personal when the read returns no payload', async () => {
    membershipRead({ data: null, error: null });

    await expect(readSpace()).resolves.toBe('personal');
  });

  it('answers personal when the read fails', async () => {
    // A non-empty row set proves nothing when the read also reported an error:
    // without the error branch this mock answers `shared`, so the test pins the
    // branch rather than `dbRows(null)`.
    membershipRead({
      data: [{ organization_id: 'org-1' }],
      error: { code: '42501', message: 'permission denied' },
    });

    await expect(readSpace()).resolves.toBe('personal');
  });
});

describe('requireSharedSpace', () => {
  it('does not 404 a member', async () => {
    membershipRead({ data: [{ organization_id: 'org-1' }], error: null });

    await expect(requireSharedSpace()).resolves.toBeUndefined();
    expect(notFound).not.toHaveBeenCalled();
  });

  it('404s a personal caller', async () => {
    membershipRead({ data: [], error: null });
    vi.mocked(notFound).mockImplementation(() => {
      throw new Error('NEXT_NOT_FOUND');
    });

    await expect(requireSharedSpace()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
  });
});
