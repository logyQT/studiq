import { AccountType, type RequestContext } from '@studiq/authz';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG_ID = '00000000-0000-4000-8000-000000000001';

const switchOrgMock = vi.fn<(...args: unknown[]) => unknown>();
vi.mock('@studiq/server/controllers/org.controller', () => ({
  orgController: { switchOrg: (...args: unknown[]) => switchOrgMock(...args) },
}));

const BRANDING = { orgId: ORG_ID, primaryColor: '#0b6e4f' };

const mockCtx: RequestContext = {
  traceId: 'test',
  userId: 'user-1',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '',
  method: 'POST',
  groupIds: [],
  permissionScopes: {},
};

vi.mock('@studiq/server/lib/with-auth', () => ({
  withAuth: async (_req: unknown, handler: (ctx: unknown) => Promise<Response>) => handler(mockCtx),
}));

const { POST } = await import('@/app/(backend)/api/v1/me/orgs/switch/route');

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/v1/me/orgs/switch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/v1/me/orgs/switch cookies', () => {
  beforeEach(() => {
    switchOrgMock.mockReset();
  });

  it('clears active_org_id and sets active_scope on a personal switch', async () => {
    switchOrgMock.mockResolvedValueOnce({
      success: true,
      statusCode: 200,
      data: { scope: 'personal', orgId: null, branding: null },
    });

    const res = await POST(request({ scope: 'personal' }));
    const cookies = res.headers.get('set-cookie') ?? '';

    expect(res.status).toBe(200);
    expect(cookies).toContain('active_scope=personal');
    await expect(res.json()).resolves.toHaveProperty('data.branding', null);
    expect(cookies).toMatch(/active_org_id=;(.*)Expires=Thu, 01 Jan 1970/);
  });

  it('clears active_scope and sets active_org_id on an org switch', async () => {
    switchOrgMock.mockResolvedValueOnce({
      success: true,
      statusCode: 200,
      data: { scope: 'org', orgId: ORG_ID, branding: BRANDING },
    });

    const res = await POST(request({ orgId: ORG_ID }));
    const cookies = res.headers.get('set-cookie') ?? '';

    expect(res.status).toBe(200);
    expect(cookies).toContain(`active_org_id=${ORG_ID}`);
    await expect(res.json()).resolves.toHaveProperty('data.branding', BRANDING);
    expect(cookies).toMatch(/active_scope=;(.*)Expires=Thu, 01 Jan 1970/);
  });
});
