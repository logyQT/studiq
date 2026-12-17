import { AccountType, type SessionContext } from '@studiq/authz';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { TRACE_ID_HEADER, withSession } from '@studiq/server/lib/with-auth';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

function request() {
  return new NextRequest('http://localhost/api/v1/setup/account-type', { method: 'POST' });
}

const OK = { success: true as const, statusCode: 200, data: { ok: true } };

describe('withSession — a user, no claim (ADR-0016 §4.2)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
  });

  it('returns 401 and still sets x-trace-id when unauthenticated', async () => {
    mock.auth.getClaims.mockResolvedValue({ data: null, error: { message: 'no session' } });
    const handler = vi.fn(() => Promise.resolve(toNextResponse(OK)));

    const res = await withSession(request(), handler);

    expect(res.status).toBe(401);
    expect(res.headers.get(TRACE_ID_HEADER)).toBeTruthy();
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns 401 when the claims carry no subject', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { app_metadata: {} } },
      error: null,
    });
    const handler = vi.fn(() => Promise.resolve(toNextResponse(OK)));

    const res = await withSession(request(), handler);

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('passes a user whose session carries no account_type claim', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { sub: 'u1', app_metadata: {} } },
      error: null,
    });

    let ctx: SessionContext | undefined;
    const res = await withSession(request(), (session) => {
      ctx = session;
      return Promise.resolve(toNextResponse(OK));
    });

    expect(res.status).toBe(200);
    expect(ctx?.userId).toBe('u1');
    expect(ctx).not.toHaveProperty('accountType');
  });

  it('ignores an account_type claim', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { sub: 'u1', app_metadata: { account_type: AccountType.EDUCATOR } } },
      error: null,
    });

    let ctx: SessionContext | undefined;
    const res = await withSession(request(), (session) => {
      ctx = session;
      return Promise.resolve(toNextResponse(OK));
    });

    expect(res.status).toBe(200);
    expect(ctx?.userId).toBe('u1');
    expect(ctx).not.toHaveProperty('accountType');
  });

  it('resolves no org, group or permission scope — it reads the claims only', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { sub: 'u1', app_metadata: {} } },
      error: null,
    });

    await withSession(request(), () => Promise.resolve(toNextResponse(OK)));

    expect(mock.from).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('exposes the same trace id on the context and the response', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { sub: 'u1', app_metadata: {} } },
      error: null,
    });

    let seenTraceId: string | undefined;
    const res = await withSession(request(), (ctx) => {
      seenTraceId = ctx.traceId;
      return Promise.resolve(toNextResponse(OK));
    });

    expect(res.headers.get(TRACE_ID_HEADER)).toBe(seenTraceId);
  });
});
