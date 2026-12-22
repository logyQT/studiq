import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ readVerifiedAuth: vi.fn(), listOrgs: vi.fn() }));

vi.mock('@/lib/auth-server', () => ({ readVerifiedAuth: mocks.readVerifiedAuth }));
vi.mock('@studiq/server/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => Promise.resolve({ get: () => undefined }) }));
vi.mock('@studiq/server/services/org.service', () => ({
  orgService: { listOrgs: mocks.listOrgs },
}));

import { readAppBootstrap } from '@/lib/app-bootstrap';

const USER = { id: 'user-1' };
const SESSION = { access_token: 'token' };
const CLAIMS = { sub: 'user-1', app_metadata: { account_type: 'student' } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listOrgs.mockResolvedValue({
    success: true,
    data: { activeScope: 'org', orgs: [] },
  });
});

describe('readAppBootstrap guards', () => {
  it('returns an empty seed when the verified auth record is incomplete', async () => {
    mocks.readVerifiedAuth.mockResolvedValue({
      user: null,
      session: SESSION,
      claimedAccountType: 'student',
      claims: CLAIMS,
      fullName: null,
    });

    const result = await readAppBootstrap();

    expect(result).toEqual({ auth: null, orgs: null, profile: null });
  });

  it('returns an empty seed when the verified claims carry no usable subject', async () => {
    mocks.readVerifiedAuth.mockResolvedValue({
      user: USER,
      session: SESSION,
      claimedAccountType: 'student',
      claims: { ...CLAIMS, sub: '' },
      fullName: null,
    });

    const result = await readAppBootstrap();

    expect(result).toEqual({ auth: null, orgs: null, profile: null });
  });

  it('returns an empty seed when the verified claims subject is not a string', async () => {
    mocks.readVerifiedAuth.mockResolvedValue({
      user: USER,
      session: SESSION,
      claimedAccountType: 'student',
      claims: { ...CLAIMS, sub: 123 },
      fullName: null,
    });

    const result = await readAppBootstrap();

    expect(result).toEqual({ auth: null, orgs: null, profile: null });
  });
});
