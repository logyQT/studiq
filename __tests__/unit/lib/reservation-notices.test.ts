import { reservationNotices } from '@studiq/server/lib/reservation-notices';
import { NotificationService } from '@studiq/server/services/notification.service';
import { describe, expect, it, vi } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';

type Row = Record<string, unknown>;

/** PostgREST `max_rows`: one answer holds no more rows than this. */
const MAX_ROWS = 1000;

/**
 * A table double that applies the `eq`/`in` filters, the `order` direction and the `range`
 * window the producer asks for, so a query that loses its organisation scope, its assignment
 * filter, its id order or its paging returns the rows a real database would return.
 */
function table(rows: Row[], error: unknown = null) {
  const filters: Array<(row: Row) => boolean> = [];
  let range: [number, number] = [0, MAX_ROWS - 1];
  let order: { column: string; ascending: boolean } | null = null;
  const orderValue = (row: Row, column: string) => {
    const value = row[column];
    return typeof value === 'string' ? value : '';
  };
  const matched = () => {
    const filtered = rows.filter((row) => filters.every((keep) => keep(row)));
    if (order === null) return filtered;
    const { column, ascending } = order;
    return filtered.toSorted((left, right) => {
      const compared = orderValue(left, column).localeCompare(orderValue(right, column));
      return ascending ? compared : -compared;
    });
  };
  const windowed = () => {
    const [from, to] = range;
    return matched().slice(from, Math.min(to + 1, from + MAX_ROWS));
  };
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn((column: string, value: unknown) => {
      filters.push((row) => row[column] === value);
      return query;
    }),
    in: vi.fn((column: string, values: unknown[]) => {
      filters.push((row) => values.includes(row[column]));
      return query;
    }),
    order: vi.fn((column: string, options?: { ascending?: boolean }) => {
      order = { column, ascending: options?.ascending ?? true };
      return query;
    }),
    range: vi.fn((from: number, to: number) => {
      range = [from, to];
      return query;
    }),
    maybeSingle: vi.fn(() => Promise.resolve({ data: windowed()[0] ?? null, error })),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: windowed(), error }),
  };
  return query;
}

const ORG = 'org';
const OTHER_ORG = 'other-org';

function assignment(over: Row = {}) {
  return {
    id: 'a',
    title: 'Test',
    organization_id: ORG,
    start_time: '2026-11-20T08:00:00Z',
    deadline: '2026-11-20T08:45:00Z',
    seal_org_wide: true,
    ...over,
  };
}

function item(owner: string | null, over: Row = {}) {
  return {
    assignment_id: 'a',
    questions: {
      created_by: owner,
      bank_id: `bank-${owner ?? 'none'}`,
      organization_id: ORG,
      question_banks: { name: owner ?? 'none', organization_id: ORG },
      ...over,
    },
  };
}

function client(
  byTable: Partial<Record<string, Row[]>>,
  errors: Partial<Record<string, unknown>> = {},
) {
  const reads: string[] = [];
  const rows = (name: string) => table(byTable[name] ?? [], errors[name] ?? null);
  const admin = asSupabaseClient({
    from: (name: string) => {
      reads.push(name);
      return rows(name);
    },
  });
  return Object.assign(admin, { reads });
}

/** The common fixture: one assignment of `org`, with decoys of another assignment and organisation. */
function tables(owners: Row[]): Partial<Record<string, Row[]>> {
  return {
    teacher_assignments: [
      assignment({ id: 'other', title: 'Other', organization_id: OTHER_ORG }),
      assignment(),
    ],
    assignment_questions: [
      ...owners,
      {
        ...item('anna', {
          bank_id: 'bank-other',
          question_banks: { name: 'Other', organization_id: ORG },
        }),
        assignment_id: 'other',
      },
    ],
    assignment_targets: [
      { assignment_id: 'a', groups: { name: '8B', organization_id: ORG } },
      { assignment_id: 'a', groups: { name: 'foreign', organization_id: OTHER_ORG } },
      { assignment_id: 'other', groups: { name: 'OtherClass', organization_id: ORG } },
    ],
    // `jan` publishes. `gone` left this organisation and still belongs to another one.
    org_members: [
      { user_id: 'anna', organization_id: ORG },
      { user_id: 'ola', organization_id: ORG },
      { user_id: 'jan', organization_id: ORG },
      { user_id: 'gone', organization_id: OTHER_ORG },
    ],
  };
}

const input = { assignmentId: 'a', publisherId: 'jan' };

const serviceFor = (admin: ReturnType<typeof client>) =>
  new NotificationService(
    () => Promise.resolve(admin),
    () => admin,
  );

describe('reservation notices (#1329)', () => {
  it('gives one notice to each other owner who is still a member', async () => {
    const notices = await reservationNotices(
      client(tables([item('anna'), item('anna'), item('ola'), item('jan'), item('gone')])),
      input,
    );

    expect(notices.map((n) => [n.userId, n.payload.count])).toEqual([
      ['anna', 2],
      ['ola', 1],
    ]);
    expect(notices[0]?.organizationId).toBe(ORG);
    expect(notices[0]?.payload).toEqual({
      title: 'Test',
      count: 2,
      bankId: 'bank-anna',
      bankNames: ['anna'],
      groupNames: ['8B'],
      opensAt: '2026-11-20T08:00:00Z',
      closesAt: '2026-11-20T08:45:00Z',
      sealOrgWide: true,
    });
  });

  it('links to the first bank of an owner and names every bank once', async () => {
    const notices = await reservationNotices(
      client(
        tables([
          item('anna', {
            bank_id: 'bank-a',
            question_banks: { name: 'Fizyka', organization_id: ORG },
          }),
          item('anna', {
            bank_id: 'bank-b',
            question_banks: { name: 'Chemia', organization_id: ORG },
          }),
          item('anna', {
            bank_id: 'bank-a',
            question_banks: { name: 'Fizyka', organization_id: ORG },
          }),
        ]),
      ),
      input,
    );

    expect(notices.map((n) => n.payload)).toEqual([
      expect.objectContaining({ count: 3, bankId: 'bank-a', bankNames: ['Fizyka', 'Chemia'] }),
    ]);
  });

  it('reads items, groups and members in id order before using them', async () => {
    const notices = await reservationNotices(
      client({
        ...tables([]),
        assignment_questions: [
          {
            ...item('anna', {
              bank_id: 'bank-b',
              question_banks: { name: 'Chemia', organization_id: ORG },
            }),
            id: 'q2',
          },
          {
            ...item('anna', {
              bank_id: 'bank-b',
              question_banks: { name: 'Chemia', organization_id: ORG },
            }),
            id: 'q3',
          },
          {
            ...item('anna', {
              bank_id: 'bank-a',
              question_banks: { name: 'Fizyka', organization_id: ORG },
            }),
            id: 'q1',
          },
        ],
        assignment_targets: [
          { id: 't2', assignment_id: 'a', groups: { name: '8B', organization_id: ORG } },
          { id: 't1', assignment_id: 'a', groups: { name: '7A', organization_id: ORG } },
        ],
        org_members: [
          { id: 'm2', user_id: 'ola', organization_id: ORG },
          { id: 'm1', user_id: 'anna', organization_id: ORG },
          { id: 'm3', user_id: 'jan', organization_id: ORG },
        ],
      }),
      input,
    );

    expect(notices[0]?.payload.bankId).toBe('bank-a');
    expect(notices[0]?.payload.bankNames).toEqual(['Fizyka', 'Chemia']);
    expect(notices[0]?.payload.groupNames).toEqual(['7A', '8B']);
  });

  it('keeps the start time of the assignment, and opens now without one', async () => {
    const timed = await reservationNotices(client(tables([item('anna')])), input);
    const untimed = await reservationNotices(
      client({
        ...tables([item('anna')]),
        teacher_assignments: [assignment({ start_time: null })],
      }),
      input,
    );

    expect(timed[0]?.payload.opensAt).toBe('2026-11-20T08:00:00Z');
    expect(untimed[0]?.payload.opensAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('ignores an item and a group of another organisation', async () => {
    const notices = await reservationNotices(
      client(tables([item('anna'), item('ola', { organization_id: OTHER_ORG })])),
      input,
    );

    expect(notices.map((n) => n.userId)).toEqual(['anna']);
    expect(notices[0]?.payload.groupNames).toEqual(['8B']);
  });

  it('ignores the name and link of another organisation bank', async () => {
    const notices = await reservationNotices(
      client(
        tables([
          item('anna', {
            bank_id: 'bank-a',
            question_banks: { name: 'Fizyka', organization_id: ORG },
          }),
          item('anna', {
            bank_id: 'bank-foreign',
            question_banks: { name: 'Foreign', organization_id: OTHER_ORG },
          }),
        ]),
      ),
      input,
    );

    expect(notices.map((n) => n.payload)).toEqual([
      expect.objectContaining({ count: 2, bankId: 'bank-a', bankNames: ['Fizyka'] }),
    ]);
  });

  it('pages every read past the row cap', async () => {
    const notices = await reservationNotices(
      client({
        ...tables(Array.from({ length: 1001 }, () => item('anna'))),
        assignment_targets: [
          ...Array.from({ length: 1000 }, (_, index) => ({
            assignment_id: 'a',
            groups: { name: `foreign-${index}`, organization_id: OTHER_ORG },
          })),
          { assignment_id: 'a', groups: { name: '8B', organization_id: ORG } },
        ],
        org_members: [
          ...Array.from({ length: 1000 }, (_, index) => ({
            user_id: `other-${index}`,
            organization_id: ORG,
          })),
          { user_id: 'anna', organization_id: ORG },
        ],
      }),
      input,
    );

    expect(notices.map((n) => [n.userId, n.payload.count, n.payload.groupNames])).toEqual([
      ['anna', 1001, ['8B']],
    ]);
  });

  it('gives none when the publisher owns every item', async () => {
    expect(await reservationNotices(client(tables([item('jan')])), input)).toEqual([]);
  });

  it('gives none when the assignment has no organisation', async () => {
    const admin = client({
      ...tables([item('anna', { organization_id: null })]),
      teacher_assignments: [assignment({ organization_id: null })],
    });
    const notices = await reservationNotices(admin, input);

    expect(notices).toEqual([]);
    expect(admin.reads).not.toContain('org_members');
  });

  it('never fails the publish when a read fails', async () => {
    const broken = asSupabaseClient({
      from: () => {
        throw new Error('database down');
      },
    });
    await expect(serviceFor(broken).bankItemsReserved(input)).resolves.toBeUndefined();

    const failingRead = client(tables([item('anna')]), { assignment_questions: { code: '42P01' } });
    await expect(serviceFor(failingRead).bankItemsReserved(input)).resolves.toBeUndefined();
  });
});
