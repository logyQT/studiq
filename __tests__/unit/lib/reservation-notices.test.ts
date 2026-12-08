import { reservationNotices } from '@studiq/server/lib/reservation-notices';
import { NotificationService } from '@studiq/server/services/notification.service';
import { describe, expect, it, vi } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';

function table(data: unknown) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    in: vi.fn(() => query),
    maybeSingle: vi.fn(() => Promise.resolve({ data, error: null })),
    then: (resolve: (value: unknown) => unknown) => resolve({ data, error: null }),
  };
  return query;
}

const item = (owner: string) => ({
  questions: { created_by: owner, bank_id: `bank-${owner}`, question_banks: { name: owner } },
});

function client(owners: string[]) {
  const tables: Record<string, ReturnType<typeof table>> = {
    teacher_assignments: table({
      title: 'Test',
      organization_id: 'org',
      start_time: '2026-11-20T08:00:00Z',
      deadline: '2026-11-20T08:45:00Z',
      seal_org_wide: true,
    }),
    assignment_questions: table(owners.map((owner) => item(owner))),
    assignment_targets: table([{ groups: { name: '8B' } }]),
    // `gone` left the organisation.
    org_members: table([{ user_id: 'anna' }, { user_id: 'ola' }]),
  };
  return asSupabaseClient({ from: (name: string) => tables[name] });
}

const input = { assignmentId: 'a', publisherId: 'jan' };

describe('reservation notices (#1329)', () => {
  it('gives one notice to each other owner who is still a member', async () => {
    const notices = await reservationNotices(client(['anna', 'anna', 'ola', 'jan', 'gone']), input);

    expect(notices.map((n) => [n.userId, n.payload.count])).toEqual([
      ['anna', 2],
      ['ola', 1],
    ]);
    expect(notices[0]?.payload).toMatchObject({
      bankId: 'bank-anna',
      groupNames: ['8B'],
      sealOrgWide: true,
    });
  });

  it('gives none when the publisher owns every item', async () => {
    expect(await reservationNotices(client(['jan']), input)).toEqual([]);
  });

  it('never fails the publish when the read fails', async () => {
    const broken = asSupabaseClient({
      from: () => {
        throw new Error('database down');
      },
    });
    const service = new NotificationService(
      () => Promise.resolve(broken),
      () => broken,
    );

    await expect(service.bankItemsReserved(input)).resolves.toBeUndefined();
  });
});
