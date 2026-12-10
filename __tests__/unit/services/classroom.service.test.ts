import { AccountType, type RequestContext } from '@studiq/authz';
import { ClassroomService } from '@studiq/server/services/classroom.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('ClassroomService', () => {
  let organizations: { createAndJoinForUser: ReturnType<typeof vi.fn> };
  let service: ClassroomService;
  const ctx: RequestContext = {
    userId: 'test-user-id',
    accountType: AccountType.STUDENT,
    traceId: 'test',
    url: '',
    method: 'POST',
    activeOrgId: null,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    organizations = { createAndJoinForUser: vi.fn() };
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a partial organization service is the subject of the test
    service = new ClassroomService(organizations as never);
  });

  it('uses the one organization creation path, so the space gets a default class', async () => {
    organizations.createAndJoinForUser.mockResolvedValue({
      success: true,
      data: { id: 'org-1', name: 'Classroom 1' },
    });

    const result = await service.create(ctx, { name: 'Classroom 1' });

    expect(organizations.createAndJoinForUser).toHaveBeenCalledWith('test-user-id', {
      name: 'Classroom 1',
    });
    expect(result).toEqual({
      success: true,
      data: { id: 'org-1', name: 'Classroom 1' },
    });
  });

  it('passes a creation failure through', async () => {
    organizations.createAndJoinForUser.mockResolvedValue({
      success: false,
      error: 'INTERNAL_SERVER',
    });

    const result = await service.create(ctx, { name: 'Classroom 1' });

    expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
  });
});
