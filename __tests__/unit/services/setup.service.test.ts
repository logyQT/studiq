import { AccountType } from '@studiq/authz';
import { SetupService } from '@studiq/server/services/setup.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

type Chain = Record<string, unknown> &
  PromiseLike<{ data: unknown; error: unknown }> & {
    lt: ReturnType<typeof vi.fn<(column: string, value: string) => unknown>>;
  };

/**
 * The PostgREST chains this service drives: an insert/select that ends in
 * `maybeSingle`, an update that is awaited, and the invitations/org_members
 * reads of the already-joined recovery. `then` makes a bare update awaitable.
 */
function chain(data: unknown, error: unknown = null): Chain {
  const resolved = { data, error };
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'insert', 'update', 'upsert', 'delete']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.lt = vi.fn((_column: string, _value: string) => builder);
  builder.maybeSingle = vi.fn().mockResolvedValue(resolved);
  builder.single = vi.fn().mockResolvedValue(resolved);
  builder.then = (onFulfilled: (value: unknown) => unknown) =>
    Promise.resolve(resolved).then(onFulfilled);
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the PostgREST builder surface is narrowed to what this test drives
  return builder as Chain;
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    status: 'pending',
    destination: '/edu',
    account_type: 'educator',
    action: 'create',
    organization_id: null,
    ...overrides,
  };
}

const INPUT = {
  accountType: AccountType.EDUCATOR,
  action: 'create' as const,
  create: { name: 'Matematyka 2B' },
  idempotencyKey: 'key-12345678',
};

describe('SetupService.finalize — the key is claimed before the action (ADR-0016 §4.3)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let accountTypes: {
    setAccountType: ReturnType<typeof vi.fn>;
    refreshSession: ReturnType<typeof vi.fn>;
  };
  let organizations: {
    createForUser: ReturnType<typeof vi.fn>;
    joinOrganizationForUser: ReturnType<typeof vi.fn>;
  };
  let invitations: {
    acceptInvitationForUser: ReturnType<typeof vi.fn>;
    targetAccountTypeForToken: ReturnType<typeof vi.fn>;
  };
  let service: SetupService;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    accountTypes = {
      setAccountType: vi
        .fn()
        .mockResolvedValue({ success: true, data: { accountType: 'educator' } }),
      refreshSession: vi.fn().mockResolvedValue({ success: true, data: null }),
    };
    organizations = {
      createForUser: vi.fn().mockResolvedValue({ success: true, data: { id: 'org-1' } }),
      joinOrganizationForUser: vi.fn().mockResolvedValue({ success: true, data: {} }),
    };
    invitations = {
      acceptInvitationForUser: vi
        .fn()
        .mockResolvedValue({ success: true, data: { id: 'org-joined' } }),
      targetAccountTypeForToken: vi.fn().mockResolvedValue({ success: true, data: null }),
    };
    service = new SetupService(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      accountTypes as never,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      organizations as never,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      invitations as never,
      () => mock,
      () => Promise.resolve(),
    );
  });

  it('claims the key before it writes the persona', async () => {
    const claimChain = chain(row());
    mock.from
      .mockReturnValueOnce(claimChain)
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-1' })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-1' },
    });
    // The claim is the first database statement, and it is written as a pending
    // row that owns the key before anything else happens.
    expect(mock.from).toHaveBeenNthCalledWith(1, 'setup_finalizations');
    expect(claimChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending', action: 'create', account_type: 'educator' }),
    );
    expect(accountTypes.setAccountType.mock.invocationCallOrder[0]).toBeGreaterThan(
      mock.from.mock.invocationCallOrder[0]!,
    );
  });

  it('returns the stored answer on replay and never repeats the action', async () => {
    mock.from
      .mockReturnValueOnce(chain(null, { code: '23505', message: 'duplicate key' }))
      .mockReturnValueOnce(
        chain(row({ status: 'complete', organization_id: 'org-first', destination: '/edu' })),
      )
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-first' },
    });
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
    expect(organizations.createForUser).not.toHaveBeenCalled();
    expect(organizations.joinOrganizationForUser).not.toHaveBeenCalled();
    expect(invitations.acceptInvitationForUser).not.toHaveBeenCalled();
  });

  it('answers CONFLICT without running the action when another packet owns the key', async () => {
    const pending = chain(row());
    mock.from
      .mockReturnValueOnce(chain(null, { code: '23505', message: 'duplicate key' }))
      .mockReturnValueOnce(pending)
      // The owner is alive: the lease has not expired, so the reclaim matches
      // no row and the loser waits out its bounded poll.
      .mockReturnValueOnce(chain(null))
      .mockReturnValue(pending);

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({ success: false, error: 'CONFLICT' });
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
    expect(organizations.createForUser).not.toHaveBeenCalled();
  });

  it('reclaims a pending row past its lease and resumes from the stored space', async () => {
    const reclaim = chain(row({ organization_id: 'org-existing' }));
    mock.from
      .mockReturnValueOnce(chain(null, { code: '23505', message: 'duplicate key' }))
      .mockReturnValueOnce(chain(row()))
      .mockReturnValueOnce(reclaim)
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-existing' })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-existing' },
    });
    expect(reclaim.eq).toHaveBeenCalledWith('status', 'pending');
    expect(reclaim.lt).toHaveBeenCalledWith('updated_at', expect.any(String));

    const staleBefore = reclaim.lt.mock.calls[0]?.[1] ?? '';
    const ageMs = Date.now() - Date.parse(staleBefore);
    expect(ageMs).toBeGreaterThan(55_000);
    expect(ageMs).toBeLessThan(65_000);

    expect(organizations.createForUser).not.toHaveBeenCalled();
    expect(organizations.joinOrganizationForUser).toHaveBeenCalledWith('user-1', 'org-existing');
  });

  it('resumes a failed row and repairs the existing space instead of creating a second', async () => {
    mock.from
      .mockReturnValueOnce(chain(null, { code: '23505', message: 'duplicate key' }))
      .mockReturnValueOnce(chain(row({ status: 'failed', organization_id: 'org-existing' })))
      .mockReturnValueOnce(chain(row({ status: 'pending', organization_id: 'org-existing' })))
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-existing' })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-existing' },
    });
    expect(organizations.createForUser).not.toHaveBeenCalled();
    expect(organizations.joinOrganizationForUser).toHaveBeenCalledWith('user-1', 'org-existing');
  });

  it('refuses a student create before any write, with the direct route’s code', async () => {
    const result = await service.finalize('user-1', {
      accountType: AccountType.STUDENT,
      action: 'create',
      create: { name: 'Moja klasa' },
      idempotencyKey: 'key-12345678',
    });

    expect(result).toEqual({ success: false, error: 'FORBIDDEN' });
    expect(mock.from).not.toHaveBeenCalled();
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
  });

  it('refuses an educator skip before any write', async () => {
    const result = await service.finalize('user-1', {
      accountType: AccountType.EDUCATOR,
      action: 'skip',
      idempotencyKey: 'key-12345678',
    });

    expect(result).toEqual({ success: false, error: 'FORBIDDEN' });
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('marks the claimed row failed and writes no marker when the action fails', async () => {
    organizations.createForUser.mockResolvedValue({
      success: false,
      error: 'INTERNAL_SERVER',
    });

    mock.from.mockReturnValueOnce(chain(row())).mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(mock.from).toHaveBeenNthCalledWith(1, 'setup_finalizations');
    // The claim and the failed marker are the only statements; no profile write.
    expect(mock.from).toHaveBeenCalledTimes(2);
    expect(mock.from).not.toHaveBeenCalledWith('profiles');
  });

  it('stores a skip with no organization and still marks completion', async () => {
    mock.from
      .mockReturnValueOnce(
        chain(row({ destination: '/app', account_type: 'student', action: 'skip' })),
      )
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: null })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', {
      accountType: AccountType.STUDENT,
      action: 'skip',
      idempotencyKey: 'key-12345678',
    });

    expect(result).toEqual({
      success: true,
      data: { destination: '/app', organizationId: null },
    });
    expect(organizations.createForUser).not.toHaveBeenCalled();
    expect(invitations.acceptInvitationForUser).not.toHaveBeenCalled();
  });

  it('treats a spent code whose membership exists as success and does not re-spend it', async () => {
    invitations.acceptInvitationForUser.mockResolvedValue({ success: false, error: 'GONE' });

    mock.from
      // claim
      .mockReturnValueOnce(chain(row({ action: 'join' })))
      // alreadyJoined: the invitation row
      .mockReturnValueOnce(chain({ organization_id: 'org-joined' }))
      // alreadyJoined: the membership
      .mockReturnValueOnce(chain({ organization_id: 'org-joined' }))
      // store the organization
      .mockReturnValueOnce(chain(null))
      // complete
      .mockReturnValueOnce(
        chain(row({ status: 'complete', action: 'join', organization_id: 'org-joined' })),
      )
      // marker
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', {
      ...INPUT,
      action: 'join',
      create: undefined,
      join: { token: 'abc' },
    });

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-joined' },
    });
    expect(invitations.acceptInvitationForUser).toHaveBeenCalledOnce();
  });
});

describe('SetupService.finalize — an untyped join is typed from the invitation row (ADR-0016 §4.5)', () => {
  const UNTYPED_JOIN = {
    action: 'join' as const,
    join: { token: '85ffeb378fd48ec4974c9f12a610a1bc' },
    idempotencyKey: 'key-12345678',
  };

  let mock: ReturnType<typeof mockSupabaseClient>;
  let accountTypes: {
    setAccountType: ReturnType<typeof vi.fn>;
    refreshSession: ReturnType<typeof vi.fn>;
  };
  let organizations: {
    createForUser: ReturnType<typeof vi.fn>;
    joinOrganizationForUser: ReturnType<typeof vi.fn>;
  };
  let invitations: {
    acceptInvitationForUser: ReturnType<typeof vi.fn>;
    targetAccountTypeForToken: ReturnType<typeof vi.fn>;
  };
  let service: SetupService;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    accountTypes = {
      setAccountType: vi
        .fn()
        .mockResolvedValue({ success: true, data: { accountType: 'educator' } }),
      refreshSession: vi.fn().mockResolvedValue({ success: true, data: null }),
    };
    organizations = {
      createForUser: vi.fn().mockResolvedValue({ success: true, data: { id: 'org-1' } }),
      joinOrganizationForUser: vi.fn().mockResolvedValue({ success: true, data: {} }),
    };
    invitations = {
      acceptInvitationForUser: vi
        .fn()
        .mockResolvedValue({ success: true, data: { id: 'org-joined' } }),
      targetAccountTypeForToken: vi.fn().mockResolvedValue({ success: true, data: 'educator' }),
    };
    service = new SetupService(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      accountTypes as never,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      organizations as never,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      invitations as never,
      () => mock,
      () => Promise.resolve(),
    );
  });

  it('reads the persona from the invitation and writes it in the same packet', async () => {
    const claim = chain(row({ action: 'join', destination: '/edu', account_type: 'educator' }));
    mock.from
      .mockReturnValueOnce(claim)
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(
        chain(row({ status: 'complete', action: 'join', organization_id: 'org-joined' })),
      )
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', UNTYPED_JOIN);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-joined' },
    });
    expect(invitations.targetAccountTypeForToken).toHaveBeenCalledWith(
      '85ffeb378fd48ec4974c9f12a610a1bc',
    );
    // The invitation row, not the request body, decides the stored persona.
    expect(claim.insert).toHaveBeenCalledWith(
      expect.objectContaining({ account_type: 'educator', destination: '/edu' }),
    );
    expect(accountTypes.setAccountType).toHaveBeenCalledWith({
      accountType: 'educator',
      mode: 'complete',
    });
    expect(invitations.acceptInvitationForUser).toHaveBeenCalledWith(
      'user-1',
      '85ffeb378fd48ec4974c9f12a610a1bc',
    );
  });

  it('refuses a class invitation before any write: it names no persona', async () => {
    invitations.targetAccountTypeForToken.mockResolvedValue({ success: true, data: null });

    const result = await service.finalize('user-1', UNTYPED_JOIN);

    expect(result).toEqual({ success: false, error: 'UNPROCESSABLE_ENTITY' });
    expect(mock.from).not.toHaveBeenCalled();
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
    expect(invitations.acceptInvitationForUser).not.toHaveBeenCalled();
  });

  it('answers the token’s own code when the invitation is spent or unknown', async () => {
    invitations.targetAccountTypeForToken.mockResolvedValue({ success: false, error: 'GONE' });

    const result = await service.finalize('user-1', UNTYPED_JOIN);

    expect(result).toEqual({ success: false, error: 'GONE' });
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('does not ask the invitation when the packet carries the caller’s claim', async () => {
    mock.from
      .mockReturnValueOnce(chain(row()))
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-1' })))
      .mockReturnValueOnce(chain(null));

    await service.finalize('user-1', INPUT);

    expect(invitations.targetAccountTypeForToken).not.toHaveBeenCalled();
  });
});
