import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';

const { createServerClient } = vi.hoisted(() => ({ createServerClient: vi.fn() }));

vi.mock('@supabase/ssr', () => ({ createServerClient }));

import { GET } from '@/app/(backend)/api/v1/auth/me/route';

const USER = {
  id: 'user-1',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'teacher@example.com',
  phone: '',
  app_metadata: { account_type: 'educator', provider: 'email' },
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
  sub: USER.id,
  aud: 'authenticated',
  role: 'authenticated',
  email: USER.email,
  phone: '',
  app_metadata: { account_type: 'educator', provider: 'email' },
  user_metadata: { name: 'Teacher' },
  is_anonymous: false,
};

interface MeBody {
  success: boolean;
  data: {
    user: {
      id?: string;
      created_at?: string;
      app_metadata: Record<string, unknown>;
    } | null;
    session: unknown;
    claimedAccountType: unknown;
  };
}

interface ClientOptions {
  session?: unknown;
  getClaims?: () => Promise<unknown>;
  getUser?: () => Promise<unknown>;
  profile?: unknown;
}

function clientWith({
  session = SESSION,
  getClaims = vi.fn(() => Promise.resolve({ data: { claims: CLAIMS }, error: null })),
  getUser = vi.fn(() => Promise.resolve({ data: { user: USER }, error: null })),
  profile = { account_type: 'educator' },
}: ClientOptions = {}) {
  const profileQuery = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(() => Promise.resolve({ data: profile, error: null })),
  };
  profileQuery.select.mockReturnValue(profileQuery);
  profileQuery.eq.mockReturnValue(profileQuery);
  return {
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session }, error: null })),
      getClaims,
      getUser,
    },
    from: vi.fn(() => profileQuery),
  };
}

describe('GET /api/v1/auth/me', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('answers the user, session and verified persona without calling getUser', async () => {
    const client = clientWith();
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { user: USER, session: SESSION, claimedAccountType: 'educator' },
    });
    expect(client.auth.getClaims).toHaveBeenCalledWith(SESSION.access_token);
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });

  it('overlays the fresh row persona while the verified claim has none', async () => {
    const client = clientWith({
      getClaims: vi.fn(() =>
        Promise.resolve({
          data: { claims: { ...CLAIMS, app_metadata: { provider: 'email' } } },
          error: null,
        }),
      ),
    });
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));
    const body = await json<MeBody>(response);

    expect(response.status).toBe(200);
    expect(body.data.user?.app_metadata.account_type).toBe('educator');
    expect(body.data.claimedAccountType).toBeNull();
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });

  it('answers the anonymous envelope without a session', async () => {
    const client = clientWith({ session: null });
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { user: null, session: null, claimedAccountType: null },
    });
    expect(client.auth.getClaims).not.toHaveBeenCalled();
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });

  // ADR-0016 §4.3: a failed token read is a null claim the shell can repair,
  // never a 500 on an authenticated page load.
  it('answers a null claim and the user row when the token read rejects', async () => {
    const client = clientWith({
      getClaims: vi.fn(() => Promise.reject(new Error('token read failed'))),
    });
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { user: USER, session: SESSION, claimedAccountType: null },
    });
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });

  it('answers a null claim and the user row when claims verification returns an error', async () => {
    const client = clientWith({
      getClaims: vi.fn(() =>
        Promise.resolve({ data: { claims: CLAIMS }, error: { message: 'invalid JWT' } }),
      ),
    });
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { user: USER, session: SESSION, claimedAccountType: null },
    });
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });

  it('answers a null claim and the user row when the verified claims carry no subject', async () => {
    const client = clientWith({
      getClaims: vi.fn(() =>
        Promise.resolve({ data: { claims: { email: USER.email } }, error: null }),
      ),
    });
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { user: USER, session: SESSION, claimedAccountType: null },
    });
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });

  it('uses the verified subject when the stored session names another user', async () => {
    const client = clientWith({
      getClaims: vi.fn(() =>
        Promise.resolve({
          data: { claims: { ...CLAIMS, sub: 'someone-else', email: 'other@example.com' } },
          error: null,
        }),
      ),
    });
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));
    const body = await json<MeBody>(response);

    expect(response.status).toBe(200);
    expect(body.data.user?.id).toBe('someone-else');
    expect(body.data.user?.created_at).toBe('');
    expect(body.data.claimedAccountType).toBe('educator');
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });
});
