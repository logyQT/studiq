import { AccountType } from '@studiq/authz';
import { SetupService } from '@studiq/server/services/setup.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

type Chain = Record<string, unknown> & PromiseLike<{ data: unknown; error: unknown }>;

/**
 * The narrow PostgREST chain these tests drive: `select/eq/eq/maybeSingle`,
 * `insert/select/maybeSingle` and `update/eq/is`. `then` makes the update chain
 * awaitable, exactly like the real builder.
 */
function chain(data: unknown, error: unknown = null): Chain {
  const resolved = { data, error };
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'insert', 'update']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.maybeSingle = vi.fn().mockResolvedValue(resolved);
  builder.then = (onFulfilled: (value: unknown) => unknown) =>
    Promise.resolve(resolved).then(onFulfilled);
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the PostgREST builder surface is narrowed to what this test drives
  return builder as Chain;
}

const INPUT = {
  accountType: AccountType.EDUCATOR,
  action: 'create' as const,
  create: { name: 'Matematyka 2B' },
  idempotencyKey: 'key-12345678',
};

describe('SetupService.finalize — one packet, one stored answer (ADR-0016 §4.3)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let accountTypes: {
    setAccountType: ReturnType<typeof vi.fn>;
    refreshSession: ReturnType<typeof vi.fn>;
  };
  let organizations: { createAndJoinForUser: ReturnType<typeof vi.fn> };
  let invitations: { acceptInvitationForUser: ReturnType<typeof vi.fn> };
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
      createAndJoinForUser: vi.fn().mockResolvedValue({ success: true, data: { id: 'org-1' } }),
    };
    invitations = {
      acceptInvitationForUser: vi
        .fn()
        .mockResolvedValue({ success: true, data: { id: 'org-joined' } }),
    };
    service = new SetupService(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      accountTypes as never,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      organizations as never,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial collaborators are the subject of the test
      invitations as never,
      () => mock,
    );
  });

  it('returns the first answer on replay and writes nothing again', async () => {
    mock.from.mockReturnValueOnce(chain({ destination: '/edu', organization_id: 'org-first' }));
    mock.from.mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-first' },
    });
    expect(accountTypes.setAccountType).not.toHaveBeenCalled();
    expect(organizations.createAndJoinForUser).not.toHaveBeenCalled();
    expect(invitations.acceptInvitationForUser).not.toHaveBeenCalled();
    // Only the read and the idempotent completion update touch the database.
    expect(mock.from).toHaveBeenNthCalledWith(1, 'setup_finalizations');
    expect(mock.from).toHaveBeenNthCalledWith(2, 'profiles');
  });

  it('writes persona, then the space, then the stored answer, then the marker', async () => {
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain({ destination: '/edu', organization_id: 'org-1' }))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-1' },
    });
    expect(accountTypes.setAccountType).toHaveBeenCalledOnce();
    expect(organizations.createAndJoinForUser).toHaveBeenCalledOnce();
    // The replay read comes first, the stored answer second, the marker last.
    expect(mock.from).toHaveBeenNthCalledWith(1, 'setup_finalizations');
    expect(mock.from).toHaveBeenNthCalledWith(2, 'setup_finalizations');
    expect(mock.from).toHaveBeenNthCalledWith(3, 'profiles');
    expect(accountTypes.refreshSession).not.toHaveBeenCalled();
  });

  it('creates nothing and writes no marker when the action fails', async () => {
    organizations.createAndJoinForUser.mockResolvedValue({
      success: false,
      error: 'INTERNAL_SERVER',
    });
    mock.from.mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(accountTypes.setAccountType).toHaveBeenCalledBefore(organizations.createAndJoinForUser);
    // Only the replay read ran: no insert and no profile update.
    expect(mock.from).toHaveBeenCalledTimes(1);
  });

  it('keeps the token on a failed join and writes no marker', async () => {
    invitations.acceptInvitationForUser.mockResolvedValue({ success: false, error: 'GONE' });
    mock.from.mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', {
      ...INPUT,
      action: 'join',
      create: undefined,
      join: { token: 'abc' },
    });

    expect(result).toEqual({ success: false, error: 'GONE' });
    expect(invitations.acceptInvitationForUser).toHaveBeenCalledWith('user-1', 'abc');
    expect(mock.from).toHaveBeenCalledTimes(1);
  });

  it('returns the winner of a concurrent insert instead of repeating the action', async () => {
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(null, { code: '23505' }))
      .mockReturnValueOnce(chain({ destination: '/edu', organization_id: 'org-1' }))
      .mockReturnValueOnce(chain(null));

    const result = await service.finalize('user-1', INPUT);

    expect(result).toEqual({
      success: true,
      data: { destination: '/edu', organizationId: 'org-1' },
    });
    expect(organizations.createAndJoinForUser).toHaveBeenCalledTimes(1);
  });

  it('stores a skip with no organization and still marks completion', async () => {
    mock.from
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain(null))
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
    expect(organizations.createAndJoinForUser).not.toHaveBeenCalled();
    expect(invitations.acceptInvitationForUser).not.toHaveBeenCalled();
  });
});
