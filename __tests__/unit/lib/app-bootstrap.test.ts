import { AccountType, type RequestContext } from '@studiq/authz';
import {
  ACTIVE_ORG_COOKIE,
  ACTIVE_SCOPE_COOKIE,
  PERSONAL_SCOPE,
} from '@studiq/server/lib/active-org-cookie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient, type MockSupabaseClient } from '#test/helpers/supabase-mock';

const cookiesState = vi.hoisted(() => ({
  values: new Map<string, string>(),
}));

vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) => {
      const value = cookiesState.values.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));

const listOrgs = vi.fn<(ctx: RequestContext, personalRequested?: boolean) => Promise<unknown>>();
vi.mock('@studiq/server/services/org.service', () => ({
  orgService: { listOrgs: (...args: [RequestContext, boolean?]) => listOrgs(...args) },
}));

import { readAppBootstrap } from '@/lib/app-bootstrap';

const USER_ID = 'user-1';
const ORG_ID = '00000000-0000-4000-8000-000000000001';
const FORGED_ORG_ID = '00000000-0000-4000-8000-000000000002';

const USER = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: 'teacher@example.com',
  phone: '',
  app_metadata: { account_type: 'educator' },
  user_metadata: { name: 'Teacher' },
  created_at: '2026-01-01T00:00:00.000Z',
  is_anonymous: false,
};
const SESSION = {
  access_token: 'access-token',
  refresh_token: 'refresh-token',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: 1_800_000_000,
  user: USER,
};
const CLAIMS = {
  sub: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: USER.email,
  app_metadata: { account_type: 'educator', ai_byok: true },
  user_metadata: { name: 'Teacher' },
  is_anonymous: false,
};
const ORGS = {
  activeScope: 'org' as const,
  orgs: [
    {
      id: ORG_ID,
      name: 'Classroom',
      orgRoleName: 'teacher',
      orgRoleDisplayName: 'Teacher',
      orgRoleId: 'role-1',
      isActive: true,
      logo_url: null,
      brand_color: null,
      brand_background_color: null,
      brand_accent_color: null,
      brand_scheme: 'user',
      canBill: false,
    },
  ],
};

interface QueryOptions {
  profile?: { data: unknown; error?: unknown };
  membership?: { data: unknown; error?: unknown };
}

let mock: MockSupabaseClient;

function query(result: { data: unknown; error?: unknown }) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    maybeSingle: vi.fn(() => Promise.resolve({ data: result.data, error: result.error ?? null })),
  };
  return builder;
}

function setUp(options: QueryOptions = {}) {
  mock = mockSupabaseClient();
  const profileResult = options.profile ?? {
    data: { account_type: 'educator', full_name: 'Anne Teacher' },
  };
  const membershipResult = options.membership ?? { data: { org_role_id: 'role-1' } };
  mock.from.mockImplementation((table: string) =>
    table === 'profiles' ? query(profileResult) : query(membershipResult),
  );
  mock.auth.getClaims.mockResolvedValue({ data: { claims: CLAIMS }, error: null });
  mock.auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null });
  listOrgs.mockResolvedValue({ success: true, data: ORGS });
}

beforeEach(() => {
  vi.clearAllMocks();
  cookiesState.values = new Map([[ACTIVE_ORG_COOKIE, ORG_ID]]);
  setUp();
});

describe('readAppBootstrap', () => {
  it('reads the verified session and memberships without getUser or the service-role client', async () => {
    const result = await readAppBootstrap();

    expect(result).toEqual({
      auth: {
        user: {
          ...USER,
          phone: undefined,
          app_metadata: { account_type: 'educator', ai_byok: true },
        },
        session: SESSION,
        claimedAccountType: 'educator',
      },
      orgs: ORGS,
      profile: { fullName: 'Anne Teacher' },
    });
    expect(mock.auth.getClaims).toHaveBeenCalledWith(SESSION.access_token);
    expect(mock.auth.getUser).not.toHaveBeenCalled();
    expect(mock.from).toHaveBeenCalledWith('profiles');
    expect(mock.from).toHaveBeenCalledWith('org_members');

    const [ctx, personalRequested] = listOrgs.mock.calls[0] ?? [];
    expect(personalRequested).toBe(false);
    expect(ctx).toMatchObject({
      userId: USER_ID,
      accountType: AccountType.EDUCATOR,
      activeOrgId: ORG_ID,
      orgRoleId: 'role-1',
      byokEnabled: true,
    });
  });

  it('does not trust an active-org cookie without a membership row', async () => {
    cookiesState.values = new Map([[ACTIVE_ORG_COOKIE, FORGED_ORG_ID]]);
    setUp({ membership: { data: null } });
    listOrgs.mockResolvedValue({
      success: true,
      data: { activeScope: 'unset', orgs: [{ ...ORGS.orgs[0], isActive: false }] },
    });

    await readAppBootstrap();

    const [ctx] = listOrgs.mock.calls[0] ?? [];
    expect(ctx?.activeOrgId).toBeNull();
    expect(ctx?.orgRoleId).toBeNull();
  });

  it('keeps the client flow when the token cannot be verified', async () => {
    mock.auth.getClaims.mockRejectedValue(new Error('token read failed'));

    const result = await readAppBootstrap();

    expect(result).toEqual({ auth: null, orgs: null, profile: null });
    expect(listOrgs).not.toHaveBeenCalled();
  });

  it('keeps the client flow when claims verification returns an error', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: CLAIMS },
      error: { message: 'invalid JWT' },
    });

    const result = await readAppBootstrap();

    expect(result).toEqual({ auth: null, orgs: null, profile: null });
    expect(listOrgs).not.toHaveBeenCalled();
  });

  it('keeps the client flow for an anonymous caller', async () => {
    mock.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

    const result = await readAppBootstrap();

    expect(result).toEqual({ auth: null, orgs: null, profile: null });
    expect(mock.auth.getClaims).not.toHaveBeenCalled();
    expect(listOrgs).not.toHaveBeenCalled();
  });

  it('seeds the verified auth state but no org list for an untyped claim', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { ...CLAIMS, app_metadata: { provider: 'email' } } },
      error: null,
    });
    setUp({ profile: { data: { account_type: null } } });
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { ...CLAIMS, app_metadata: { provider: 'email' } } },
      error: null,
    });

    const result = await readAppBootstrap();

    expect(result.auth?.user.id).toBe(USER_ID);
    expect(result.auth?.claimedAccountType).toBeNull();
    expect(result.orgs).toBeNull();
    expect(result.profile).toBeNull();
    expect(listOrgs).not.toHaveBeenCalled();
  });

  it('passes the selected personal workspace to listOrgs', async () => {
    cookiesState.values = new Map([[ACTIVE_SCOPE_COOKIE, PERSONAL_SCOPE]]);
    setUp({ membership: { data: null } });
    listOrgs.mockResolvedValue({ success: true, data: { activeScope: 'personal', orgs: [] } });

    const result = await readAppBootstrap();

    expect(listOrgs).toHaveBeenCalledWith(expect.anything(), true);
    expect(result.orgs?.activeScope).toBe('personal');
  });

  it('falls back to the client read when listOrgs fails', async () => {
    listOrgs.mockResolvedValue({ success: false, error: 'INTERNAL_SERVER' });

    const result = await readAppBootstrap();

    expect(result.auth?.user.id).toBe(USER_ID);
    expect(result.orgs).toBeNull();
    expect(result.profile).toEqual({ fullName: 'Anne Teacher' });
  });
});
