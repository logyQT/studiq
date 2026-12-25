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

const JOIN_TOKEN = '85ffeb378fd48ec4974c9f12a610a1bc';

const UNTYPED_JOIN = {
  action: 'join' as const,
  join: { token: JOIN_TOKEN },
  idempotencyKey: 'key-12345678',
};

describe('SetupService.finalize — the stored key outranks every other read (ADR-0016 §4.7)', () => {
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

  it('reads the stored key before it writes anything, then claims before the persona', async () => {
    const stored = chain(null);
    const claimChain = chain(row());
    mock.from
      .mockReturnValueOnce(stored)
      .mockReturnValueOnce(claimChain)
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-1' })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-1' },
    });
    // The first statement is the stored-answer read: a committed key replays
    // before the persona, the action matrix or the claim can run.
    expect(mock.from).toHaveBeenNthCalledWith(1, 'setup_finalizations');
    expect(stored.maybeSingle).toHaveBeenCalled();
    // The claim owns the key before the persona write, as before.
    expect(claimChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending', action: 'create', account_type: 'educator' }),
    );
    expect(accountTypes.setAccountType.mock.invocationCallOrder[0]).toBeGreaterThan(
      mock.from.mock.invocationCallOrder[1]!,
    );
  });

  it('returns the stored answer on replay and never repeats the action', async () => {
    mock.from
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

  it('replays a committed join without resolving the spent invitation again', async () => {
    // The one packet shape the idempotency key exists for: an untyped join that
    // committed, then answered `GONE` on the identical retry (#1877).
    mock.from
      .mockReturnValueOnce(
        chain(row({ status: 'complete', action: 'join', organization_id: 'org-joined' })),
      )
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', UNTYPED_JOIN);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-joined' },
    });
    expect(invitations.targetAccountTypeForToken).not.toHaveBeenCalled();
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
    expect(invitations.acceptInvitationForUser).not.toHaveBeenCalled();
  });

  it('answers CONFLICT without running the action when another packet owns the key', async () => {
    const pending = chain(row());
    mock.from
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

  it('replays the row its bounded wait finds complete instead of answering CONFLICT', async () => {
    mock.from
      .mockReturnValueOnce(chain(row()))
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-won' })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-won' },
    });
    expect(organizations.createForUser).not.toHaveBeenCalled();
  });

  it('answers CONFLICT when a failed row is not resumed by this attempt', async () => {
    // `claimRow` matched nothing: another packet took the failed row first.
    mock.from
      .mockReturnValueOnce(chain(row({ status: 'failed' })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({ success: false, error: 'CONFLICT' });
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
  });

  it('recovers the row a racing insert could not write', async () => {
    // The unique key answers 23505: the row exists now, so the loser reads it
    // and answers from it instead of failing.
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(null, { code: '23505', message: 'duplicate key' }))
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-raced' })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-raced' },
    });
  });

  it('answers INTERNAL_SERVER when the racing insert leaves no row to read', async () => {
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(null, { code: '23505', message: 'duplicate key' }))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
  });

  it('answers INTERNAL_SERVER when the claim stores no row', async () => {
    // No error and no row is a server fault: `run` cannot be handed a row.
    mock.from.mockReturnValueOnce(chain(null)).mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(mock.from).toHaveBeenCalledTimes(2);
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
  });

  it('resumes the row a racing insert could not write', async () => {
    // The unique key answered 23505 and the racing row is resumable, so this
    // attempt takes it over and runs the action from the stored space.
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(null, { code: '23505', message: 'duplicate key' }))
      .mockReturnValueOnce(chain(row({ status: 'failed' })))
      .mockReturnValueOnce(chain(row({ status: 'pending' })))
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-1' })))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-1' },
    });
    expect(organizations.createForUser).toHaveBeenCalledWith('user-1', { name: 'Matematyka 2B' });
  });

  it('reclaims a pending row past its lease and resumes from the stored space', async () => {
    const reclaim = chain(row({ organization_id: 'org-existing' }));
    mock.from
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
    const stored = chain(null);
    mock.from.mockReturnValueOnce(stored);

    const result = await service.finalize('user-1', {
      accountType: AccountType.STUDENT,
      action: 'create',
      create: { name: 'Moja klasa' },
      idempotencyKey: 'key-12345678',
    });

    expect(result).toEqual({ success: false, error: 'FORBIDDEN' });
    // Only the stored-answer read; no claim, no persona, no marker.
    expect(mock.from).toHaveBeenCalledTimes(1);
    expect(stored.insert).not.toHaveBeenCalled();
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
  });

  it('refuses an educator skip before any write', async () => {
    const stored = chain(null);
    mock.from.mockReturnValueOnce(stored);

    const result = await service.finalize('user-1', {
      accountType: AccountType.EDUCATOR,
      action: 'skip',
      idempotencyKey: 'key-12345678',
    });

    expect(result).toEqual({ success: false, error: 'FORBIDDEN' });
    expect(mock.from).toHaveBeenCalledTimes(1);
    expect(stored.insert).not.toHaveBeenCalled();
  });

  it('marks the claimed row failed and writes no marker when the action fails', async () => {
    organizations.createForUser.mockResolvedValue({
      success: false,
      error: 'INTERNAL_SERVER',
    });

    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(row()))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(mock.from).toHaveBeenNthCalledWith(2, 'setup_finalizations');
    // The read, the claim and the failed marker are the only statements; no
    // profile write.
    expect(mock.from).toHaveBeenCalledTimes(3);
    expect(mock.from).not.toHaveBeenCalledWith('profiles');
  });

  it('stores a skip with no organization and still marks completion', async () => {
    mock.from
      .mockReturnValueOnce(chain(null))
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
      // stored-answer read
      .mockReturnValueOnce(chain(null))
      // the caller's own persona: a typed caller keeps it
      .mockReturnValueOnce(chain({ account_type: 'educator' }))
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

describe('SetupService.finalize — a join with a token is typed by the server (ADR-0016 §4.1, §4.5)', () => {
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
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(null))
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
    expect(invitations.targetAccountTypeForToken).toHaveBeenCalledWith(JOIN_TOKEN);
    // The invitation row, not the request body, decides the stored persona.
    expect(claim.insert).toHaveBeenCalledWith(
      expect.objectContaining({ account_type: 'educator', destination: '/edu' }),
    );
    expect(accountTypes.setAccountType).toHaveBeenCalledWith({
      accountType: 'educator',
      mode: 'complete',
    });
    expect(invitations.acceptInvitationForUser).toHaveBeenCalledWith('user-1', JOIN_TOKEN);
  });

  it('ignores a body persona on a join that carries a token', async () => {
    // The clickable path: an untyped person picks a card, then pastes a member
    // code. The pick is in the packet, and the invitation must still win.
    invitations.targetAccountTypeForToken.mockResolvedValue({ success: true, data: 'student' });
    const claim = chain(row({ action: 'join', destination: '/app', account_type: 'student' }));
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(claim)
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(
        chain(row({ status: 'complete', action: 'join', organization_id: 'org-joined' })),
      )
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', {
      ...UNTYPED_JOIN,
      accountType: AccountType.MANAGER,
    });

    expect(result).toEqual({
      success: true,
      data: { destination: '/app', organizationId: 'org-joined' },
    });
    expect(claim.insert).toHaveBeenCalledWith(
      expect.objectContaining({ account_type: 'student', destination: '/app' }),
    );
    expect(accountTypes.setAccountType).toHaveBeenCalledWith({
      accountType: 'student',
      mode: 'complete',
    });
  });

  it('keeps a typed caller’s own persona over the invitation and the body', async () => {
    // An existing educator joining a student invitation stays an educator: the
    // ADR says a mismatch is ignored, not refused (the old `CONFLICT`).
    invitations.targetAccountTypeForToken.mockResolvedValue({ success: true, data: 'student' });
    const claim = chain(row({ action: 'join', destination: '/edu', account_type: 'educator' }));
    const profile = chain({ account_type: 'educator' });
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(profile)
      .mockReturnValueOnce(claim)
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(
        chain(row({ status: 'complete', action: 'join', organization_id: 'org-joined' })),
      )
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', {
      ...UNTYPED_JOIN,
      accountType: AccountType.MANAGER,
    });

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-joined' },
    });
    // The persona read is this caller's own row, never an unscoped first row.
    expect(profile.eq).toHaveBeenCalledWith('id', 'user-1');
    expect(claim.insert).toHaveBeenCalledWith(
      expect.objectContaining({ account_type: 'educator', destination: '/edu' }),
    );
    // The invitation is not even read: the profile already answers the persona.
    expect(invitations.targetAccountTypeForToken).not.toHaveBeenCalled();
  });

  it('refuses a class invitation before any write: it names no persona', async () => {
    invitations.targetAccountTypeForToken.mockResolvedValue({ success: true, data: null });

    const stored = chain(null);
    const profile = chain(null);
    mock.from.mockReturnValueOnce(stored).mockReturnValueOnce(profile);

    const result = await service.finalize('user-1', UNTYPED_JOIN);

    expect(result).toEqual({ success: false, error: 'UNPROCESSABLE_ENTITY' });
    expect(mock.from).toHaveBeenCalledTimes(2);
    expect(stored.insert).not.toHaveBeenCalled();
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
    expect(invitations.acceptInvitationForUser).not.toHaveBeenCalled();
  });

  it('answers the token’s own code when the invitation is spent or unknown', async () => {
    invitations.targetAccountTypeForToken.mockResolvedValue({ success: false, error: 'GONE' });
    mock.from.mockReturnValueOnce(chain(null)).mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', UNTYPED_JOIN);

    expect(result).toEqual({ success: false, error: 'GONE' });
    expect(mock.from).toHaveBeenCalledTimes(2);
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
  });

  it('keeps the packet persona when a non-join action carries a join token', async () => {
    // The schema accepts a token on any action: a browser that kept the code
    // from a link, and a person who then chose "create". Only `join` spends it.
    const claim = chain(row({ action: 'create', destination: '/manage', account_type: 'manager' }));
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(claim)
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(
        chain(row({ status: 'complete', action: 'create', organization_id: 'org-1' })),
      )
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', {
      accountType: AccountType.MANAGER,
      action: 'create',
      create: { name: 'Sklep' },
      join: { token: JOIN_TOKEN },
      idempotencyKey: 'key-12345678',
    });

    expect(result).toEqual({
      success: true,
      data: { destination: '/manage', organizationId: 'org-1' },
    });
    expect(claim.insert).toHaveBeenCalledWith(
      expect.objectContaining({ account_type: 'manager', destination: '/manage' }),
    );
    expect(invitations.targetAccountTypeForToken).not.toHaveBeenCalled();
  });

  it('does not ask the invitation when no token travels', async () => {
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(row()))
      .mockReturnValueOnce(chain(row({ status: 'complete', organization_id: 'org-1' })))
      .mockReturnValueOnce(chain(null));

    await service.finalize('user-1', INPUT);

    expect(invitations.targetAccountTypeForToken).not.toHaveBeenCalled();
  });
});

describe('SetupService.getState — the sign-up intent hint (#1192 / addendum)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let getUserById: ReturnType<typeof vi.fn>;
  let service: SetupService;

  function stateService(profile: Record<string, unknown> | null) {
    mock.from.mockReturnValueOnce(chain(profile));
    return new SetupService(undefined, undefined, undefined, () => mock);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    getUserById = vi.fn();
    Object.assign(mock.auth, { admin: { getUserById } });
    service = new SetupService(undefined, undefined, undefined, () => mock);
  });

  it('reports an allowlisted intent while setup is incomplete', async () => {
    getUserById.mockResolvedValue({
      data: { user: { user_metadata: { signup_intent: 'start-quiz' } } },
      error: null,
    });
    mock.from.mockReturnValueOnce(chain({ account_type: null, setup_completed_at: null }));

    const result = await service.getState('user-1');

    expect(result).toEqual({
      success: true,
      data: { accountType: null, setupCompletedAt: null, signupIntent: 'start-quiz' },
    });
    expect(getUserById).toHaveBeenCalledWith('user-1');
  });

  it('reports null for a stored invitation while setup is incomplete', async () => {
    getUserById.mockResolvedValue({
      data: {
        user: {
          user_metadata: { signup_intent: 'university-plan', invite_token: 'tok-1' },
        },
      },
      error: null,
    });
    mock.from.mockReturnValueOnce(chain({ account_type: null, setup_completed_at: null }));

    const result = await service.getState('user-1');

    expect(result).toEqual({
      success: true,
      data: { accountType: null, setupCompletedAt: null, signupIntent: null },
    });
  });

  it('keeps the intent when the stored invite_token is empty', async () => {
    getUserById.mockResolvedValue({
      data: { user: { user_metadata: { signup_intent: 'start-quiz', invite_token: '  ' } } },
      error: null,
    });
    mock.from.mockReturnValueOnce(chain({ account_type: null, setup_completed_at: null }));

    const result = await service.getState('user-1');

    expect(result).toEqual({
      success: true,
      data: { accountType: null, setupCompletedAt: null, signupIntent: 'start-quiz' },
    });
  });

  it('reports null once setup is complete and does not read the metadata', async () => {
    mock.from.mockReturnValueOnce(
      chain({ account_type: 'student', setup_completed_at: '2026-12-25T10:00:00Z' }),
    );

    const result = await service.getState('user-1');

    expect(result).toEqual({
      success: true,
      data: {
        accountType: 'student',
        setupCompletedAt: '2026-12-25T10:00:00Z',
        signupIntent: null,
      },
    });
    expect(getUserById).not.toHaveBeenCalled();
  });

  it.each([
    [{}],
    [{ signup_intent: 'unknown-plan' }],
    [{ signup_intent: '/manage' }],
    [{ signup_intent: 7 }],
    [{ signup_intent: '__proto__' }],
  ])('reports null for an absent or invalid stored intent %j', async (metadata) => {
    getUserById.mockResolvedValue({ data: { user: { user_metadata: metadata } }, error: null });
    mock.from.mockReturnValueOnce(chain({ account_type: null, setup_completed_at: null }));

    const result = await service.getState('user-1');

    expect(result).toEqual({
      success: true,
      data: { accountType: null, setupCompletedAt: null, signupIntent: null },
    });
  });

  it('treats a failed metadata read as a missing hint, not a failed state read', async () => {
    getUserById.mockResolvedValue({ data: null, error: { message: 'unavailable' } });
    mock.from.mockReturnValueOnce(chain({ account_type: null, setup_completed_at: null }));

    const result = await service.getState('user-1');

    expect(result).toEqual({
      success: true,
      data: { accountType: null, setupCompletedAt: null, signupIntent: null },
    });
  });

  it('answers NOT_FOUND when the profile row is absent', async () => {
    mock.from.mockReturnValueOnce(chain(null));

    const result = await stateService(null).getState('user-1');

    expect(result).toEqual({ success: false, error: 'NOT_FOUND' });
  });
});
