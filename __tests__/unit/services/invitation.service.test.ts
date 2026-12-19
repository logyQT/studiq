import { AccountType, type RequestContext } from '@studiq/authz';
import { AppError } from '@studiq/server/lib/errors';
import { InvitationService } from '@studiq/server/services/invitation.service';
import { limitsResolver } from '@studiq/server/services/limits';
import type { Notifier } from '@studiq/server/services/notification.service';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { isRecord } from '@studiq/server/lib/record';
import { mockSupabaseClient, type MockSupabaseClient } from '#test/helpers/supabase-mock';

vi.mock('@studiq/server/services/limits', () => ({
  limitsResolver: {
    checkLimit: vi.fn().mockResolvedValue(undefined),
    checkOrgLimit: vi.fn().mockResolvedValue(undefined),
  },
}));

type DbError = { message?: string; code?: string };
type QueryResult<T> = { data: T | null; error: DbError | null };

interface FakeQueryBuilder<T> {
  select: Mock;
  insert: Mock;
  upsert: Mock;
  update: Mock;
  delete: Mock;
  eq: Mock;
  in: Mock;
  order: Mock;
  limit: Mock;
  or: Mock;
  not: Mock;
  neq: Mock;
  rpc: Mock;
  single: Mock;
  maybeSingle: Mock;
  then: Promise<QueryResult<T>>['then'];
  catch: Promise<QueryResult<T>>['catch'];
  finally: Promise<QueryResult<T>>['finally'];
}

interface FakeCountBuilder {
  select: Mock;
  eq: Mock;
  neq: Mock;
}

function qb<T>(data: T, error: DbError | null = null): FakeQueryBuilder<T> {
  const result: QueryResult<T> = { data: data ?? null, error };
  const promise = Promise.resolve(result);
  const b: FakeQueryBuilder<T> = {
    select: vi.fn(),
    insert: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    or: vi.fn(),
    not: vi.fn(),
    neq: vi.fn(),
    rpc: vi.fn(),
    single: vi.fn().mockResolvedValue(result),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  for (const method of [
    b.select,
    b.insert,
    b.upsert,
    b.update,
    b.delete,
    b.eq,
    b.in,
    b.order,
    b.limit,
    b.or,
    b.not,
    b.neq,
    b.rpc,
  ]) {
    method.mockImplementation(() => b);
  }
  return b;
}

/** Invitation row as loadInvite() selects it. */
function inviteRow(overrides: Record<string, unknown> = {}) {
  return {
    email: 'john@example.com',
    inviter_id: 'manager-1',
    is_accepted: false,
    organization_id: 'uni-1',
    target_org_role_id: 'role-member',
    target_account_type: 'student',
    group_id: null,
    target_group_role: null,
    groups: null,
    expires_at: new Date(Date.now() + 86400000).toISOString(),
    organizations: { name: 'Test Uni' },
    org_roles: { name: 'Member', organization_id: 'uni-1' },
    ...overrides,
  };
}

/** Only `from`/`rpc` are stubbed; the rest of the client is never reached. */
type AdminClient = {
  client: MockSupabaseClient;
  /** Typed with its argument so `mock.calls` stays usable. */
  from: Mock<(table: string) => unknown>;
  rpc: Mock;
};

function adminClient(): AdminClient {
  const client = mockSupabaseClient();
  client.rpc.mockResolvedValue({ data: true, error: null });
  return { client, from: client.from, rpc: client.rpc };
}

/** The rows a mocked `insert()` was handed, narrowed for property reads. */
function insertedRows(mock: Mock): Array<Record<string, unknown>> {
  const payload: unknown = mock.mock.calls[0]?.[0];
  return Array.isArray(payload) ? payload.filter(isRecord) : [];
}

/** A notifier whose calls stay typed, so the tests can assert on the arguments. */
type FakeNotifier = { [K in keyof Notifier]: Mock<Notifier[K]> };

function fakeNotifier(): FakeNotifier {
  return {
    assignmentPublished: vi.fn().mockResolvedValue(undefined),
    assignmentGraded: vi.fn().mockResolvedValue(undefined),
    reportMessage: vi.fn().mockResolvedValue(undefined),
    invitationAccepted: vi.fn().mockResolvedValue(undefined),
  };
}

/** The row `accept_org_invitation` returns for a claimed invitation. */
type AcceptedAcceptRow = {
  organization_id: string;
  organization_name: string;
  org_role_id: string;
};

const acceptedRow: AcceptedAcceptRow = {
  organization_id: 'org-1',
  organization_name: 'Test Org',
  org_role_id: 'role-member',
};

/**
 * Answers the two RPCs the accept flow uses: the grant-authority check says yes,
 * the atomic accept returns `rows` (empty = the claim was refused or lost).
 */
function acceptRpc(
  admin: AdminClient,
  rows: AcceptedAcceptRow[] = [acceptedRow],
  error: DbError | null = null,
) {
  admin.rpc.mockImplementation((fn: string) =>
    Promise.resolve(
      fn === 'accept_org_invitation' ? { data: rows, error } : { data: true, error: null },
    ),
  );
}

/** Chain that answers the `org_members` seat count (`.neq(...)`). */
function countQb(count: number | null, error: unknown = null) {
  const c: FakeCountBuilder = {
    select: vi.fn(),
    eq: vi.fn(),
    neq: vi.fn().mockResolvedValue({ count, error }),
  };
  c.select.mockImplementation(() => c);
  c.eq.mockImplementation(() => c);
  return c;
}

describe('InvitationService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: InvitationService;

  const managerCtx: RequestContext = {
    userId: 'test-user-id',
    accountType: AccountType.MANAGER,
    traceId: 'test',
    url: '',
    method: 'GET',
    activeOrgId: null,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  const educatorCtx: RequestContext = {
    userId: 'test-user-id-2',
    accountType: AccountType.EDUCATOR,
    traceId: 'test',
    url: '',
    method: 'GET',
    activeOrgId: 'uni-1',
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  const studentCtx: RequestContext = {
    userId: 'test-user-id-3',
    accountType: AccountType.STUDENT,
    traceId: 'test',
    url: '',
    method: 'GET',
    activeOrgId: null,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    // The grant-authority RPC (#189) sits between the role lookup and the
    // insert; happy-path tests are allowed to grant by default.
    mock.rpc.mockResolvedValue({ data: true, error: null });
    service = new InvitationService(
      () => Promise.resolve(mock),
      () => mock,
    );
  });

  /**
   * A successful create runs three reads/writes in order: membership,
   * role-in-org, insert. Returns the builders so a test can assert the
   * scoping and payload of each step.
   */
  function createBuilders({
    membership = { organization_id: 'uni-1' },
    role = { id: 'member', name: 'member' },
    insert = { id: 'inv-1', token: 'abc123' },
    insertError = null,
  }: {
    membership?: unknown;
    role?: unknown;
    insert?: unknown;
    insertError?: DbError | null;
  } = {}) {
    const membershipQb = qb(membership);
    const roleQb = qb(role);
    const insertQb = qb(insert, insertError);
    mock.from
      .mockReturnValueOnce(membershipQb)
      .mockReturnValueOnce(roleQb)
      .mockReturnValueOnce(insertQb);
    return { membershipQb, roleQb, insertQb };
  }

  /**
   * A successful CLASS-invite create: membership, role-in-org, the group in the
   * target org, the invitee's org membership, insert. The grant-authority RPC
   * is not part of this path (group.invite was decided by the controller).
   */
  function classBuilders({
    membership = { organization_id: 'uni-1' },
    role = { id: 'member', name: 'member' },
    group = { id: 'group-1', organization_id: 'uni-1', created_by: 'teacher-1' },
    invitee = { user_id: 'student-1' },
    insert = { id: 'inv-class', token: 'class-token' },
    insertError = null,
  }: {
    membership?: unknown;
    role?: unknown;
    group?: unknown;
    invitee?: unknown;
    insert?: unknown;
    insertError?: DbError | null;
  } = {}) {
    const membershipQb = qb(membership);
    const roleQb = qb(role);
    const groupQb = qb(group);
    const inviteeQb = qb(invitee);
    const insertQb = qb(insert, insertError);
    mock.from
      .mockReturnValueOnce(membershipQb)
      .mockReturnValueOnce(roleQb)
      .mockReturnValueOnce(groupQb)
      .mockReturnValueOnce(inviteeQb)
      .mockReturnValueOnce(insertQb);
    return { membershipQb, roleQb, groupQb, inviteeQb, insertQb };
  }

  describe('createInvitation', () => {
    it('creates an invitation when organizationId matches a membership', async () => {
      const { membershipQb, roleQb, insertQb } = createBuilders();

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');
      // #313: the link is the only delivery path, so it must be returned in a
      // production build too — not just under NODE_ENV=development.
      vi.stubEnv('NODE_ENV', 'production');

      const result = await service.createInvitation(managerCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'member',
        organizationId: 'uni-1',
      });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        success: true,
        invitationId: 'inv-1',
        inviteLink: 'http://localhost:3000/join?token=abc123',
        inviteCode: 'abc123',
      });

      // The membership probe is scoped to the caller AND the target org.
      expect(membershipQb.eq).toHaveBeenCalledWith('organization_id', 'uni-1');
      expect(membershipQb.eq).toHaveBeenCalledWith('user_id', 'test-user-id');
      // The granted role must belong to that same org.
      expect(roleQb.eq).toHaveBeenCalledWith('id', 'member');
      expect(roleQb.eq).toHaveBeenCalledWith('organization_id', 'uni-1');
      expect(insertQb.insert).toHaveBeenCalledWith(
        expect.objectContaining({ organization_id: 'uni-1', target_org_role_id: 'member' }),
      );

      vi.unstubAllEnvs();
    });

    // ADR-0016 §4.5 / #1877: an org invitation names the persona its invitee
    // becomes. The role is the default signal; the inviter may override it.
    it('types the invitation from its target role, and from an explicit choice', async () => {
      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      for (const [roleName, accountType] of [
        ['member', 'student'],
        ['teacher', 'educator'],
        ['admin', 'educator'],
      ] as const) {
        vi.clearAllMocks();
        const { insertQb } = createBuilders({ role: { id: `role-${roleName}`, name: roleName } });

        const result = await service.createInvitation(managerCtx, {
          email: 'john@example.com',
          targetOrgRoleId: `role-${roleName}`,
          organizationId: 'uni-1',
        });

        expect(result.success, roleName).toBe(true);
        expect(insertQb.insert, roleName).toHaveBeenCalledWith(
          expect.objectContaining({ target_account_type: accountType }),
        );
      }

      // An org admin who must be a manager names the type explicitly.
      vi.clearAllMocks();
      const { insertQb } = createBuilders({ role: { id: 'role-admin', name: 'admin' } });
      await service.createInvitation(managerCtx, {
        email: 'boss@example.com',
        targetOrgRoleId: 'role-admin',
        organizationId: 'uni-1',
        targetAccountType: 'manager',
      });
      expect(insertQb.insert).toHaveBeenCalledWith(
        expect.objectContaining({ target_account_type: 'manager' }),
      );

      vi.unstubAllEnvs();
    });

    // ADR-0016 §4.5 / #1877, the refusal half of criterion 4: a custom role name
    // names no persona, so the row must not land with a null type.
    it('refuses an org invitation whose role resolves no persona', async () => {
      const { insertQb } = createBuilders({ role: { id: 'custom-role', name: 'assistant' } });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitation(managerCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'custom-role',
        organizationId: 'uni-1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details?.[0]?.path).toEqual(['targetAccountType']);
      }
      expect(insertQb.insert).not.toHaveBeenCalled();

      vi.unstubAllEnvs();
    });

    // A role name that collides with an Object.prototype key is still a custom
    // role: it names no persona, so the row is refused with no insert.
    it('refuses an org invitation whose role name collides with an Object.prototype key', async () => {
      const { insertQb } = createBuilders({ role: { id: 'custom-role', name: 'constructor' } });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitation(managerCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'custom-role',
        organizationId: 'uni-1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details?.[0]?.path).toEqual(['targetAccountType']);
      }
      expect(insertQb.insert).not.toHaveBeenCalled();

      vi.unstubAllEnvs();
    });

    it('accepts an org invitation for a prototype-key role name with an explicit type', async () => {
      const { insertQb } = createBuilders({ role: { id: 'custom-role', name: 'constructor' } });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitation(managerCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'custom-role',
        organizationId: 'uni-1',
        targetAccountType: 'educator',
      });

      expect(result.success).toBe(true);
      expect(insertQb.insert).toHaveBeenCalledWith(
        expect.objectContaining({ target_account_type: 'educator' }),
      );

      vi.unstubAllEnvs();
    });

    // #242: body-supplied organizationId must never extend the caller's tenant.
    it('returns FORBIDDEN for a foreign organizationId and writes nothing', async () => {
      const membership = qb(null);
      mock.from.mockReturnValueOnce(membership);

      const result = await service.createInvitation(
        { ...managerCtx, activeOrgId: 'org-own', orgRoleId: 'role-own' },
        {
          email: 'qa-cross-org-ag@example.com',
          targetOrgRoleId: 'foreign-member-role',
          organizationId: 'org-foreign',
        },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(membership.eq).toHaveBeenCalledWith('organization_id', 'org-foreign');
      // No role lookup, no insert: the request stopped at the tenant boundary.
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(mock.from).not.toHaveBeenCalledWith('invitations');
    });

    // #242: active_org_id is a client-controlled cookie, so the cookie axis
    // must be closed too — not just the body field.
    it('returns FORBIDDEN for a forged active_org_id cookie and writes nothing', async () => {
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.createInvitation(
        { ...managerCtx, activeOrgId: 'org-foreign', orgRoleId: null },
        { email: 'qa-cookie-spoof@example.com', targetOrgRoleId: 'foreign-member-role' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(mock.from).not.toHaveBeenCalledWith('invitations');
    });

    // #242 control (issue's UE Wrocław case): a member org that is not the
    // active org is still a valid target.
    it('creates an invitation in a member org that is not the active org', async () => {
      const { insertQb } = createBuilders({
        membership: { organization_id: 'org-ue' },
      });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitation(
        { ...managerCtx, activeOrgId: 'org-wsb', orgRoleId: 'role-wsb' },
        {
          email: 'qa-control-ue@example.com',
          targetOrgRoleId: 'ue-member-role',
          organizationId: 'org-ue',
        },
      );

      expect(result.success).toBe(true);
      expect(insertQb.insert).toHaveBeenCalledWith(
        expect.objectContaining({ organization_id: 'org-ue' }),
      );

      vi.unstubAllEnvs();
    });

    // #242: a role from another org would leak that tenant's permission scopes
    // into the target org on accept.
    it('returns FORBIDDEN when the target role belongs to another organization', async () => {
      createBuilders({ role: null });

      const result = await service.createInvitation(managerCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'foreign-role',
        organizationId: 'uni-1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).toHaveBeenCalledTimes(2);
      expect(mock.from).not.toHaveBeenCalledWith('invitations');
    });

    // #189: grant authority is evaluated by the endpoint itself, before the
    // write — not just inferred from the INSERT policy.
    it('returns FORBIDDEN when the caller may not grant the target role (#189)', async () => {
      const { insertQb } = createBuilders();
      mock.rpc.mockResolvedValue({ data: false, error: null });

      const result = await service.createInvitation(managerCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'member',
        organizationId: 'uni-1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.rpc).toHaveBeenCalledWith('can_assign_org_role', {
        p_actor: 'test-user-id',
        p_role_id: 'member',
      });
      expect(insertQb.insert).not.toHaveBeenCalled();
    });

    // A failed authority RPC must fail closed, never fall through to the insert.
    it('returns INTERNAL_SERVER when the authority RPC errors (#189)', async () => {
      const { insertQb } = createBuilders();
      mock.rpc.mockResolvedValue({ data: null, error: { message: 'boom', code: 'XX000' } });

      const result = await service.createInvitation(managerCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'member',
        organizationId: 'uni-1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      expect(insertQb.insert).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN when manager has no organizationId and no active org', async () => {
      const result = await service.createInvitation(managerCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'member',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('creates invitation for educator with activeOrgId', async () => {
      const { insertQb } = createBuilders();

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitation(educatorCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'member',
      });

      expect(result.success).toBe(true);
      expect(result).toHaveProperty('data.success', true);
      expect(insertQb.insert).toHaveBeenCalledWith(
        expect.objectContaining({ organization_id: 'uni-1' }),
      );

      vi.unstubAllEnvs();
    });

    it('returns FORBIDDEN for student account type', async () => {
      const result = await service.createInvitation(studentCtx, {
        email: 'john@example.com',
        targetOrgRoleId: 'member',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('returns INTERNAL_SERVER when SITE_URL is not set and writes nothing', async () => {
      const { insertQb } = createBuilders();

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', '');

      const result = await service.createInvitation(
        { ...managerCtx, activeOrgId: 'uni-1' },
        { email: 'john@example.com', targetOrgRoleId: 'member' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      // The guard runs before the INSERT: no orphan "Oczekujące" row that can
      // never be delivered (#313).
      expect(insertQb.insert).not.toHaveBeenCalled();

      vi.unstubAllEnvs();
    });

    it('returns INTERNAL_SERVER when insert fails', async () => {
      createBuilders({ insert: null, insertError: { message: 'DB error' } });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitation(
        { ...managerCtx, activeOrgId: 'uni-1' },
        { email: 'john@example.com', targetOrgRoleId: 'member' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');

      vi.unstubAllEnvs();
    });

    // ── Class invites (ADR-0015 §4.3, D7) ──────────────────────────────────
    describe('class target (groupId + groupRole)', () => {
      const classInput = {
        email: 'student@example.com',
        targetOrgRoleId: 'member',
        groupId: 'group-1',
        groupRole: 'member' as const,
      };

      it('writes group_id/target_group_role and skips the org-role grant RPC', async () => {
        const { groupQb, inviteeQb, insertQb } = classBuilders();

        vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

        const result = await service.createInvitation(
          { ...managerCtx, activeOrgId: 'uni-1' },
          classInput,
        );

        expect(result.success).toBe(true);
        // The group is re-scoped to the resolved target org (§7.1: a foreign
        // group is 404).
        expect(groupQb.eq).toHaveBeenCalledWith('id', 'group-1');
        expect(groupQb.eq).toHaveBeenCalledWith('organization_id', 'uni-1');
        // D7: the invitee must be an existing org member.
        expect(inviteeQb.eq).toHaveBeenCalledWith('organization_id', 'uni-1');
        expect(inviteeQb.eq).toHaveBeenCalledWith('profiles.email', 'student@example.com');
        // A class invite needs no org-role grant: the accept flow never
        // applies target_org_role_id to an existing member.
        expect(mock.rpc).not.toHaveBeenCalledWith('can_assign_org_role', expect.anything());
        expect(insertQb.insert).toHaveBeenCalledWith(
          expect.objectContaining({
            organization_id: 'uni-1',
            group_id: 'group-1',
            target_group_role: 'member',
          }),
        );
        // #1877, criterion 3: a class invitation creates no account, so it
        // writes no persona — not even the target role's default.
        expect(insertQb.insert.mock.calls[0]?.[0]).not.toHaveProperty('target_account_type');

        vi.unstubAllEnvs();
      });

      it('returns NOT_FOUND when the group belongs to another organization and writes nothing', async () => {
        classBuilders({ group: null });

        vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

        const result = await service.createInvitation(
          { ...managerCtx, activeOrgId: 'uni-1' },
          classInput,
        );

        expect(result.success).toBe(false);
        expect(result.error).toBe('NOT_FOUND');
        expect(mock.from).not.toHaveBeenCalledWith('invitations');

        vi.unstubAllEnvs();
      });

      it('returns UNPROCESSABLE_ENTITY naming the email when the invitee is not an org member (D7)', async () => {
        classBuilders({ invitee: null });

        vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

        const result = await service.createInvitation(
          { ...managerCtx, activeOrgId: 'uni-1' },
          classInput,
        );

        expect(result.success).toBe(false);
        expect(result.error).toBe('UNPROCESSABLE_ENTITY');
        expect(result).toHaveProperty('details', [expect.objectContaining({ path: ['email'] })]);
        expect(mock.from).not.toHaveBeenCalledWith('invitations');

        vi.unstubAllEnvs();
      });
    });
  });

  // MGR-INV-02: bulk is all-or-nothing. Every entry is checked before any write
  // and the rows land in a single INSERT, so a rejected entry cannot leave a
  // half-sent batch behind.
  describe('createInvitationsBulk', () => {
    const memberRole = '550e8400-e29b-41d4-a716-446655440001';
    const adminRole = '550e8400-e29b-41d4-a716-446655440002';

    function bulkBuilders({
      membership = { organization_id: 'uni-1' },
      roles = [
        { id: memberRole, name: 'member' },
        { id: adminRole, name: 'admin' },
      ],
      rolesError = null,
      created = [
        { id: 'inv-2', token: 'token-2', email: 'jane@example.com' },
        { id: 'inv-1', token: 'token-1', email: 'john@example.com' },
      ],
      insertError = null,
    }: {
      membership?: unknown;
      roles?: unknown;
      rolesError?: DbError | null;
      created?: unknown;
      insertError?: DbError | null;
    } = {}) {
      const membershipQb = qb(membership);
      const rolesQb = qb(roles, rolesError);
      const insertQb = qb(created, insertError);
      mock.from
        .mockReturnValueOnce(membershipQb)
        .mockReturnValueOnce(rolesQb)
        .mockReturnValueOnce(insertQb);
      return { membershipQb, rolesQb, insertQb };
    }

    const johnInvitation = { email: 'john@example.com', targetOrgRoleId: memberRole };
    const janeInvitation = { email: 'jane@example.com', targetOrgRoleId: adminRole };
    const invitations = [johnInvitation, janeInvitation];

    it('inserts every row in one statement and returns the results in input order', async () => {
      const { rolesQb, insertQb } = bulkBuilders();

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');
      // #313: every row carries its own copyable link, production included.
      vi.stubEnv('NODE_ENV', 'production');

      const result = await service.createInvitationsBulk(
        { ...managerCtx, activeOrgId: 'uni-1' },
        invitations,
      );

      expect(result.success).toBe(true);
      const results = 'data' in result ? result.data : [];
      // The DB returned the rows in a different order: mapping must follow the
      // request order, not the insert response order.
      expect(results.map((r) => r.data.invitationId)).toEqual(['inv-1', 'inv-2']);
      // Per-row attribution: each address gets the link for its own token.
      expect(results[0]?.data.inviteLink).toBe('http://localhost:3000/join?token=token-1');
      expect(results[1]?.data.inviteLink).toBe('http://localhost:3000/join?token=token-2');
      // The bare code is returned alongside the link, so it can be copied too.
      expect(results[0]?.data.inviteCode).toBe('token-1');
      expect(results[1]?.data.inviteCode).toBe('token-2');
      // MGR-INV-02: every result names the address it belongs to, in input order.
      expect(results.map((r) => r.email)).toEqual(['john@example.com', 'jane@example.com']);

      // One role pre-flight query, scoped to the resolved org.
      expect(rolesQb.eq).toHaveBeenCalledWith('organization_id', 'uni-1');
      expect(rolesQb.in).toHaveBeenCalledWith('id', [memberRole, adminRole]);

      // One multi-row INSERT: same expires_at for all rows.
      expect(insertQb.insert).toHaveBeenCalledTimes(1);
      const rows = insertedRows(insertQb.insert);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        email: 'john@example.com',
        target_org_role_id: memberRole,
        organization_id: 'uni-1',
        inviter_id: 'test-user-id',
      });
      expect(rows[0]?.expires_at).toBe(rows[1]?.expires_at);

      // #1877: every row carries its own persona, from its own role.
      expect(rows.map((row) => row.target_account_type)).toEqual(['student', 'educator']);

      vi.unstubAllEnvs();
    });

    it('keeps a row’s explicit persona over its role default', async () => {
      // The inviter's choice outranks the role signal: `admin` derives
      // `educator`, and this row asks for `manager`.
      const { insertQb } = bulkBuilders({
        created: [{ id: 'inv-1', token: 'token-1', email: 'john@example.com' }],
      });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk({ ...managerCtx, activeOrgId: 'uni-1' }, [
        { email: 'john@example.com', targetOrgRoleId: adminRole, targetAccountType: 'manager' },
      ]);

      expect(result.success).toBe(true);
      expect(insertedRows(insertQb.insert)[0]?.target_account_type).toBe('manager');

      vi.unstubAllEnvs();
    });

    // ADR-0016 §4.5 / #1877: all-or-nothing, like a bad role — a row whose role
    // names no persona refuses the whole batch before anything is written.
    it('refuses a batch row whose role resolves no persona', async () => {
      const { insertQb } = bulkBuilders({ roles: [{ id: memberRole, name: 'assistant' }] });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk({ ...managerCtx, activeOrgId: 'uni-1' }, [
        { email: 'john@example.com', targetOrgRoleId: memberRole },
      ]);

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details?.[0]?.path).toEqual(['invitations', 0, 'targetAccountType']);
      }
      expect(insertQb.insert).not.toHaveBeenCalled();

      vi.unstubAllEnvs();
    });

    it('refuses a batch row whose role name collides with an Object.prototype key', async () => {
      const { insertQb } = bulkBuilders({ roles: [{ id: memberRole, name: 'constructor' }] });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk({ ...managerCtx, activeOrgId: 'uni-1' }, [
        { email: 'john@example.com', targetOrgRoleId: memberRole },
      ]);

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      if (!result.success) {
        expect(result.details?.[0]?.path).toEqual(['invitations', 0, 'targetAccountType']);
      }
      expect(insertQb.insert).not.toHaveBeenCalled();
      expect(mock.from).not.toHaveBeenCalledWith('invitations');

      vi.unstubAllEnvs();
    });

    it('accepts a batch row for a prototype-key role name with an explicit type', async () => {
      const { insertQb } = bulkBuilders({
        roles: [{ id: memberRole, name: 'constructor' }],
        created: [{ id: 'inv-1', token: 'token-1', email: 'john@example.com' }],
      });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk({ ...managerCtx, activeOrgId: 'uni-1' }, [
        {
          email: 'john@example.com',
          targetOrgRoleId: memberRole,
          targetAccountType: 'educator',
        },
      ]);

      expect(result.success).toBe(true);
      expect(insertedRows(insertQb.insert)[0]?.target_account_type).toBe('educator');

      vi.unstubAllEnvs();
    });

    it('labels duplicate addresses individually instead of collapsing them', async () => {
      bulkBuilders({
        created: [
          { id: 'inv-3', token: 'token-3', email: 'john@example.com' },
          { id: 'inv-1', token: 'token-1', email: 'john@example.com' },
          { id: 'inv-2', token: 'token-2', email: 'jane@example.com' },
        ],
      });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk({ ...managerCtx, activeOrgId: 'uni-1' }, [
        johnInvitation,
        janeInvitation,
        johnInvitation,
      ]);

      expect(result.success).toBe(true);
      const results = 'data' in result ? result.data : [];
      expect(results.map((r) => r.email)).toEqual([
        'john@example.com',
        'jane@example.com',
        'john@example.com',
      ]);
      // Still one distinct invitation (and link) per submitted row.
      expect(new Set(results.map((r) => r.data.invitationId)).size).toBe(3);

      vi.unstubAllEnvs();
    });

    it('returns UNPROCESSABLE_ENTITY naming an unknown/foreign role and writes nothing', async () => {
      const { insertQb } = bulkBuilders({ roles: [{ id: memberRole }] });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk(
        { ...managerCtx, activeOrgId: 'uni-1' },
        invitations,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result).toHaveProperty('details', [
        expect.objectContaining({
          message: 'VALIDATION_INVALID_ROLE',
          path: ['invitations', 1, 'targetOrgRoleId'],
        }),
      ]);
      expect(insertQb.insert).not.toHaveBeenCalled();
      expect(mock.from).not.toHaveBeenCalledWith('invitations');

      vi.unstubAllEnvs();
    });

    // #189: every distinct granted role is checked before the write; one
    // un-grantable role rejects the whole batch (all-or-nothing, like the 422).
    it('returns FORBIDDEN and writes nothing when the caller may not grant a target role (#189)', async () => {
      const { insertQb } = bulkBuilders();
      mock.rpc.mockImplementation((_fn: string, args: { p_role_id: string }) => ({
        data: args.p_role_id === memberRole,
        error: null,
      }));

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk(
        { ...managerCtx, activeOrgId: 'uni-1' },
        invitations,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(insertQb.insert).not.toHaveBeenCalled();
      expect(mock.rpc).toHaveBeenCalledTimes(2);
      expect(mock.rpc).toHaveBeenNthCalledWith(1, 'can_assign_org_role', {
        p_actor: 'test-user-id',
        p_role_id: memberRole,
      });
      expect(mock.rpc).toHaveBeenNthCalledWith(2, 'can_assign_org_role', {
        p_actor: 'test-user-id',
        p_role_id: adminRole,
      });

      vi.unstubAllEnvs();
    });

    it('checks each distinct target role only once (#189)', async () => {
      bulkBuilders({
        created: [
          { id: 'inv-1', token: 'token-1', email: 'john@example.com' },
          { id: 'inv-2', token: 'token-2', email: 'jane@example.com' },
          { id: 'inv-3', token: 'token-3', email: 'john@example.com' },
        ],
      });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk({ ...managerCtx, activeOrgId: 'uni-1' }, [
        johnInvitation,
        janeInvitation,
        johnInvitation,
      ]);

      expect(result.success).toBe(true);
      expect(mock.rpc).toHaveBeenCalledTimes(2);

      vi.unstubAllEnvs();
    });

    it('returns UNPROCESSABLE_ENTITY when entries point at different organizations', async () => {
      mock.from.mockReturnValueOnce(qb({ organization_id: 'uni-1' }));

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk({ ...managerCtx, activeOrgId: 'uni-1' }, [
        { ...johnInvitation, organizationId: 'uni-1' },
        { ...janeInvitation, organizationId: 'uni-2' },
      ]);

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result).toHaveProperty('details', [
        expect.objectContaining({
          message: 'VALIDATION_INVALID_INPUT',
          path: ['invitations', 1, 'organizationId'],
        }),
      ]);
      // Stopped at the tenant boundary: no role lookup, no insert.
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(mock.from).not.toHaveBeenCalledWith('org_roles');
      expect(mock.from).not.toHaveBeenCalledWith('invitations');

      vi.unstubAllEnvs();
    });

    it('refuses a bulk entry that carries a class target and writes nothing', async () => {
      // Bulk is the org-invitation surface: the batch's authority is one
      // `org.invitation.manage` check, so an entry may not name a group.
      mock.from.mockReturnValueOnce(qb({ organization_id: 'uni-1' }));

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk({ ...managerCtx, activeOrgId: 'uni-1' }, [
        {
          email: 'john@example.com',
          targetOrgRoleId: memberRole,
          groupId: 'group-1',
          groupRole: 'member',
        },
      ]);

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(result).toHaveProperty('details', [
        expect.objectContaining({ path: ['invitations', 0, 'groupId'] }),
      ]);
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(mock.from).not.toHaveBeenCalledWith('invitations');

      vi.unstubAllEnvs();
    });

    it('returns FORBIDDEN when the caller is not a member of the target org', async () => {
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.createInvitationsBulk(
        { ...managerCtx, activeOrgId: 'org-foreign' },
        invitations,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(mock.from).not.toHaveBeenCalledWith('invitations');
    });

    it('returns INTERNAL_SERVER when SITE_URL is missing and writes nothing', async () => {
      bulkBuilders();

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', '');

      const result = await service.createInvitationsBulk(
        { ...managerCtx, activeOrgId: 'uni-1' },
        invitations,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      expect(mock.from).not.toHaveBeenCalledWith('invitations');

      vi.unstubAllEnvs();
    });

    it('returns INTERNAL_SERVER when the single insert fails', async () => {
      bulkBuilders({ created: null, insertError: { message: 'DB error' } });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk(
        { ...managerCtx, activeOrgId: 'uni-1' },
        invitations,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');

      vi.unstubAllEnvs();
    });

    // A role policy denial fails the whole statement, so nothing is written.
    it('returns FORBIDDEN when RLS denies the batch insert', async () => {
      bulkBuilders({ created: null, insertError: { message: 'denied', code: '42501' } });

      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');

      const result = await service.createInvitationsBulk(
        { ...managerCtx, activeOrgId: 'uni-1' },
        invitations,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');

      vi.unstubAllEnvs();
    });
  });

  describe('listInvitations', () => {
    it('returns FORBIDDEN when the active org is not a membership', async () => {
      mock.from.mockReturnValueOnce(qb(null));

      const result = await service.listInvitations({
        ...managerCtx,
        activeOrgId: 'org-foreign',
        orgRoleId: null,
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(mock.from).not.toHaveBeenCalledWith('invitations');
    });

    it('returns FORBIDDEN without querying when there is no active org', async () => {
      const result = await service.listInvitations(managerCtx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('lists only the verified active organization', async () => {
      mock.from.mockReturnValueOnce(qb({ organization_id: 'org-a' }));
      const list = qb([]);
      mock.from.mockReturnValueOnce(list);

      const result = await service.listInvitations({ ...managerCtx, activeOrgId: 'org-a' });

      expect(result.success).toBe(true);
      expect(list.eq).toHaveBeenCalledWith('organization_id', 'org-a');
    });

    it('sends each row the server deadline for its renewal', async () => {
      mock.from.mockReturnValueOnce(qb({ organization_id: 'org-a' }));
      mock.from.mockReturnValueOnce(
        qb([
          {
            id: 'inv-1',
            email: 'ola@example.com',
            target_org_role_id: 'role-1',
            is_accepted: false,
            // Sent 2026-10-24T00:00Z: the cooldown opens ten minutes later.
            expires_at: '2026-10-31T00:00:00.000Z',
            created_at: '2026-10-24T00:00:00.000Z',
            org_roles: { name: 'Member' },
          },
        ]),
      );

      const result = await service.listInvitations({ ...managerCtx, activeOrgId: 'org-a' });

      expect(result).toMatchObject({
        data: [{ id: 'inv-1', renewableAt: '2026-10-24T00:10:00.000Z' }],
      });
    });
  });

  describe('getInvitationByToken', () => {
    beforeEach(() => {
      mock.rpc.mockResolvedValue({ data: true, error: null });
    });

    it('returns invitation when found and valid', async () => {
      mock.from.mockReturnValueOnce(qb(inviteRow()));

      const result = await service.getInvitationByToken('valid-token');

      expect(result.success).toBe(true);
      expect(result).toHaveProperty('data.email', 'john@example.com');
      // The inviter identity is never exposed to the public preview.
      expect(result).not.toHaveProperty('data.inviterId');
      expect(mock.rpc).toHaveBeenCalledWith('can_assign_org_role', {
        p_actor: 'manager-1',
        p_role_id: 'role-member',
      });
    });

    // #317: „Kopiuj link” copies a URL, but this field asks for the 32-hex code.
    // The preview must look up the code inside the link, never the URL itself.
    it('extracts the bare code from the pasted „Kopiuj link” URL', async () => {
      const code = 'c8a0b04e7082116c09a28ce717f83d5f';
      const query = qb(inviteRow());
      mock.from.mockReturnValueOnce(query);

      const result = await service.getInvitationByToken(
        `  http://localhost:3012/join?token=${code.toUpperCase()}  `,
      );

      expect(result.success).toBe(true);
      // Uppercase hex is folded to the lowercase column value.
      expect(query.eq).toHaveBeenCalledWith('token', code);
      expect(query.eq).not.toHaveBeenCalledWith('token', expect.stringContaining('http'));
    });

    it('returns NOT_FOUND without querying for a link that carries no token', async () => {
      const result = await service.getInvitationByToken('http://localhost:3012/join');

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('returns NOT_FOUND without querying for an empty token', async () => {
      const result = await service.getInvitationByToken('   ');

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).not.toHaveBeenCalled();
    });

    // #236: the public preview is unauthenticated, so the request-scoped client
    // would run as `anon` and PostgREST rejects `public.invitations` with 42501.
    // The preview must resolve on the service-role client only.
    it('resolves the public preview on the admin client, never the request client (#236)', async () => {
      const requestClient = vi.fn(() => {
        throw new Error('request-scoped client must not be used for a public preview');
      });
      const admin = mockSupabaseClient();
      admin.from.mockReturnValue(qb(inviteRow()));
      admin.rpc.mockResolvedValue({ data: true, error: null });
      service = new InvitationService(requestClient, () => admin);

      const result = await service.getInvitationByToken('public-token');

      expect(result.success).toBe(true);
      expect(result).toHaveProperty('data.email', 'john@example.com');
      expect(requestClient).not.toHaveBeenCalled();
      expect(admin.from).toHaveBeenCalledWith('invitations');
      expect(admin.rpc).toHaveBeenCalledWith('can_assign_org_role', {
        p_actor: 'manager-1',
        p_role_id: 'role-member',
      });
    });

    it('returns NOT_FOUND when token does not exist', async () => {
      mock.from.mockReturnValueOnce(qb(null, null));

      const result = await service.getInvitationByToken('invalid');

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('returns GONE when token is expired', async () => {
      mock.from.mockReturnValueOnce(
        qb(inviteRow({ expires_at: new Date(Date.now() - 86400000).toISOString() })),
      );

      const result = await service.getInvitationByToken('expired');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
    });

    it('returns GONE when the invitation was already accepted (B6)', async () => {
      mock.from.mockReturnValueOnce(qb(inviteRow({ is_accepted: true })));

      const result = await service.getInvitationByToken('used');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('returns GONE when the target role belongs to another organization', async () => {
      mock.from.mockReturnValueOnce(
        qb(inviteRow({ org_roles: { name: 'Member', organization_id: 'other-org' } })),
      );

      const result = await service.getInvitationByToken('foreign-role');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
    });

    it('returns GONE when the inviter may no longer assign the role', async () => {
      mock.from.mockReturnValueOnce(qb(inviteRow()));
      mock.rpc.mockResolvedValue({ data: false, error: null });

      const result = await service.getInvitationByToken('demoted-inviter');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
    });

    it('exposes the group name/role for a class invite and re-checks group.invite on the inviter', async () => {
      mock.from.mockReturnValueOnce(
        qb(
          inviteRow({
            group_id: 'group-1',
            target_group_role: 'member',
            groups: { name: 'Class 1A', organization_id: 'uni-1' },
          }),
        ),
      );

      const result = await service.getInvitationByToken('class-token');

      expect(result.success).toBe(true);
      expect(result).toMatchObject({
        data: {
          groupId: 'group-1',
          groupName: 'Class 1A',
          groupRole: 'member',
        },
      });
      // A class invite's authority is group.invite on its group, re-checked
      // with the actor-parameterized helper — not the org-role grant.
      expect(mock.rpc).toHaveBeenCalledWith('has_group_permission', {
        p_actor: 'manager-1',
        p_group_id: 'group-1',
        p_permission: 'group.invite',
      });
      expect(mock.rpc).not.toHaveBeenCalledWith('can_assign_org_role', expect.anything());
    });

    it('returns GONE for a class invite whose group belongs to another organization', async () => {
      mock.from.mockReturnValueOnce(
        qb(
          inviteRow({
            group_id: 'group-x',
            target_group_role: 'member',
            groups: { name: 'Foreign class', organization_id: 'other-org' },
          }),
        ),
      );

      const result = await service.getInvitationByToken('foreign-group');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
      expect(mock.rpc).not.toHaveBeenCalled();
    });
  });

  describe('targetAccountTypeForToken', () => {
    // ADR-0016 §4.5 (#1877): an untyped caller joining from an invitation is
    // typed from the row, so the setup packet asks the row for its persona
    // instead of trusting a request body.
    beforeEach(() => {
      mock.rpc.mockResolvedValue({ data: true, error: null });
    });

    it('answers the persona the invitation carries', async () => {
      mock.from.mockReturnValueOnce(qb(inviteRow({ target_account_type: 'educator' })));

      const result = await service.targetAccountTypeForToken('valid-token');

      expect(result).toEqual({ success: true, data: 'educator' });
    });

    it('answers null for a class invitation, which never types an account', async () => {
      mock.from.mockReturnValueOnce(
        qb(
          inviteRow({
            target_account_type: null,
            group_id: 'group-1',
            target_group_role: 'member',
            groups: { name: 'Class 1A', organization_id: 'uni-1' },
          }),
        ),
      );

      const result = await service.targetAccountTypeForToken('class-token');

      expect(result).toEqual({ success: true, data: null });
    });

    it('answers GONE for a spent token, the same code the accept uses', async () => {
      mock.from.mockReturnValueOnce(qb(inviteRow({ is_accepted: true })));

      const result = await service.targetAccountTypeForToken('spent-token');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
    });

    it('answers NOT_FOUND without querying a value that carries no token', async () => {
      const result = await service.targetAccountTypeForToken('http://localhost:3012/join');

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('answers GONE when the inviter may no longer assign the role', async () => {
      mock.from.mockReturnValueOnce(qb(inviteRow()));
      mock.rpc.mockResolvedValue({ data: false, error: null });

      const result = await service.targetAccountTypeForToken('demoted-inviter');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
    });
  });

  describe('acceptInvitation', () => {
    const invitation = inviteRow({
      email: 'new@example.com',
      organization_id: 'org-1',
      target_org_role_id: 'role-member',
      organizations: { name: 'Test Org' },
      org_roles: { name: 'member', organization_id: 'org-1' },
    });
    const joiningCtx: RequestContext = { ...managerCtx, userId: 'joining-user' };

    it('runs the whole accept flow on the admin client, not the joining user (#191)', async () => {
      const admin = adminClient();
      admin.from
        .mockReturnValueOnce(qb(invitation)) // invitation token lookup
        .mockReturnValueOnce(countQb(5)); // seat count
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );
      vi.mocked(limitsResolver.checkOrgLimit).mockRejectedValueOnce(
        new AppError('USAGE_LIMIT_EXCEEDED'),
      );

      await expect(service.acceptInvitation(joiningCtx, 'tok')).rejects.toThrow();

      expect(admin.from).toHaveBeenNthCalledWith(1, 'invitations');
      expect(admin.from).toHaveBeenNthCalledWith(2, 'org_members');
      expect(limitsResolver.checkOrgLimit).toHaveBeenCalledWith(
        'org-1',
        'max_students',
        5,
        1,
        admin.client,
      );
      // The accepting user is not a member yet: RLS would hide every row, so the
      // user-session client must not be touched at all.
      expect(mock.from).not.toHaveBeenCalled();
      // A full org must not burn the token: the claim is never attempted.
      expect(admin.from).toHaveBeenCalledTimes(2);
    });

    it('claims the token, the membership and the default group in one RPC call (#1067)', async () => {
      const admin = adminClient();
      acceptRpc(admin);
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );
      admin.from.mockReturnValueOnce(qb(invitation)).mockReturnValueOnce(countQb(2));

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result).toEqual({
        success: true,
        data: { id: 'org-1', name: 'Test Org', orgRoleId: 'role-member' },
      });
      expect(limitsResolver.checkOrgLimit).toHaveBeenCalledWith(
        'org-1',
        'max_students',
        2,
        1,
        admin.client,
      );
      // The claim, the membership and the default group all live inside the
      // function, so a failure at any step rolls the token back (#1067). A
      // separate UPDATE/INSERT here would reintroduce the half-applied accept.
      expect(admin.rpc).toHaveBeenCalledWith('accept_org_invitation', {
        p_token: 'tok',
        p_user_id: 'joining-user',
      });
      expect(admin.from.mock.calls.map(([table]) => table)).toEqual(['invitations', 'org_members']);
    });

    it('tells the inviter that the invitation was accepted (#664)', async () => {
      const admin = adminClient();
      acceptRpc(admin);
      const notifier = fakeNotifier();
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
        () => null,
        notifier,
      );
      admin.from.mockReturnValueOnce(qb(invitation)).mockReturnValueOnce(countQb(2));

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(true);
      expect(notifier.invitationAccepted).toHaveBeenCalledOnce();
      expect(notifier.invitationAccepted).toHaveBeenCalledWith({
        inviterId: 'manager-1',
        memberId: 'joining-user',
        organizationId: 'org-1',
      });
    });

    it('does not notify anybody when the accept is refused (full organization)', async () => {
      const admin = adminClient();
      const notifier = fakeNotifier();
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
        () => null,
        notifier,
      );
      admin.from.mockReturnValueOnce(qb(invitation)).mockReturnValueOnce(countQb(5));
      vi.mocked(limitsResolver.checkOrgLimit).mockRejectedValueOnce(
        new AppError('USAGE_LIMIT_EXCEEDED'),
      );

      await expect(service.acceptInvitation(joiningCtx, 'tok')).rejects.toThrow();

      expect(notifier.invitationAccepted).not.toHaveBeenCalled();
    });

    it('accepts by user id for the activation callback (#311)', async () => {
      // Same flow as `acceptInvitation`, but addressed by user id: the callback
      // has a verified Supabase user and no withAuth() RequestContext.
      const admin = adminClient();
      acceptRpc(admin);
      const count = countQb(1);
      admin.from.mockReturnValueOnce(qb(invitation)).mockReturnValueOnce(count);
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );

      const result = await service.acceptInvitationForUser('joining-user', 'tok');

      expect(result).toEqual({
        success: true,
        data: { id: 'org-1', name: 'Test Org', orgRoleId: 'role-member' },
      });
      // The invitee (not the inviter, not the caller's ctx) is the member-insert
      // subject and is excluded from the seat count.
      expect(count.neq).toHaveBeenCalledWith('user_id', 'joining-user');
      expect(limitsResolver.checkOrgLimit).toHaveBeenCalledWith(
        'org-1',
        'max_students',
        1,
        1,
        admin.client,
      );
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('returns a DB failure when the member count cannot be read', async () => {
      const admin = adminClient();
      admin.from
        .mockReturnValueOnce(qb(invitation))
        .mockReturnValueOnce(countQb(null, { message: 'boom', code: 'XX000' }));
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      expect(limitsResolver.checkOrgLimit).not.toHaveBeenCalled();
    });

    it('re-accepting as an existing member does not consume a second seat (#182)', async () => {
      // Org is full with the caller already inside: 4 other members + the caller = 5/5.
      const admin = adminClient();
      acceptRpc(admin);
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );
      admin.from.mockReturnValueOnce(qb(invitation)).mockReturnValueOnce(countQb(4));

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(true);
      expect(limitsResolver.checkOrgLimit).toHaveBeenCalledWith(
        'org-1',
        'max_students',
        4,
        1,
        admin.client,
      );
      // The ON CONFLICT upsert that makes a re-accept idempotent lives in the
      // function; the service must not add a second write path for it.
      expect(admin.rpc).toHaveBeenCalledWith('accept_org_invitation', {
        p_token: 'tok',
        p_user_id: 'joining-user',
      });
      expect(admin.from.mock.calls.map(([table]) => table)).toEqual(['invitations', 'org_members']);
    });

    it('refuses to accept when the inviter may no longer assign the role (B1)', async () => {
      const admin = adminClient();
      admin.rpc.mockResolvedValue({ data: false, error: null });
      admin.from.mockReturnValueOnce(qb(invitation));
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
      expect(admin.rpc).toHaveBeenCalledWith('can_assign_org_role', {
        p_actor: 'manager-1',
        p_role_id: 'role-member',
      });
      // No seat count, no membership upsert: the token did nothing.
      expect(admin.from).toHaveBeenCalledTimes(1);
      expect(limitsResolver.checkOrgLimit).not.toHaveBeenCalled();
    });

    it('re-checks group.invite (not the org-role grant) for a class invite on accept', async () => {
      const classInvite = inviteRow({
        email: 'member@example.com',
        organization_id: 'org-1',
        target_org_role_id: 'role-member',
        group_id: 'group-1',
        target_group_role: 'member',
        groups: { name: 'Class 1A', organization_id: 'org-1' },
        organizations: { name: 'Test Org' },
        org_roles: { name: 'member', organization_id: 'org-1' },
      });
      const admin = adminClient();
      acceptRpc(admin);
      admin.rpc.mockImplementation((fn: string, args?: Record<string, unknown>) =>
        Promise.resolve(
          fn === 'accept_org_invitation'
            ? { data: [acceptedRow], error: null }
            : fn === 'has_group_permission'
              ? { data: args?.p_group_id === 'group-1', error: null }
              : { data: true, error: null },
        ),
      );
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );
      admin.from.mockReturnValueOnce(qb(classInvite)).mockReturnValueOnce(countQb(2));

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(true);
      expect(admin.rpc).toHaveBeenCalledWith('has_group_permission', {
        p_actor: 'manager-1',
        p_group_id: 'group-1',
        p_permission: 'group.invite',
      });
      expect(admin.rpc).not.toHaveBeenCalledWith('can_assign_org_role', expect.anything());
      expect(admin.rpc).toHaveBeenCalledWith('accept_org_invitation', {
        p_token: 'tok',
        p_user_id: 'joining-user',
      });
    });

    it('refuses a class invite whose inviter lost group.invite (GONE, token untouched)', async () => {
      const classInvite = inviteRow({
        organization_id: 'org-1',
        group_id: 'group-1',
        target_group_role: 'member',
        groups: { name: 'Class 1A', organization_id: 'org-1' },
        org_roles: { name: 'member', organization_id: 'org-1' },
      });
      const admin = adminClient();
      admin.rpc.mockResolvedValue({ data: false, error: null });
      admin.from.mockReturnValueOnce(qb(classInvite));
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
      expect(admin.rpc).toHaveBeenCalledWith('has_group_permission', {
        p_actor: 'manager-1',
        p_group_id: 'group-1',
        p_permission: 'group.invite',
      });
      expect(admin.rpc).not.toHaveBeenCalledWith('accept_org_invitation', expect.anything());
      expect(admin.from).toHaveBeenCalledTimes(1);
    });

    it('treats an authority-RPC error as an invalid invitation (GONE)', async () => {
      const admin = adminClient();
      admin.rpc.mockResolvedValue({ data: null, error: { message: 'boom', code: 'XX000' } });
      admin.from.mockReturnValueOnce(qb(invitation));
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
      expect(admin.from).toHaveBeenCalledTimes(1);
    });

    it('rejects an already-accepted token and never reaches the accept RPC (B6)', async () => {
      const admin = adminClient();
      admin.from.mockReturnValueOnce(qb(inviteRow({ ...invitation, is_accepted: true })));
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
      expect(admin.from).toHaveBeenCalledTimes(1);
      expect(admin.rpc).not.toHaveBeenCalledWith('accept_org_invitation', expect.anything());
      expect(limitsResolver.checkOrgLimit).not.toHaveBeenCalled();
    });

    it('rejects an invitation whose target role belongs to another organization', async () => {
      const admin = adminClient();
      admin.from.mockReturnValueOnce(
        qb(inviteRow({ ...invitation, org_roles: { name: 'admin', organization_id: 'org-2' } })),
      );
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
      expect(admin.from).toHaveBeenCalledTimes(1);
    });

    it('leaves the token to the function and never claims it with a separate write', async () => {
      const admin = adminClient();
      acceptRpc(admin);
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );
      const lookupQb = qb(invitation);
      admin.from.mockReturnValueOnce(lookupQb).mockReturnValueOnce(countQb(2));

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(true);
      // The single-use claim is the function's first statement (SELECT … FOR
      // UPDATE + UPDATE inside one transaction), so the token can never be
      // consumed without the membership write committing (#1067). No table
      // other than the invitation lookup and the seat count is touched here.
      expect(lookupQb.update).not.toHaveBeenCalled();
      expect(admin.from.mock.calls.map(([table]) => table)).toEqual(['invitations', 'org_members']);
    });

    // #317: the pasted link must normalise identically for the lookup and the
    // single-use claim, otherwise a valid link previews but fails to join (410).
    it('normalises a pasted invite link for the lookup and the claim', async () => {
      const code = 'c8a0b04e7082116c09a28ce717f83d5f';
      const admin = adminClient();
      acceptRpc(admin);
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );
      const lookupQb = qb(invitation);
      admin.from.mockReturnValueOnce(lookupQb).mockReturnValueOnce(countQb(2));

      const result = await service.acceptInvitation(
        joiningCtx,
        `http://localhost:3012/join?token=${code.toUpperCase()}`,
      );

      expect(result.success).toBe(true);
      expect(lookupQb.eq).toHaveBeenCalledWith('token', code);
      expect(admin.rpc).toHaveBeenCalledWith('accept_org_invitation', {
        p_token: code,
        p_user_id: 'joining-user',
      });
    });

    it('returns NOT_FOUND without touching the DB for a link with no token', async () => {
      const admin = adminClient();
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );

      const result = await service.acceptInvitation(joiningCtx, 'https://example.com/x');

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(admin.from).not.toHaveBeenCalled();
    });

    it('rejects the accept when the token was already claimed concurrently (GONE)', async () => {
      const admin = adminClient();
      // No row comes back: the other request claimed the token first, or it
      // expired between the read and the function call.
      acceptRpc(admin, []);
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
      );
      admin.from.mockReturnValueOnce(qb(invitation)).mockReturnValueOnce(countQb(2));

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(false);
      expect(result.error).toBe('GONE');
      // Nothing was written outside the function, so the loser of the race
      // cannot have touched the membership or the group.
      expect(admin.from.mock.calls.map(([table]) => table)).toEqual(['invitations', 'org_members']);
    });

    it('reports the failure and does not notify when the atomic accept fails (#1067)', async () => {
      const admin = adminClient();
      const notifier = fakeNotifier();
      // The membership FK rejects the write: the whole function (claim
      // included) rolls back, so the token stays usable for a retry.
      acceptRpc(admin, [], { message: 'boom', code: '23514' });
      service = new InvitationService(
        () => Promise.resolve(mock),
        () => admin.client,
        () => null,
        notifier,
      );
      admin.from.mockReturnValueOnce(qb(invitation)).mockReturnValueOnce(countQb(2));

      const result = await service.acceptInvitation(joiningCtx, 'tok');

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
      expect(notifier.invitationAccepted).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('data');
    });
  });

  // MGR-INV-03: an invitation id alone must never authorize a write. The
  // caller has to prove membership of the active org (orgRoleId) and the row
  // must belong to that org.
  describe('deleteInvitation', () => {
    const scopedCtx: RequestContext = {
      ...managerCtx,
      activeOrgId: 'org-a',
      orgRoleId: 'role-a',
    };

    it('returns NOT_FOUND and never deletes an invitation of another organization', async () => {
      const fetch = qb(null);
      mock.from.mockReturnValueOnce(fetch);

      const result = await service.deleteInvitation(scopedCtx, 'foreign-invite');

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(fetch.eq).toHaveBeenCalledWith('id', 'foreign-invite');
      expect(fetch.eq).toHaveBeenCalledWith('organization_id', 'org-a');
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(fetch.delete).not.toHaveBeenCalled();
    });

    it('deletes a pending invitation of the active organization', async () => {
      const fetch = qb({ id: 'invite-1', is_accepted: false });
      const del = qb(null);
      mock.from.mockReturnValueOnce(fetch).mockReturnValueOnce(del);

      const result = await service.deleteInvitation(scopedCtx, 'invite-1');

      expect(result.success).toBe(true);
      expect(del.delete).toHaveBeenCalled();
      expect(del.eq).toHaveBeenCalledWith('id', 'invite-1');
      expect(del.eq).toHaveBeenCalledWith('organization_id', 'org-a');
    });

    it('refuses to delete an accepted invitation', async () => {
      const fetch = qb({ id: 'invite-1', is_accepted: true });
      mock.from.mockReturnValueOnce(fetch);

      const result = await service.deleteInvitation(scopedCtx, 'invite-1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(fetch.delete).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN without querying when there is no active organization', async () => {
      const result = await service.deleteInvitation(
        { ...scopedCtx, activeOrgId: null },
        'invite-1',
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN for a forged active_org_id cookie (no membership row)', async () => {
      // activeOrgId is client-controlled; only orgRoleId proves membership.
      const result = await service.deleteInvitation({ ...scopedCtx, orgRoleId: null }, 'invite-1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).not.toHaveBeenCalled();
    });
  });

  describe('updateInvitation', () => {
    const scopedCtx: RequestContext = {
      ...managerCtx,
      activeOrgId: 'org-a',
      orgRoleId: 'role-a',
    };

    it('returns NOT_FOUND and never updates an invitation of another organization', async () => {
      const fetch = qb(null);
      mock.from.mockReturnValueOnce(fetch);

      const result = await service.updateInvitation(scopedCtx, 'foreign-invite', {
        targetOrgRoleId: 'role-a',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(fetch.eq).toHaveBeenCalledWith('organization_id', 'org-a');
      expect(mock.from).toHaveBeenCalledTimes(1);
      expect(fetch.update).not.toHaveBeenCalled();
    });

    it('rejects a target role that belongs to another organization', async () => {
      const fetch = qb({ id: 'invite-1', is_accepted: false });
      const roleLookup = qb(null);
      mock.from.mockReturnValueOnce(fetch).mockReturnValueOnce(roleLookup);

      const result = await service.updateInvitation(scopedCtx, 'invite-1', {
        targetOrgRoleId: 'foreign-role',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(roleLookup.eq).toHaveBeenCalledWith('id', 'foreign-role');
      expect(roleLookup.eq).toHaveBeenCalledWith('organization_id', 'org-a');
      expect(roleLookup.update).not.toHaveBeenCalled();
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('updates the role of a pending invitation of the active organization', async () => {
      const fetch = qb({ id: 'invite-1', is_accepted: false, group_id: null });
      const roleLookup = qb({ id: 'role-a', name: 'member' });
      const update = qb(null);
      mock.from
        .mockReturnValueOnce(fetch)
        .mockReturnValueOnce(roleLookup)
        .mockReturnValueOnce(update);

      const result = await service.updateInvitation(scopedCtx, 'invite-1', {
        targetOrgRoleId: 'role-a',
      });

      expect(result.success).toBe(true);
      // A role edit re-derives the persona, so the pair cannot disagree.
      expect(update.update).toHaveBeenCalledWith({
        target_org_role_id: 'role-a',
        target_account_type: 'student',
      });
      expect(update.eq).toHaveBeenCalledWith('id', 'invite-1');
      expect(update.eq).toHaveBeenCalledWith('organization_id', 'org-a');
    });

    // ADR-0016 §4.5 / #1877: the type may be edited on its own, and a class
    // invitation may never carry one (its invitee already has a persona).
    it('writes an explicit persona without a role change, and refuses one on a class invite', async () => {
      const fetch = qb({ id: 'invite-1', is_accepted: false, group_id: null });
      const update = qb(null);
      mock.from.mockReturnValueOnce(fetch).mockReturnValueOnce(update);

      const result = await service.updateInvitation(scopedCtx, 'invite-1', {
        targetAccountType: 'manager',
      });

      expect(result.success).toBe(true);
      expect(update.update).toHaveBeenCalledWith({ target_account_type: 'manager' });
      expect(update.update).toHaveBeenCalledTimes(1);

      vi.clearAllMocks();
      const classFetch = qb({ id: 'invite-2', is_accepted: false, group_id: 'group-1' });
      mock.from.mockReturnValueOnce(classFetch);
      const refused = await service.updateInvitation(scopedCtx, 'invite-2', {
        targetAccountType: 'student',
      });

      expect(refused.success).toBe(false);
      expect(refused.error).toBe('UNPROCESSABLE_ENTITY');
      expect(classFetch.update).not.toHaveBeenCalled();
    });

    it('keeps an explicit persona when a role edit names one too', async () => {
      // A role edit re-derives the persona (member → student); the caller's own
      // choice outranks that derivation.
      const fetch = qb({ id: 'invite-1', is_accepted: false, group_id: null });
      const roleLookup = qb({ id: 'role-member', name: 'member' });
      const update = qb(null);
      mock.from
        .mockReturnValueOnce(fetch)
        .mockReturnValueOnce(roleLookup)
        .mockReturnValueOnce(update);

      const result = await service.updateInvitation(scopedCtx, 'invite-1', {
        targetOrgRoleId: 'role-member',
        targetAccountType: 'manager',
      });

      expect(result.success).toBe(true);
      expect(update.update).toHaveBeenCalledWith({
        target_org_role_id: 'role-member',
        target_account_type: 'manager',
      });
    });

    it('does nothing when there is no field to update', async () => {
      const fetch = qb({ id: 'invite-1', is_accepted: false });
      mock.from.mockReturnValueOnce(fetch);

      const result = await service.updateInvitation(scopedCtx, 'invite-1', {});

      expect(result.success).toBe(true);
      expect(fetch.update).not.toHaveBeenCalled();
      expect(mock.from).toHaveBeenCalledTimes(1);
    });

    it('refuses to update an accepted invitation', async () => {
      const fetch = qb({ id: 'invite-1', is_accepted: true });
      mock.from.mockReturnValueOnce(fetch);

      const result = await service.updateInvitation(scopedCtx, 'invite-1', {
        targetOrgRoleId: 'role-a',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
      expect(fetch.update).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN when there is no active organization or membership', async () => {
      const noOrg = await service.updateInvitation(
        { ...scopedCtx, activeOrgId: null },
        'invite-1',
        { targetOrgRoleId: 'role-a' },
      );
      const forgedCookie = await service.updateInvitation(
        { ...scopedCtx, orgRoleId: null },
        'invite-1',
        { targetOrgRoleId: 'role-a' },
      );

      expect(noOrg.success).toBe(false);
      expect(noOrg.error).toBe('FORBIDDEN');
      expect(forgedCookie.success).toBe(false);
      expect(forgedCookie.error).toBe('FORBIDDEN');
      expect(mock.from).not.toHaveBeenCalled();
    });
  });
});
