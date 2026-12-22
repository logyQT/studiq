import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

interface ClientOptions {
  session?: unknown;
  getClaims?: () => Promise<unknown>;
  getUser?: () => Promise<unknown>;
}

function clientWith({
  session = SESSION,
  getClaims = vi.fn(() => Promise.resolve({ data: { claims: CLAIMS }, error: null })),
  getUser = vi.fn(() => Promise.resolve({ data: { user: USER }, error: null })),
}: ClientOptions = {}) {
  return {
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session }, error: null })),
      getClaims,
      getUser,
    },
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

  // ADR-0016 §4.3: a failed token read is no answer, never a 500.
  it('answers anonymous when the token read rejects', async () => {
    const client = clientWith({
      getClaims: vi.fn(() => Promise.reject(new Error('token read failed'))),
    });
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { user: null, session: null, claimedAccountType: null },
    });
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });

  it('answers anonymous when claims verification returns an error', async () => {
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
      data: { user: null, session: null, claimedAccountType: null },
    });
    expect(client.auth.getUser).not.toHaveBeenCalled();
  });

  it('answers anonymous when the verified subject disagrees with the stored session user', async () => {
    const client = clientWith({
      getClaims: vi.fn(() =>
        Promise.resolve({ data: { claims: { ...CLAIMS, sub: 'someone-else' } }, error: null }),
      ),
    });
    createServerClient.mockReturnValue(client);

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { user: null, session: null, claimedAccountType: null },
    });
  });

  it('answers anonymous when the verified claims carry no subject', async () => {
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
      data: { user: null, session: null, claimedAccountType: null },
    });
  });
});
