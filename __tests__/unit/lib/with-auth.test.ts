import { AccountType, type RequestContext } from '@studiq/authz';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { TRACE_ID_HEADER, withAuth } from '@studiq/server/lib/with-auth';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

function request(cookieOrgId?: string) {
  return new NextRequest('http://localhost/api/v1/example', {
    method: 'GET',
    ...(cookieOrgId && { headers: { cookie: `active_org_id=${cookieOrgId}` } }),
  });
}

/** Minimal Supabase query builder: chainable, and awaitable for `.eq()` terminals. */
function queryStub(result: { data: unknown; error?: unknown }) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
    then: (onFulfilled: (value: unknown) => unknown) => Promise.resolve(result).then(onFulfilled),
  };
  return builder;
}

/**
 * `group_members` is never answered from a flat list: every test that expects
 * group rows goes through `groupMembersStub`, so a read that drops the
 * `groups.organization_id` filter cannot pass on rows the stub hands over
 * regardless of the query.
 *
 * The `org_members` answer carries the permission rows as an embed, exactly as
 * `org_roles(org_role_permissions(permission_key, scope))` returns them.
 * The stub rejects any other projection and every other table, so a read that
 * still asks `org_role_permissions` on its own, or drops the embed, cannot pass.
 */
function stubTables(opts: {
  membership: { org_role_id: string } | null;
  permissions?: { permission_key: string; scope: string }[];
  filters?: [column: string, value: string][];
}) {
  return (table: string) => {
    if (table !== 'org_members') throw new Error(`unexpected table in withAuth: ${table}`);
    const data = opts.membership
      ? {
          org_role_id: opts.membership.org_role_id,
          org_roles: { org_role_permissions: opts.permissions ?? [] },
        }
      : null;
    const builder = queryStub({ data, error: null });
    builder.select = vi.fn((columns: string) => {
      if (!columns.includes('org_roles(org_role_permissions(')) {
        throw new Error(`org_members read dropped the permission embed: ${columns}`);
      }
      return builder;
    });
    builder.eq = vi.fn((column: string, value: string) => {
      opts.filters?.push([column, value]);
      return builder;
    });
    return builder;
  };
}

const CALLER_ID = 'u1';

/** The verified claims `getClaims()` returns for a caller with `accountType`. */
function verifiedClaims(accountType?: AccountType, sub = CALLER_ID) {
  return {
    data: {
      claims: { sub, app_metadata: accountType ? { account_type: accountType } : {} },
    },
    error: null,
  };
}

/**
 * Answers `group_members` from a real row list by applying the filters the read
 * asks for, so a row from another org — or another user — is dropped exactly as
 * PostgREST's `groups!inner(...)` embed and the `user_id` filter drop it.
 * Records the builder so a test can assert the org filter was requested at all.
 */
function groupMembersStub(
  rows: { user_id: string; group_id: string; role: string; groups: { organization_id: string } }[],
) {
  const groupBuilders: ReturnType<typeof queryStub>[] = [];
  const from = (table: string) => {
    if (table !== 'group_members') throw new Error(`unexpected table in withAuth: ${table}`);
    const filters: [string, string][] = [];
    const builder = {
      select: vi.fn(() => builder),
      eq: vi.fn((column: string, value: string) => {
        filters.push([column, value]);
        return builder;
      }),
      then: (onFulfilled: (value: unknown) => unknown) => {
        const data = rows
          .filter((row) =>
            filters.every(([column, value]) =>
              column === 'groups.organization_id'
                ? row.groups.organization_id === value
                : row[column] === value,
            ),
          )
          .map(({ group_id, role, groups }) => ({ group_id, role, groups }));
        return Promise.resolve({ data, error: null }).then(onFulfilled);
      },
    };
    groupBuilders.push(builder);
    return builder;
  };
  return { from, groupBuilders };
}

/** The `from` for a test whose org_members answer is `membership` and group rows are `rows`. */
function mockedFrom(
  membership: { org_role_id: string } | null,
  rows: Parameters<typeof groupMembersStub>[0],
  permissions?: { permission_key: string; scope: string }[],
) {
  const groups = groupMembersStub(rows);
  const tables = stubTables({ membership, permissions });
  return (table: string) => (table === 'group_members' ? groups.from(table) : tables(table));
}

const OK = { success: true as const, statusCode: 200, data: { ok: true } };

async function captureContext(): Promise<RequestContext | undefined> {
  let ctx: RequestContext | undefined;
  await withAuth(request('org-a'), (c) => {
    ctx = c;
    return Promise.resolve(toNextResponse(OK));
  });
  return ctx;
}

describe('withAuth — trace id correlation', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
  });

  it('returns 401 and still sets x-trace-id when unauthenticated', async () => {
    mock.auth.getClaims.mockResolvedValue({ data: null, error: { message: 'no session' } });
    const handler = vi.fn();

    const res = await withAuth(request(), handler);

    expect(res.status).toBe(401);
    expect(res.headers.get(TRACE_ID_HEADER)).toBeTruthy();
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns the same trace id it exposed on the RequestContext', async () => {
    mock.auth.getClaims.mockResolvedValue(verifiedClaims(AccountType.STUDENT));
    let seenTraceId: string | undefined;

    const res = await withAuth(request(), (ctx) => {
      seenTraceId = ctx.traceId;
      return Promise.resolve(
        toNextResponse({ success: true, statusCode: 200, data: { ok: true } }),
      );
    });

    expect(res.status).toBe(200);
    expect(res.headers.get(TRACE_ID_HEADER)).toBe(seenTraceId);
  });

  it('sets x-trace-id on the error path too', async () => {
    mock.auth.getClaims.mockResolvedValue(verifiedClaims(AccountType.STUDENT));

    const res = await withAuth(request(), () => {
      throw new Error('boom');
    });

    expect(res.status).toBe(500);
    expect(res.headers.get(TRACE_ID_HEADER)).toBeTruthy();
  });
});

describe('withAuth — the caller comes from verified claims', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
  });

  it("builds the RequestContext from the claims and the caller's org rows", async () => {
    mock.auth.getClaims.mockResolvedValue(verifiedClaims(AccountType.EDUCATOR));
    mock.from.mockImplementation(
      mockedFrom(
        { org_role_id: 'role-1' },
        [
          {
            user_id: CALLER_ID,
            group_id: 'g1',
            role: 'teacher',
            groups: { organization_id: 'org-1' },
          },
        ],
        [{ permission_key: 'deck.read', scope: 'organization' }],
      ),
    );

    let ctx: RequestContext | undefined;
    const res = await withAuth(request('org-1'), (c) => {
      ctx = c;
      return Promise.resolve(toNextResponse(OK));
    });

    expect(res.status).toBe(200);
    expect(ctx).toMatchObject({
      userId: CALLER_ID,
      accountType: AccountType.EDUCATOR,
      activeOrgId: 'org-1',
      orgRoleId: 'role-1',
      groupIds: ['g1'],
      groupRoles: { g1: 'teacher' },
      permissionScopes: { 'deck.read': 'organization' },
    });
  });

  it('returns 401 when getClaims answers an error', async () => {
    mock.auth.getClaims.mockResolvedValue({ data: null, error: { message: 'invalid JWT' } });
    const handler = vi.fn(() => Promise.resolve(toNextResponse(OK)));

    const res = await withAuth(request(), handler);

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns 401 when getClaims throws on an unreadable JWT', async () => {
    // A malformed payload makes auth-js throw (JSON parse / unsupported alg)
    // where `getUser` returned an error result.
    mock.auth.getClaims.mockRejectedValue(new SyntaxError('JSON Parse error'));
    const handler = vi.fn(() => Promise.resolve(toNextResponse(OK)));

    const res = await withAuth(request(), handler);

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns 401 when the claims carry no subject', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { app_metadata: { account_type: AccountType.STUDENT } } },
      error: null,
    });
    const handler = vi.fn(() => Promise.resolve(toNextResponse(OK)));

    const res = await withAuth(request(), handler);

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns 401 when the claims carry no valid account_type', async () => {
    mock.auth.getClaims.mockResolvedValue({
      data: { claims: { sub: CALLER_ID, app_metadata: { account_type: 'wizard' } } },
      error: null,
    });
    const handler = vi.fn(() => Promise.resolve(toNextResponse(OK)));

    const res = await withAuth(request(), handler);

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns 403 when the caller's account type is not allowed", async () => {
    mock.auth.getClaims.mockResolvedValue(verifiedClaims(AccountType.STUDENT));
    const handler = vi.fn();

    const res = await withAuth(request(), handler, {
      allowedAccountTypes: [AccountType.EDUCATOR],
    });

    expect(res.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('withAuth — active_org_id membership gate (#186)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    mock.auth.getClaims.mockResolvedValue(verifiedClaims(AccountType.STUDENT));
  });

  it('scopes the membership read to the caller and the cookie org', async () => {
    const filters: [string, string][] = [];
    mock.from.mockImplementation((table: string) =>
      table === 'group_members'
        ? groupMembersStub([]).from(table)
        : stubTables({ membership: { org_role_id: 'role-1' }, filters })(table),
    );

    await captureContext();

    expect(filters).toEqual(
      expect.arrayContaining([
        ['organization_id', 'org-a'],
        ['user_id', CALLER_ID],
      ]),
    );
  });

  it('honours the cookie org when the caller has an org_members row', async () => {
    mock.from.mockImplementation(
      mockedFrom(
        { org_role_id: 'role-1' },
        [
          {
            user_id: CALLER_ID,
            group_id: 'g1',
            role: 'member',
            groups: { organization_id: 'org-1' },
          },
        ],
        [{ permission_key: 'deck.read', scope: 'organization' }],
      ),
    );

    let ctx: RequestContext | undefined;
    const res = await withAuth(request('org-1'), (c) => {
      ctx = c;
      return Promise.resolve(
        toNextResponse({ success: true, statusCode: 200, data: { ok: true } }),
      );
    });

    expect(res.status).toBe(200);
    expect(ctx?.activeOrgId).toBe('org-1');
    expect(ctx?.orgRoleId).toBe('role-1');
    expect(ctx?.groupIds).toEqual(['g1']);
    expect(ctx?.groupRoles).toEqual({ g1: 'member' });
    expect(ctx?.permissionScopes).toEqual({ 'deck.read': 'organization' });
  });

  it('drops the cookie org when there is no org_members row (forged / stale / removed)', async () => {
    mock.from.mockImplementation(mockedFrom(null, []));

    let ctx: RequestContext | undefined;
    await withAuth(request('org-1'), (c) => {
      ctx = c;
      return Promise.resolve(
        toNextResponse({ success: true, statusCode: 200, data: { ok: true } }),
      );
    });

    expect(ctx?.activeOrgId).toBeNull();
    expect(ctx?.orgRoleId).toBeNull();
    expect(ctx?.permissionScopes).toEqual({});
  });

  it('drops a stored scope outside the closed catalog instead of serving it', async () => {
    // `org_role_permissions.scope` is `own | group | organization` (phase 2b's
    // CHECK), so `any`/`granted` can only come from a database older than that
    // constraint. They must not widen a gate: `ctx.permissionScopes` is what every
    // reader consults, and `isPermissionScope` is the one place a row becomes a
    // scope, so both the legacy value and an unknown one are dropped.
    mock.from.mockImplementation(
      mockedFrom(
        { org_role_id: 'role-1' },
        [],
        [
          { permission_key: 'deck.read', scope: 'any' },
          { permission_key: 'topic.read', scope: 'user' },
        ],
      ),
    );

    const ctx = await captureContext();

    expect(ctx?.permissionScopes).toEqual({});
  });

  it('carries every embedded permission scope into the context', async () => {
    mock.from.mockImplementation(
      mockedFrom(
        { org_role_id: 'role-1' },
        [],
        [
          { permission_key: 'deck.read', scope: 'organization' },
          { permission_key: 'deck.update', scope: 'own' },
          { permission_key: 'group.invite', scope: 'group' },
        ],
      ),
    );

    const ctx = await captureContext();

    expect(ctx?.orgRoleId).toBe('role-1');
    expect(ctx?.permissionScopes).toEqual({
      'deck.read': 'organization',
      'deck.update': 'own',
      'group.invite': 'group',
    });
  });

  it('keeps a valid embedded scope and drops an invalid one beside it', async () => {
    mock.from.mockImplementation(
      mockedFrom(
        { org_role_id: 'role-1' },
        [],
        [
          { permission_key: 'deck.read', scope: 'organization' },
          { permission_key: 'topic.read', scope: 'any' },
        ],
      ),
    );

    const ctx = await captureContext();

    expect(ctx?.permissionScopes).toEqual({ 'deck.read': 'organization' });
  });

  it('issues the membership and group reads before awaiting either', async () => {
    const groups = groupMembersStub([
      {
        user_id: CALLER_ID,
        group_id: 'g1',
        role: 'member',
        groups: { organization_id: 'org-a' },
      },
    ]);
    const groupsIssued = Promise.withResolvers<void>();

    mock.from.mockImplementation((table: string) => {
      if (table === 'group_members') {
        groupsIssued.resolve();
        return groups.from(table);
      }
      if (table !== 'org_members') throw new Error(`unexpected table in withAuth: ${table}`);
      const builder = {
        select: vi.fn(() => builder),
        eq: vi.fn(() => builder),
        // The answer is withheld until the group read exists: a caller that
        // awaited the membership first would never issue it, and this test
        // would time out instead of passing.
        maybeSingle: vi.fn(() =>
          groupsIssued.promise.then(() => ({
            data: {
              org_role_id: 'role-a',
              org_roles: {
                org_role_permissions: [{ permission_key: 'deck.read', scope: 'organization' }],
              },
            },
            error: null,
          })),
        ),
      };
      return builder;
    });

    const ctx = await captureContext();

    expect(ctx?.activeOrgId).toBe('org-a');
    expect(ctx?.groupIds).toEqual(['g1']);
    expect(ctx?.permissionScopes).toEqual({ 'deck.read': 'organization' });
  });

  it('leaves the context personal when no cookie is present', async () => {
    let ctx: RequestContext | undefined;
    await withAuth(request(), (c) => {
      ctx = c;
      return Promise.resolve(
        toNextResponse({ success: true, statusCode: 200, data: { ok: true } }),
      );
    });

    expect(ctx?.activeOrgId).toBeNull();
    expect(ctx?.orgRoleId).toBeNull();
    expect(mock.from).not.toHaveBeenCalled();
  });
});

describe('withAuth — group roles are org-scoped (ADR-0015 §7.1)', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    mock.auth.getClaims.mockResolvedValue(verifiedClaims(AccountType.EDUCATOR));
  });

  it('leaves out a group that belongs to another org', async () => {
    const stub = groupMembersStub([
      {
        user_id: CALLER_ID,
        group_id: 'g-org-a',
        role: 'teacher',
        groups: { organization_id: 'org-a' },
      },
      {
        user_id: CALLER_ID,
        group_id: 'g-org-b',
        role: 'member',
        groups: { organization_id: 'org-b' },
      },
    ]);
    mock.from.mockImplementation((table: string) =>
      table === 'group_members'
        ? stub.from(table)
        : stubTables({ membership: { org_role_id: 'role-a' } })(table),
    );

    const ctx = await captureContext();

    expect(ctx?.groupIds).toEqual(['g-org-a']);
    expect(ctx?.groupRoles).toEqual({ 'g-org-a': 'teacher' });
    expect(stub.groupBuilders[0]?.eq).toHaveBeenCalledWith('groups.organization_id', 'org-a');
  });

  it('leaves out a group the caller is not a member of', async () => {
    const stub = groupMembersStub([
      {
        user_id: CALLER_ID,
        group_id: 'g-mine',
        role: 'teacher',
        groups: { organization_id: 'org-a' },
      },
      {
        user_id: 'u2',
        group_id: 'g-theirs',
        role: 'member',
        groups: { organization_id: 'org-a' },
      },
    ]);
    mock.from.mockImplementation((table: string) =>
      table === 'group_members'
        ? stub.from(table)
        : stubTables({ membership: { org_role_id: 'role-a' } })(table),
    );

    const ctx = await captureContext();

    expect(ctx?.groupIds).toEqual(['g-mine']);
    expect(ctx?.groupRoles).toEqual({ 'g-mine': 'teacher' });
  });

  it('carries each in-org group role', async () => {
    const stub = groupMembersStub([
      {
        user_id: CALLER_ID,
        group_id: 'g-1',
        role: 'teacher',
        groups: { organization_id: 'org-a' },
      },
      {
        user_id: CALLER_ID,
        group_id: 'g-2',
        role: 'member',
        groups: { organization_id: 'org-a' },
      },
    ]);
    mock.from.mockImplementation((table: string) =>
      table === 'group_members'
        ? stub.from(table)
        : stubTables({ membership: { org_role_id: 'role-a' } })(table),
    );

    const ctx = await captureContext();

    expect(ctx?.groupIds).toEqual(['g-1', 'g-2']);
    expect(ctx?.groupRoles).toEqual({ 'g-1': 'teacher', 'g-2': 'member' });
  });

  it('reports a group whose role it does not recognise as a group without a role', async () => {
    const stub = groupMembersStub([
      {
        user_id: CALLER_ID,
        group_id: 'g-known',
        role: 'teacher',
        groups: { organization_id: 'org-a' },
      },
      {
        user_id: CALLER_ID,
        group_id: 'g-unknown',
        role: 'staff',
        groups: { organization_id: 'org-a' },
      },
    ]);
    mock.from.mockImplementation((table: string) =>
      table === 'group_members'
        ? stub.from(table)
        : stubTables({ membership: { org_role_id: 'role-a' } })(table),
    );

    const ctx = await captureContext();

    expect(ctx?.groupIds).toEqual(['g-known', 'g-unknown']);
    expect(ctx?.groupRoles).toEqual({ 'g-known': 'teacher' });
  });

  it('keeps no group ids or roles when the cookie org is not a membership', async () => {
    const stub = groupMembersStub([
      {
        user_id: CALLER_ID,
        group_id: 'g-org-b',
        role: 'teacher',
        groups: { organization_id: 'org-b' },
      },
    ]);
    mock.from.mockImplementation((table: string) =>
      table === 'group_members' ? stub.from(table) : stubTables({ membership: null })(table),
    );

    const ctx = await captureContext();

    expect(ctx?.groupIds).toEqual([]);
    expect(ctx?.groupRoles).toEqual({});
  });

  it('keeps no group ids or roles without an active org', async () => {
    let ctx: RequestContext | undefined;
    await withAuth(request(), (c) => {
      ctx = c;
      return Promise.resolve(toNextResponse(OK));
    });

    expect(ctx?.groupIds).toEqual([]);
    expect(ctx?.groupRoles).toEqual({});
  });
});

describe('withAuth — staging BYOK flag', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
  });

  async function contextFor(claims: Record<string, unknown>): Promise<RequestContext | undefined> {
    mock.auth.getClaims.mockResolvedValue({ data: { claims }, error: null });
    let ctx: RequestContext | undefined;
    await withAuth(request(), (c) => {
      ctx = c;
      return Promise.resolve(toNextResponse(OK));
    });
    return ctx;
  }

  it('reads the flag from app_metadata', async () => {
    const ctx = await contextFor({
      sub: 'u1',
      app_metadata: { account_type: AccountType.STUDENT, ai_byok: true },
    });

    expect(ctx?.byokEnabled).toBe(true);
  });

  it('never reads the user-writable user_metadata', async () => {
    const ctx = await contextFor({
      sub: 'u1',
      app_metadata: { account_type: AccountType.STUDENT },
      user_metadata: { ai_byok: true },
    });

    expect(ctx?.byokEnabled).toBe(false);
  });

  it('treats an app_metadata flag that is not exactly true as off', async () => {
    const ctx = await contextFor({
      sub: 'u1',
      app_metadata: { account_type: AccountType.STUDENT, ai_byok: 'true' },
    });

    expect(ctx?.byokEnabled).toBe(false);
  });
});
