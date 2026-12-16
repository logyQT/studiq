import {
  ACTIVE_ORG_COOKIE,
  ACTIVE_SCOPE_COOKIE,
  PERSONAL_SCOPE,
} from '@studiq/server/lib/active-org-cookie';
import { notFound } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient, type MockSupabaseClient } from '#test/helpers/supabase-mock';
import { readSpace, requireSharedSpace } from '@/lib/space';

vi.mock('next/navigation', () => ({ notFound: vi.fn() }));

const cookiesState = vi.hoisted(() => ({
  personalWorkspace: false,
  activeOrg: null as string | null,
}));

vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) => {
      if (cookiesState.personalWorkspace && name === ACTIVE_SCOPE_COOKIE) {
        return { name, value: PERSONAL_SCOPE };
      }
      if (cookiesState.activeOrg && name === ACTIVE_ORG_COOKIE) {
        return { name, value: cookiesState.activeOrg };
      }
      return undefined;
    },
  }),
}));

let mock: MockSupabaseClient;

function membershipRead(result: { data: unknown; error: unknown }) {
  const limit = vi.fn().mockResolvedValue(result);
  const select = vi.fn().mockReturnValue({ limit });
  mock.from.mockReturnValue({ select });
  return { select, limit };
}

beforeEach(() => {
  vi.clearAllMocks();
  cookiesState.personalWorkspace = false;
  cookiesState.activeOrg = null;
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

  it('answers personal in the selected personal workspace even when the caller is a member', async () => {
    cookiesState.personalWorkspace = true;
    membershipRead({ data: [{ organization_id: 'org-1' }], error: null });

    await expect(readSpace()).resolves.toBe('personal');
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('answers shared for a member when an organization is active beside the personal cookie', async () => {
    // An active organization wins, because `withAuth` serves the request in it.
    // Five routes outside the scope switch set the org cookie and leave the
    // personal one in place, so this state is reachable without losing a cookie.
    cookiesState.personalWorkspace = true;
    cookiesState.activeOrg = 'org-1';
    membershipRead({ data: [{ organization_id: 'org-1' }], error: null });

    await expect(readSpace()).resolves.toBe('shared');
  });

  it('answers personal for a stale organization cookie beside the personal one', async () => {
    // The organization cookie is only a hint: `withAuth` proves the membership.
    // A removed membership must not hold the shell in an organization space.
    cookiesState.personalWorkspace = true;
    cookiesState.activeOrg = 'org-removed';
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

  it('404s a member who selected the personal workspace', async () => {
    cookiesState.personalWorkspace = true;
    membershipRead({ data: [{ organization_id: 'org-1' }], error: null });
    vi.mocked(notFound).mockImplementation(() => {
      throw new Error('NEXT_NOT_FOUND');
    });

    await expect(requireSharedSpace()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
  });
});
