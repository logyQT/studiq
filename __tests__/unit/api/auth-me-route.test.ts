import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createServerClient } = vi.hoisted(() => ({ createServerClient: vi.fn() }));

vi.mock('@supabase/ssr', () => ({ createServerClient }));

import { GET } from '@/app/(backend)/api/v1/auth/me/route';

const USER = { id: 'user-1', app_metadata: { account_type: 'educator' } };
const SESSION = { access_token: 'token', user: USER };

function clientWith(getClaims: () => Promise<unknown>) {
  return {
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: USER } }),
      getClaims,
      getSession: vi.fn().mockResolvedValue({ data: { session: SESSION } }),
    },
  };
}

describe('GET /api/v1/auth/me', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ADR-0016 §4.3: a failed token read is a null claim the shell can repair,
  // never a 500 on an authenticated page load.
  it('answers a null claim and the user row when the token read rejects', async () => {
    createServerClient.mockReturnValue(
      clientWith(() => Promise.reject(new Error('token read failed'))),
    );

    const response = await GET(new NextRequest('http://localhost/api/v1/auth/me'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { user: USER, session: SESSION, claimedAccountType: null },
    });
  });
});
