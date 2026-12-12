import { AccountType, type RequestContext } from '@studiq/authz';
import { error as logError, log, warn } from '@studiq/server/lib/log';
import type { Mailer } from '@studiq/server/lib/mailer/mailer';
import {
  INVITE_MAIL_LIMIT_PER_HOUR,
  InvitationService,
} from '@studiq/server/services/invitation.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';
import { firstCall } from '#test/mocks/recorded';

vi.mock('@studiq/server/services/limits', () => ({
  limitsResolver: {
    checkLimit: vi.fn().mockResolvedValue(undefined),
    checkOrgLimit: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('@studiq/server/lib/log', () => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn() }));

// #604: e-mail is best effort on top of the copyable link. These tests pin the contract:
// the message carries the exact link the API returns, and nothing about delivery can
// change the row, the link or the response.

type DbError = { message?: string; code?: string };
type QueryResult<T> = { data: T | null; error: DbError | null };

interface FakeQueryBuilder<T> {
  select: Mock;
  insert: Mock;
  eq: Mock;
  in: Mock;
  order: Mock;
  limit: Mock;
  single: Mock;
  maybeSingle: Mock;
  then: Promise<QueryResult<T>>['then'];
  catch: Promise<QueryResult<T>>['catch'];
  finally: Promise<QueryResult<T>>['finally'];
}

function qb<T>(data: T, error: DbError | null = null): FakeQueryBuilder<T> {
  const result: QueryResult<T> = { data: data ?? null, error };
  const promise = Promise.resolve(result);
  const b: FakeQueryBuilder<T> = {
    select: vi.fn(),
    insert: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    single: vi.fn().mockResolvedValue(result),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  for (const method of [b.select, b.insert, b.eq, b.in, b.order, b.limit]) {
    method.mockImplementation(() => b);
  }
  return b;
}

const SITE = 'https://studiq.test';
const TOKEN = '0123456789abcdef0123456789abcdef';

function ctxFor(org: string): RequestContext {
  return {
    userId: 'manager-1',
    accountType: AccountType.MANAGER,
    traceId: 'trace-1',
    url: '',
    method: 'POST',
    activeOrgId: org,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };
}

describe('InvitationService e-mail delivery', () => {
  let request: { from: ReturnType<typeof vi.fn> };
  let admin: { from: ReturnType<typeof vi.fn>; rpc: ReturnType<typeof vi.fn> };
  let sendInvitation: Mock<Mailer['sendInvitation']>;
  let mailer: Mailer;
  let getMailer: Mock<() => Mailer | null>;
  let service: InvitationService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', SITE);

    request = { from: vi.fn() };
    admin = {
      rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
      from: vi.fn((table: string) =>
        table === 'organizations'
          ? qb({ name: 'WSB Merito' })
          : qb(table === 'profiles' ? { full_name: 'Jan Kowalski' } : null),
      ),
    };
    sendInvitation = vi.fn<Mailer['sendInvitation']>().mockResolvedValue(undefined);
    mailer = { sendInvitation };
    getMailer = vi.fn(() => mailer);
    service = new InvitationService(
      () => Promise.resolve(asSupabaseClient(request)),
      () => asSupabaseClient(admin),
      getMailer,
    );
  });

  function singleInsert(org: string) {
    request.from
      .mockReturnValueOnce(qb({ organization_id: org }))
      .mockReturnValueOnce(qb({ id: 'member', name: 'member' }))
      .mockReturnValueOnce(qb({ id: 'inv-1', token: TOKEN }));
  }

  function bulkInsert(org: string, rows: Array<{ id: string; token: string; email: string }>) {
    request.from
      .mockReturnValueOnce(qb({ organization_id: org }))
      .mockReturnValueOnce(qb([{ id: 'member', name: 'member' }]))
      .mockReturnValueOnce(qb(rows));
  }

  it('mails the same link the API returns, in the requested language', async () => {
    singleInsert('org-a');

    const result = await service.createInvitation(ctxFor('org-a'), {
      email: 'ola@example.com',
      targetOrgRoleId: 'member',
      locale: 'en',
    });

    expect(result.success && result.data.inviteLink).toBe(`${SITE}/join?token=${TOKEN}`);
    expect(sendInvitation).toHaveBeenCalledOnce();
    const mail = firstCall(sendInvitation)[0];
    expect(mail).toMatchObject({
      to: 'ola@example.com',
      orgName: 'WSB Merito',
      inviterName: 'Jan Kowalski',
      joinUrl: `${SITE}/join?token=${TOKEN}`,
      locale: 'en',
    });
    expect(mail.expiresAt).toBeInstanceOf(Date);
  });

  it('defaults to Polish when no language is given', async () => {
    singleInsert('org-b');
    await service.createInvitation(ctxFor('org-b'), {
      email: 'ola@example.com',
      targetOrgRoleId: 'member',
    });
    expect(firstCall(sendInvitation)[0].locale).toBe('pl');
  });

  it('keeps the invitation and its link when the provider fails, and logs no address', async () => {
    singleInsert('org-c');
    sendInvitation.mockRejectedValue(
      Object.assign(new Error('550 Recipient rejected: ola@example.com'), { code: 'EENVELOPE' }),
    );

    const result = await service.createInvitation(ctxFor('org-c'), {
      email: 'ola@example.com',
      targetOrgRoleId: 'member',
    });

    expect(result.success && result.data.inviteLink).toBe(`${SITE}/join?token=${TOKEN}`);
    expect(logError).toHaveBeenCalledWith(
      'invitation.mail_failed',
      expect.objectContaining({
        traceId: 'trace-1',
        invitationId: 'inv-1',
        errorCode: 'EENVELOPE',
      }),
    );
    expect(JSON.stringify(vi.mocked(logError).mock.calls)).not.toContain('ola@example.com');
  });

  it('keeps the invitation when the mail configuration is broken', async () => {
    singleInsert('org-d');
    getMailer.mockImplementation(() => {
      throw new Error('Invalid mail configuration');
    });

    const result = await service.createInvitation(ctxFor('org-d'), {
      email: 'ola@example.com',
      targetOrgRoleId: 'member',
    });

    expect(result.success).toBe(true);
    expect(logError).toHaveBeenCalledWith(
      'invitation.mail_failed',
      expect.objectContaining({ organizationId: 'org-d' }),
    );
  });

  it('does nothing, and reads nothing extra, when no mailer is configured', async () => {
    singleInsert('org-e');
    getMailer.mockReturnValue(null);

    const result = await service.createInvitation(ctxFor('org-e'), {
      email: 'ola@example.com',
      targetOrgRoleId: 'member',
    });

    expect(result.success).toBe(true);
    expect(admin.from).not.toHaveBeenCalled();
    expect(sendInvitation).not.toHaveBeenCalled();
  });

  it('writes one audit line per sent message, without the address or the token', async () => {
    singleInsert('org-f');
    await service.createInvitation(ctxFor('org-f'), {
      email: 'ola@example.com',
      targetOrgRoleId: 'member',
    });

    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('invitation.mail_sent', {
      traceId: 'trace-1',
      organizationId: 'org-f',
      invitationId: 'inv-1',
    });
  });

  it('bulk: one message per row, each in its own language, and a failure does not fail the batch', async () => {
    bulkInsert('org-g', [
      { id: 'i1', token: 'a'.repeat(32), email: 'a@example.com' },
      { id: 'i2', token: 'b'.repeat(32), email: 'b@example.com' },
    ]);
    sendInvitation.mockImplementation((mail: { to: string }) => {
      if (mail.to === 'b@example.com') return Promise.reject(new Error('boom'));
      return Promise.resolve();
    });

    const result = await service.createInvitationsBulk(ctxFor('org-g'), [
      { email: 'a@example.com', targetOrgRoleId: 'member', locale: 'en' },
      { email: 'b@example.com', targetOrgRoleId: 'member' },
    ]);

    expect(result.success && result.data.map((r) => r.data.inviteLink)).toEqual([
      `${SITE}/join?token=${'a'.repeat(32)}`,
      `${SITE}/join?token=${'b'.repeat(32)}`,
    ]);
    expect(sendInvitation).toHaveBeenCalledTimes(2);
    expect(sendInvitation.mock.calls.map(([m]) => [m.to, m.locale, m.joinUrl])).toEqual([
      ['a@example.com', 'en', `${SITE}/join?token=${'a'.repeat(32)}`],
      ['b@example.com', 'pl', `${SITE}/join?token=${'b'.repeat(32)}`],
    ]);
    expect(log).toHaveBeenCalledWith(
      'invitation.mail_sent',
      expect.objectContaining({ invitationId: 'i1' }),
    );
    expect(logError).toHaveBeenCalledWith(
      'invitation.mail_failed',
      expect.objectContaining({ invitationId: 'i2' }),
    );
  });

  it('rate-limits messages per organization but still creates every invitation', async () => {
    const total = INVITE_MAIL_LIMIT_PER_HOUR + 5;
    const rows = Array.from({ length: total }, (_, i) => ({
      id: `i${i}`,
      token: String(i).padStart(32, '0'),
      email: `user${i}@example.com`,
    }));
    bulkInsert('org-h', rows);

    const result = await service.createInvitationsBulk(
      ctxFor('org-h'),
      rows.map((r) => ({ email: r.email, targetOrgRoleId: 'member' })),
    );

    expect(result.success && result.data).toHaveLength(total);
    expect(sendInvitation).toHaveBeenCalledTimes(INVITE_MAIL_LIMIT_PER_HOUR);
    expect(warn).toHaveBeenCalledWith(
      'invitation.mail_rate_limited',
      expect.objectContaining({ organizationId: 'org-h', skipped: 5 }),
    );
  });
});

const pendingRow = (id: string, accepted = false) => ({
  id,
  email: `${id}@studiq.test`,
  token: TOKEN,
  is_accepted: accepted,
  inviter_id: 'manager-1',
  group_id: null,
  target_org_role_id: 'role-1',
});

const expiresAtOf = (send: Mock<Mailer['sendInvitation']>) =>
  firstCall(send)[0].expiresAt.toISOString();

/** `renewable` is what the conditional update of each authorized row returns, in order. */
function renewalSetup(rows: ReturnType<typeof pendingRow>[], renewable: string[][]) {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', SITE);
  const read = qb(rows);
  const writes = renewable.map((ids) => {
    const write = qb(ids.map((id) => ({ id })));
    return Object.assign(write, {
      update: vi.fn(() => write),
      lt: vi.fn<(column: string, value: string) => unknown>(() => write),
    });
  });
  const from = vi.fn().mockReturnValueOnce(read);
  for (const write of writes) from.mockReturnValueOnce(write);
  const admin = {
    rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
    from: vi.fn(() => qb(null)),
  };
  const sendInvitation = vi.fn<Mailer['sendInvitation']>().mockResolvedValue(undefined);
  const service = new InvitationService(
    () => Promise.resolve(asSupabaseClient({ from })),
    () => asSupabaseClient(admin),
    () => ({ sendInvitation }),
  );
  const ctx = { ...ctxFor('org-renew'), orgRoleId: 'role-admin' };
  return { service, ctx, read, writes, sendInvitation, admin, from };
}

describe('InvitationService.renewInvitations (#1322)', () => {
  it('extends only the expiry and mails the link of the same token', async () => {
    const { service, ctx, read, writes, sendInvitation } = renewalSetup([pendingRow('a')], [['a']]);

    const result = await service.renewInvitations(ctx, ['a'], 'en');

    // The row is read from this organisation only, and only for the ids asked for.
    expect(read.eq.mock.calls).toEqual([['organization_id', 'org-renew']]);
    expect(read.in.mock.calls).toEqual([['id', ['a']]]);
    expect(writes[0]!.update.mock.calls).toEqual([[{ expires_at: expiresAtOf(sendInvitation) }]]);
    // The cooldown is part of the write, on the same instant the list reports.
    expect(writes[0]!.eq.mock.calls).toEqual([
      ['id', 'a'],
      ['organization_id', 'org-renew'],
      ['is_accepted', false],
    ]);
    const [cutoffField, cutoff] = firstCall(writes[0]!.lt);
    // A row sent at this moment carries the new expiry, so it must sit just above
    // the cutoff: the write refuses it until the ten-minute cooldown has passed.
    expect(cutoffField).toBe('expires_at');
    expect(new Date(expiresAtOf(sendInvitation)).getTime() - new Date(cutoff).getTime()).toBe(
      10 * 60_000,
    );
    const mail = firstCall(sendInvitation)[0];
    expect(mail.joinUrl).toBe(`${SITE}/join?token=${TOKEN}`);
    const days = (mail.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeCloseTo(7, 2);
    expect(result).toEqual({
      success: true,
      data: { renewed: [{ id: 'a', expiresAt: mail.expiresAt.toISOString() }], skipped: [] },
    });
  });

  it('splits a batch into renewed and skipped rows with their reasons', async () => {
    const { service, ctx, read, sendInvitation } = renewalSetup(
      [pendingRow('fresh'), pendingRow('used', true), pendingRow('old')],
      [[], ['old']],
    );

    const result = await service.renewInvitations(ctx, ['fresh', 'used', 'foreign', 'old']);

    expect(read.in.mock.calls).toEqual([['id', ['fresh', 'used', 'foreign', 'old']]]);
    expect(result).toMatchObject({
      success: true,
      data: {
        renewed: [{ id: 'old' }],
        skipped: [
          { id: 'fresh', reason: 'CONFLICT' },
          { id: 'used', reason: 'FORBIDDEN' },
          { id: 'foreign', reason: 'NOT_FOUND' },
        ],
      },
    });
    expect(sendInvitation).toHaveBeenCalledTimes(1);
  });

  it('does not renew an invitation whose inviter lost the authority', async () => {
    const { service, ctx, admin } = renewalSetup([pendingRow('a')], []);
    admin.rpc.mockResolvedValue({ data: false, error: null });

    const result = await service.renewInvitations(ctx, ['a']);

    expect(result).toMatchObject({ data: { skipped: [{ id: 'a', reason: 'FORBIDDEN' }] } });
  });

  it('keeps the renewal when the mail fails', async () => {
    const { service, ctx, sendInvitation } = renewalSetup([pendingRow('a')], [['a']]);
    sendInvitation.mockRejectedValueOnce(new Error('down'));

    const result = await service.renewInvitations(ctx, ['a']);

    expect(result).toMatchObject({ data: { renewed: [{ id: 'a' }], skipped: [] } });
  });

  it.each([
    ['no active organisation', { activeOrgId: null }],
    ['no organisation role', { orgRoleId: null }],
  ])('refuses a caller with %s before reading a row', async (_label, override) => {
    const { service, ctx, from } = renewalSetup([pendingRow('a')], []);

    const result = await service.renewInvitations({ ...ctx, ...override }, ['a']);

    expect(result).toEqual({ success: false, error: 'FORBIDDEN' });
    expect(from).not.toHaveBeenCalled();
  });

  it('refuses to renew without a site URL, before reading a row', async () => {
    const { service, ctx, from } = renewalSetup([pendingRow('a')], []);
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '');

    const result = await service.renewInvitations(ctx, ['a']);

    expect(result).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(from).not.toHaveBeenCalled();
  });
});
