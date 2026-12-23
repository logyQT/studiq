import type { Session } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient, type MockSupabaseClient } from '#test/helpers/supabase-mock';
import { readVerifiedAuth } from '@/lib/auth-server';

const USER_ID = 'user-1';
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
  phone: '',
  app_metadata: { account_type: 'educator' },
  user_metadata: { name: 'Teacher' },
  is_anonymous: false,
};

let mock: MockSupabaseClient;
const eqCalls: Array<[string, unknown]> = [];

function query(result: { data: unknown; error?: unknown }) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn((column: string, value: unknown) => {
      eqCalls.push([column, value]);
      return builder;
    }),
    maybeSingle: vi.fn(() => Promise.resolve({ data: result.data, error: result.error ?? null })),
  };
  return builder;
}

function setUp(
  options: {
    session?: Session | null;
    user?: unknown;
    claims?: Record<string, unknown> | null;
    profile?: { data: unknown; error?: unknown };
  } = {},
) {
  mock = mockSupabaseClient();
  const baseSession = options.session === undefined ? SESSION : options.session;
  const session = baseSession
    ? { ...baseSession, user: options.user === undefined ? baseSession.user : options.user }
    : null;
  mock.auth.getSession.mockResolvedValue({ data: { session }, error: null });
  mock.auth.getClaims.mockResolvedValue(
    options.claims === null
      ? { data: null, error: { message: 'invalid JWT' } }
      : { data: { claims: options.claims ?? CLAIMS }, error: null },
  );
  mock.from.mockReturnValue(
    query(options.profile ?? { data: { account_type: 'educator', full_name: 'Anne Teacher' } }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  eqCalls.length = 0;
});

describe('readVerifiedAuth', () => {
  it('builds the verified user from token claims and reads its own profile row', async () => {
    setUp({ claims: { ...CLAIMS, is_anonymous: true } });

    const result = await readVerifiedAuth(mock);

    expect(result.user?.id).toBe(USER_ID);
    expect(result.user?.is_anonymous).toBe(true);
    expect(result.user?.app_metadata).toMatchObject({ account_type: 'educator' });
    expect(result.claimedAccountType).toBe('educator');
    expect(result.fullName).toBe('Anne Teacher');
    expect(eqCalls).toContainEqual(['id', USER_ID]);
  });

  it('accepts a session whose stored user is not an object', async () => {
    setUp({ user: null });

    const result = await readVerifiedAuth(mock);

    expect(result.user?.id).toBe(USER_ID);
    expect(result.user?.created_at).toBe('');
  });

  it('ignores a stored user that names another subject', async () => {
    setUp({ user: { ...USER, id: 'someone-else', created_at: '2020-01-01T00:00:00.000Z' } });

    const result = await readVerifiedAuth(mock);

    expect(result.user?.id).toBe(USER_ID);
    expect(result.user?.created_at).toBe('');
  });

  it('falls back to the stored user with no claims when the subject is absent', async () => {
    const { sub: _sub, ...claimWithoutSubject } = CLAIMS;
    setUp({ claims: claimWithoutSubject });

    const result = await readVerifiedAuth(mock);

    expect(result).toEqual({
      user: USER,
      session: SESSION,
      claimedAccountType: null,
      claims: null,
      fullName: null,
    });
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('answers the anonymous envelope when there is no session', async () => {
    setUp({ session: null });

    const result = await readVerifiedAuth(mock);

    expect(result).toEqual({
      user: null,
      session: null,
      claimedAccountType: null,
      claims: null,
      fullName: null,
    });
    expect(mock.auth.getClaims).not.toHaveBeenCalled();
  });

  it('keeps the stored session with a null claim when token verification fails', async () => {
    setUp({ claims: null });

    const result = await readVerifiedAuth(mock);

    expect(result).toEqual({
      user: USER,
      session: SESSION,
      claimedAccountType: null,
      claims: null,
      fullName: null,
    });
  });
});
