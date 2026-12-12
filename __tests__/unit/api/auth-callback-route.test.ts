import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock('@studiq/server/lib/log', () => ({
  log: vi.fn(),
  warn,
  error: vi.fn(),
}));

const { claimInvitation } = vi.hoisted(() => ({ claimInvitation: vi.fn() }));

vi.mock('@studiq/server/services/auth.service', () => ({
  authService: { claimInvitation },
}));

import { GET } from '@/app/(backend)/api/v1/auth/callback/route';

function callback(query: string) {
  return new NextRequest(`http://localhost/api/v1/auth/callback${query}`);
}

type CallbackClient = ReturnType<typeof mockSupabaseClient>;

/** An activation that claims an invitation and therefore types the account. */
function claimActivation(mock: CallbackClient) {
  claimInvitation.mockResolvedValue({ orgId: 'org-1' });
  mock.auth.verifyOtp.mockResolvedValue({
    data: {
      user: { id: 'u1', user_metadata: { invite_token: 'tok' } },
      session: null,
    },
    error: null,
  });
  mock.auth.refreshSession.mockResolvedValue({
    data: { session: null },
    error: null,
  });
}

// #301: /auth/callback reports failures as a 3xx redirect, so the shared
// 4xx/5xx logger never fires. Failures are logged explicitly (code/status only,
// never the token) and every response carries a trace id.
describe('GET /api/v1/auth/callback (#301)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
  });

  it('logs a failed verification without leaking the token and still redirects', async () => {
    mock.auth.verifyOtp.mockResolvedValue({
      data: { user: null },
      error: { code: 'otp_expired', status: 403 },
    });

    const res = await GET(callback('?token_hash=SUPERSECRET&type=signup'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost/login?error=ERROR_INTERNAL_SERVER');
    expect(res.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);
    expect(warn).toHaveBeenCalledWith(
      'Auth callback verification failed',
      expect.objectContaining({
        'error.code': 'otp_expired',
        'error.status': 403,
      }),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SUPERSECRET');
  });

  it('logs when neither token_hash nor code is present', async () => {
    const res = await GET(callback(''));

    expect(res.status).toBe(307);
    expect(res.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);
    expect(warn).toHaveBeenCalledWith('Auth callback called without token_hash or code');
    expect(mock.auth.verifyOtp).not.toHaveBeenCalled();
  });

  it('keeps the activation redirect and does not warn on success', async () => {
    claimInvitation.mockResolvedValue(null);
    mock.auth.verifyOtp.mockResolvedValue({
      data: { user: { id: 'u1', user_metadata: {} }, session: null },
      error: null,
    });

    const res = await GET(callback('?token_hash=fake&type=signup&next=/app'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost/app');
    expect(res.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    // The intent decides the landing of an activation (#1192).
    ['signup', 'start-quiz', '/app/study/quiz'],
    // A value that is not in the allowlist, and another link type, keep `next`.
    ['signup', 'https://evil.example', '/login'],
    ['recovery', 'start-quiz', '/login'],
  ])('lands a %s link with the intent %s on %s', async (type, intent, path) => {
    claimInvitation.mockResolvedValue(null);
    mock.auth.verifyOtp.mockResolvedValue({
      data: {
        user: { id: 'u1', user_metadata: { signup_intent: intent } },
        session: null,
      },
      error: null,
    });

    const res = await GET(callback(`?token_hash=fake&type=${type}&next=/login`));

    expect(res.headers.get('location')).toBe(`http://localhost${path}`);
  });

  describe('session refresh after activation typed the account (#1877)', () => {
    it('refreshes the session so the redirect carries the new claim', async () => {
      claimActivation(mock);

      const res = await GET(callback('?token_hash=fake&type=signup&next=/login'));

      expect(mock.auth.refreshSession).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('http://localhost/login');
      expect(res.headers.get('set-cookie')).toContain('active_org_id=org-1');
      expect(warn).not.toHaveBeenCalled();
    });

    // A plain registration claims nothing, so it keeps the untyped token the
    // proxy sends to /setup; refreshing there would mint a token for nothing.
    it('does not refresh a session that claimed no invitation', async () => {
      claimInvitation.mockResolvedValue(null);
      mock.auth.verifyOtp.mockResolvedValue({
        data: { user: { id: 'u1', user_metadata: {} }, session: null },
        error: null,
      });

      await GET(callback('?token_hash=fake&type=signup&next=/setup'));

      expect(mock.auth.refreshSession).not.toHaveBeenCalled();
    });

    // Best-effort: the row is typed and the invitation consumed, so a failed
    // refresh must not turn activation into a failure or lose the membership.
    it('still redirects to the claimed organization when the refresh fails', async () => {
      claimActivation(mock);
      mock.auth.refreshSession.mockResolvedValue({
        data: { session: null },
        error: { code: 'refresh_token_not_found', status: 400 },
      });

      const res = await GET(callback('?token_hash=fake&type=signup&next=/login'));

      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('http://localhost/login');
      expect(res.headers.get('set-cookie')).toContain('active_org_id=org-1');
      expect(warn).toHaveBeenCalledWith(
        'Auth callback session refresh failed',
        expect.objectContaining({
          'error.code': 'refresh_token_not_found',
          'error.status': 400,
        }),
      );
    });

    it('still redirects when the refresh throws', async () => {
      claimActivation(mock);
      mock.auth.refreshSession.mockRejectedValue(new Error('network down'));

      const res = await GET(callback('?token_hash=fake&type=signup&next=/login'));

      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('http://localhost/login');
      expect(warn).toHaveBeenCalledWith('Auth callback session refresh failed', {
        'error.code': 'UNKNOWN',
      });
    });
  });
});
