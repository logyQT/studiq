import { AppError } from '@studiq/server/lib/errors';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const uploadToBucketMock = vi.fn<(...args: unknown[]) => unknown>();
const deleteObjectByPublicUrlMock = vi.fn<(...args: unknown[]) => unknown>();
vi.mock('@studiq/server/services/storage.service', () => ({
  storageService: {
    uploadToBucket: (...args: unknown[]) => uploadToBucketMock(...args),
    deleteObjectByPublicUrl: (...args: unknown[]) => deleteObjectByPublicUrlMock(...args),
  },
}));

const updateMock = vi.fn<(...args: unknown[]) => unknown>();
const getByIdMock = vi.fn<(...args: unknown[]) => unknown>();
vi.mock('@studiq/server/controllers/organization.controller', () => ({
  organizationController: {
    update: (...args: unknown[]) => updateMock(...args),
    getById: (...args: unknown[]) => getByIdMock(...args),
  },
}));

const requireEntitlementMock = vi.fn<(...args: unknown[]) => unknown>();
vi.mock('@studiq/server/lib/entitlements', () => ({
  requireEntitlement: (...args: unknown[]) => requireEntitlementMock(...args),
}));

let mockCtx: Record<string, unknown>;
vi.mock('@studiq/server/lib/with-auth', () => ({
  withAuth: async (_req: unknown, handler: (ctx: unknown) => Promise<Response>) => handler(mockCtx),
}));

const logErrorMock = vi.fn<(...args: unknown[]) => unknown>();
vi.mock('@studiq/server/lib/log', () => ({
  log: vi.fn(),
  warn: vi.fn(),
  error: (...args: unknown[]) => logErrorMock(...args),
}));

import { POST } from '@/app/(backend)/api/v1/organization/[id]/logo/route';
import { firstRecorded } from '#test/mocks/recorded';

// Regression tests for the QA-visible contract of #273: a non-image upload
// (e.g. plain text renamed fake.png) must never reach storage, and a rejected
// upload must never overwrite `organizations.logo_url`.
function fakeRequest(formData: () => Promise<FormData>): NextRequest {
  const request = new NextRequest('http://localhost/api/v1/organization/org-1/logo', {
    method: 'POST',
  });
  return Object.assign(request, { formData });
}

const params = { params: Promise.resolve({ id: 'org-1' }) };

function imageFormData(): FormData {
  const formData = new FormData();
  formData.append(
    'file',
    new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' }),
  );
  return formData;
}

const PREVIOUS_URL =
  'https://project.supabase.co/storage/v1/object/public/org-logos/org-1/previous.png';
const NEXT_URL = 'https://project.supabase.co/storage/v1/object/public/org-logos/org-1/next.png';

beforeEach(() => {
  vi.clearAllMocks();
  mockCtx = {
    userId: 'user-1',
    accountType: 'MANAGER',
    activeOrgId: 'org-1',
    orgRoleId: 'role-1',
    permissionScopes: { 'org.settings.manage': 'organization' },
  };
  // Default: the org exists and has no logo yet, so the cleanup is a no-op.
  getByIdMock.mockResolvedValue({
    success: true,
    statusCode: 200,
    data: { id: 'org-1', logo_url: null },
  });
});

describe('POST /api/v1/organization/[id]/logo (#273)', () => {
  it('returns 403 when the target org is not the active org', async () => {
    mockCtx = { ...mockCtx, activeOrgId: 'org-2' };

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ success: false, error: 'FORBIDDEN' });
    expect(uploadToBucketMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('returns 403 when the caller has no org role', async () => {
    mockCtx = { ...mockCtx, orgRoleId: null };

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(403);
    expect(uploadToBucketMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('returns 422 MISSING_FIELDS when the form has no file', async () => {
    const res = await POST(
      fakeRequest(() => Promise.resolve(new FormData())),
      params,
    );

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ success: false, error: 'MISSING_FIELDS' });
    expect(uploadToBucketMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('returns 422 and keeps logo_url untouched when the bytes are not an image (issue #273 repro)', async () => {
    // The real service rejects plain text declared as image/png with this AppError
    // after sniffing the head bytes; the route must surface it and never persist.
    uploadToBucketMock.mockRejectedValue(new AppError('UNPROCESSABLE_ENTITY'));
    const formData = new FormData();
    formData.append(
      'file',
      new File([new TextEncoder().encode('this is not an image\n')], 'fake.png', {
        type: 'image/png',
      }),
    );

    const res = await POST(
      fakeRequest(() => Promise.resolve(formData)),
      params,
    );

    expect(res.status).toBe(422);
    expect(res.headers.get('x-error-code')).toBe('UNPROCESSABLE_ENTITY');
    expect(await res.json()).toEqual({ success: false, error: 'UNPROCESSABLE_ENTITY' });
    expect(uploadToBucketMock).toHaveBeenCalledTimes(1);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('persists the storage-returned url, not a client-supplied one', async () => {
    const url = 'https://storage.test/org-logos/org-1/x.png';
    uploadToBucketMock.mockResolvedValue({ url });
    updateMock.mockResolvedValue({
      success: true,
      statusCode: 200,
      data: { id: 'org-1', logoUrl: url },
    });

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(200);
    expect(uploadToBucketMock).toHaveBeenCalledWith(
      'user-1',
      expect.any(File),
      'org-logos',
      'org-1',
    );
    expect(updateMock).toHaveBeenCalledWith(mockCtx, 'org-1', { logoUrl: url });
    expect(await res.json()).toEqual({ success: true, data: { id: 'org-1', logoUrl: url } });
  });

  it('uses the canonical org id for the storage key and every controller call (#1759)', async () => {
    const canonical = '11111111-1111-4111-8111-aaaaaaaaaaa1';
    const mixedCase = '11111111-1111-4111-8111-AAAAAAAAAAA1';
    mockCtx = { ...mockCtx, activeOrgId: canonical };
    getByIdMock.mockResolvedValue({
      success: true,
      statusCode: 200,
      data: { id: canonical, logo_url: PREVIOUS_URL },
    });
    uploadToBucketMock.mockResolvedValue({ url: NEXT_URL });
    updateMock.mockResolvedValue({
      success: true,
      statusCode: 200,
      data: { id: canonical, logoUrl: NEXT_URL },
    });

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      { params: Promise.resolve({ id: mixedCase }) },
    );

    expect(res.status).toBe(200);
    expect(getByIdMock).toHaveBeenCalledWith(canonical);
    expect(uploadToBucketMock).toHaveBeenCalledWith(
      'user-1',
      expect.any(File),
      'org-logos',
      canonical,
    );
    expect(updateMock).toHaveBeenCalledWith(mockCtx, canonical, { logoUrl: NEXT_URL });
    expect(deleteObjectByPublicUrlMock).toHaveBeenCalledWith('org-logos', PREVIOUS_URL, canonical);
  });

  it('requires the branding entitlement before uploading', async () => {
    uploadToBucketMock.mockResolvedValue({ url: 'https://storage.test/org-logos/org-1/x.png' });
    updateMock.mockResolvedValue({ success: true, statusCode: 200, data: { id: 'org-1' } });

    await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(requireEntitlementMock).toHaveBeenCalledWith(mockCtx, 'branding');
    expect(firstRecorded(requireEntitlementMock.mock.invocationCallOrder)).toBeLessThan(
      firstRecorded(uploadToBucketMock.mock.invocationCallOrder),
    );
  });

  it('refuses a caller without org.settings.manage before the upload', async () => {
    mockCtx = { ...mockCtx, permissionScopes: {} };

    // withAuth is stubbed in this file (it returns the handler's result), so the
    // controller's gate surfaces as the AppError it is; the real wrapper maps it
    // to the 403 asserted in the integration suite.
    await expect(
      POST(
        fakeRequest(() => Promise.resolve(imageFormData())),
        params,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    expect(requireEntitlementMock).not.toHaveBeenCalled();
    expect(uploadToBucketMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });
});

// #281: replacing a logo uploads a new object and repoints the row, so the
// previous object has to be deleted — but only after a successful update, only
// inside this org's prefix, and never at the cost of the upload.
function givenOrgWithLogo(logoUrl: string | null) {
  getByIdMock.mockResolvedValue({
    success: true,
    statusCode: 200,
    data: { id: 'org-1', logo_url: logoUrl },
  });
}

function givenSuccessfulUpload() {
  uploadToBucketMock.mockResolvedValue({ url: NEXT_URL });
  updateMock.mockResolvedValue({
    success: true,
    statusCode: 200,
    data: { id: 'org-1', logoUrl: NEXT_URL },
  });
}

describe('POST /api/v1/organization/[id]/logo — replaced logo cleanup (#281)', () => {
  it('deletes the previously referenced object after a successful update', async () => {
    givenOrgWithLogo(PREVIOUS_URL);
    givenSuccessfulUpload();

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      data: { id: 'org-1', logoUrl: NEXT_URL },
    });
    expect(deleteObjectByPublicUrlMock).toHaveBeenCalledExactlyOnceWith(
      'org-logos',
      PREVIOUS_URL,
      'org-1',
    );
  });

  it('does not delete anything when there was no previous logo', async () => {
    givenOrgWithLogo(null);
    givenSuccessfulUpload();

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(200);
    expect(deleteObjectByPublicUrlMock).not.toHaveBeenCalled();
  });

  it('does not delete when the new url equals the previous one', async () => {
    givenOrgWithLogo(NEXT_URL);
    givenSuccessfulUpload();

    await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(deleteObjectByPublicUrlMock).not.toHaveBeenCalled();
  });

  it('does not delete when the update fails', async () => {
    givenOrgWithLogo(PREVIOUS_URL);
    uploadToBucketMock.mockResolvedValue({ url: NEXT_URL });
    updateMock.mockResolvedValue({
      success: false,
      statusCode: 403,
      error: 'FORBIDDEN',
    });

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(403);
    expect(deleteObjectByPublicUrlMock).not.toHaveBeenCalled();
  });

  it('still returns 200 with the new logo when the cleanup throws', async () => {
    givenOrgWithLogo(PREVIOUS_URL);
    givenSuccessfulUpload();
    deleteObjectByPublicUrlMock.mockRejectedValue(new Error('storage exploded'));

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      data: { id: 'org-1', logoUrl: NEXT_URL },
    });
    const anyError: unknown = expect.any(Error);
    expect(logErrorMock).toHaveBeenCalledWith('Previous logo cleanup failed', {
      orgId: 'org-1',
      error: anyError,
    });
  });

  it('never calls delete for a rejected upload', async () => {
    givenOrgWithLogo(PREVIOUS_URL);
    uploadToBucketMock.mockRejectedValue(new AppError('UNPROCESSABLE_ENTITY'));

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(422);
    expect(updateMock).not.toHaveBeenCalled();
    expect(deleteObjectByPublicUrlMock).not.toHaveBeenCalled();
  });

  it('fails closed before uploading when the current row cannot be read', async () => {
    getByIdMock.mockResolvedValue({ success: false, statusCode: 404, error: 'NOT_FOUND' });

    const res = await POST(
      fakeRequest(() => Promise.resolve(imageFormData())),
      params,
    );

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'NOT_FOUND' });
    expect(uploadToBucketMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    expect(deleteObjectByPublicUrlMock).not.toHaveBeenCalled();
  });
});
