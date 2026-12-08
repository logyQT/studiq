import type { SessionContext } from '@studiq/authz';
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
    mock.auth.getUser.mockResolvedValue({ data: { user: null } });
    const handler = vi.fn();

    const res = await withSession(request(), handler);

    expect(res.status).toBe(401);
    expect(res.headers.get(TRACE_ID_HEADER)).toBeTruthy();
    expect(handler).not.toHaveBeenCalled();
  });

  it('passes a user whose session carries no account_type claim', async () => {
    mock.auth.getUser.mockResolvedValue({
      data: { user: { id: 'u1', app_metadata: {} } },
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

  it('resolves no org, group or permission scope — it reads the user only', async () => {
    mock.auth.getUser.mockResolvedValue({
      data: { user: { id: 'u1', app_metadata: {} } },
    });

    await withSession(request(), () => Promise.resolve(toNextResponse(OK)));

    expect(mock.from).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('exposes the same trace id on the context and the response', async () => {
    mock.auth.getUser.mockResolvedValue({
      data: { user: { id: 'u1', app_metadata: {} } },
    });

    let seenTraceId: string | undefined;
    const res = await withSession(request(), (ctx) => {
      seenTraceId = ctx.traceId;
      return Promise.resolve(toNextResponse(OK));
    });

    expect(res.headers.get(TRACE_ID_HEADER)).toBe(seenTraceId);
  });
});
