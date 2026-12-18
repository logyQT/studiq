import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { apiGet } from '@/lib/api';
import { isRecord } from '@/lib/unknown-value';

let mockCtx: Record<string, unknown> = {};

vi.mock('@studiq/server/lib/with-auth', () => ({
  withAuth: async (_req: unknown, handler: (ctx: Record<string, unknown>) => Promise<Response>) =>
    handler(mockCtx),
}));

import { GET } from '@/app/(backend)/api/v1/ai/byok/route';

function request() {
  return new NextRequest('http://localhost/api/v1/ai/byok', { method: 'GET' });
}

async function capability(): Promise<{ enabled: boolean }> {
  const res = await GET(request());
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  const body: unknown = await res.json();
  if (
    !isRecord(body) ||
    body.success !== true ||
    !isRecord(body.data) ||
    typeof body.data.enabled !== 'boolean'
  ) {
    throw new Error('the capability endpoint answered an unexpected body');
  }
  expect(Object.keys(body)).toEqual(['success', 'data']);
  expect(Object.keys(body.data)).toEqual(['enabled']);
  return { enabled: body.data.enabled };
}

describe('GET /api/v1/ai/byok', () => {
  beforeEach(() => {
    mockCtx = { userId: 'user-1', byokEnabled: true };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('is enabled for a flagged account on staging', async () => {
    vi.stubEnv('APP_ENV', 'staging');

    await expect(capability()).resolves.toEqual({ enabled: true });
  });

  it('is disabled on staging when the account flag is missing', async () => {
    vi.stubEnv('APP_ENV', 'staging');
    mockCtx = { userId: 'user-1' };

    await expect(capability()).resolves.toEqual({ enabled: false });
  });

  it('is disabled on staging when the account flag is false', async () => {
    vi.stubEnv('APP_ENV', 'staging');
    mockCtx = { userId: 'user-1', byokEnabled: false };

    await expect(capability()).resolves.toEqual({ enabled: false });
  });

  it('is disabled for a flagged account outside staging', async () => {
    vi.stubEnv('APP_ENV', 'production');
    await expect(capability()).resolves.toEqual({ enabled: false });

    vi.stubEnv('APP_ENV', 'qa');
    await expect(capability()).resolves.toEqual({ enabled: false });
  });

  it('is disabled when APP_ENV is unset, which resolves to production', async () => {
    vi.stubEnv('APP_ENV', '');

    await expect(capability()).resolves.toEqual({ enabled: false });
  });

  it('survives the client envelope unwrap (apiGet reads data.enabled)', async () => {
    vi.stubEnv('APP_ENV', 'staging');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => GET(request())),
    );

    await expect(apiGet<{ enabled: boolean }>('/api/v1/ai/byok')).resolves.toEqual({
      enabled: true,
    });
  });
});
