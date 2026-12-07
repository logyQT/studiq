import { AccountType, type RequestContext } from '@studiq/authz';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { ActivityService } from '@studiq/server/services/activity.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

vi.mock('@studiq/server/lib/authz', () => ({
  check: vi.fn().mockResolvedValue(undefined),
  Permission: { DECK_UPDATE: 'deck.update' },
}));

type QueryResult = { data: unknown; error: unknown };

/** A chainable Supabase query builder stub that is also awaitable. */
type QueryBuilder = {
  select: Mock;
  insert: Mock;
  update: Mock;
  delete: Mock;
  eq: Mock;
  in: Mock;
  gte: Mock;
  lte: Mock;
  gt: Mock;
  lt: Mock;
  is: Mock;
  not: Mock;
  order: Mock;
  range: Mock;
  single: Mock;
  maybeSingle: Mock;
} & Pick<Promise<QueryResult>, 'then' | 'catch' | 'finally'>;

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

function qb(data: unknown, error: unknown = null): QueryBuilder {
  const promise = Promise.resolve({ data: data ?? null, error });
  const b: QueryBuilder = {
    select: vi.fn(() => b),
    insert: vi.fn(() => b),
    update: vi.fn(() => b),
    delete: vi.fn(() => b),
    eq: vi.fn(() => b),
    in: vi.fn(() => b),
    gte: vi.fn(() => b),
    lte: vi.fn(() => b),
    gt: vi.fn(() => b),
    lt: vi.fn(() => b),
    is: vi.fn(() => b),
    not: vi.fn(() => b),
    order: vi.fn(() => b),
    range: vi.fn(() => b),
    single: vi.fn().mockResolvedValue({ data: data ?? null, error }),
    maybeSingle: vi.fn().mockResolvedValue({ data: data ?? null, error }),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  return b;
}

/** One daily-activity row. `user_daily_activity` is keyed by `(user_id, date)`. */
function dailyRow(userId: string, daysAgo: number) {
  return {
    user_id: userId,
    date: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    reviews_count: 1,
    reviews_correct: 1,
    quizzes_count: 0,
    quizzes_score: 0,
    quizzes_total: 0,
  };
}

/** `days` consecutive rows per learner, each `(user_id, date)` pair distinct. */
function dailyRows(userIds: string[], days: number, firstDaysAgo = 0) {
  return userIds.flatMap((userId) =>
    Array.from({ length: days }, (_, day) => dailyRow(userId, firstDaysAgo + day)),
  );
}

/** `count` practice rows of one learner, all sharing one `practiced_at`. */
function practicePage(userId: string, count: number, practicedAt: string) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${userId}-p-${index}`,
    user_id: userId,
    practiced_at: practicedAt,
  }));
}

const TODAY = new Date().toISOString().slice(0, 10);

describe('ActivityService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: ActivityService;
  const ctx: RequestContext = {
    userId: 'teacher-1',
    accountType: AccountType.EDUCATOR,
    traceId: 'test',
    url: '',
    method: 'GET',
    activeOrgId: 'org-1',
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    service = new ActivityService(() => Promise.resolve(mock));
  });

  describe('getClassActivity', () => {
    it('returns FORBIDDEN when no activeOrgId', async () => {
      const result = await service.getClassActivity({ ...ctx, activeOrgId: null }, { range: '7d' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('FORBIDDEN');
    });

    it('returns empty when no students', async () => {
      mock.from.mockReturnValueOnce(qb([])); // org_members

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).students).toEqual([]);
      expect(expectSuccess(result).dailyActivity).toEqual([]);
    });

    it('returns error on member query failure', async () => {
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(false);
    });

    it('returns summary, daily activity and students', async () => {
      const students = [{ user_id: 's-1' }];
      const profiles = [{ id: 's-1', email: 's@test.com', full_name: 'Student' }];
      const activity = [
        {
          user_id: 's-1',
          date: new Date().toISOString().split('T')[0],
          reviews_count: 10,
          reviews_correct: 8,
          quizzes_count: 2,
          quizzes_score: 18,
          quizzes_total: 20,
        },
      ];
      const lastPractice = [{ user_id: 's-1', practiced_at: new Date().toISOString() }];

      mock.from.mockReturnValueOnce(qb(students)); // org_members
      mock.from.mockReturnValueOnce(qb(profiles)); // profiles
      mock.from.mockReturnValueOnce(qb(activity)); // user_daily_activity
      mock.from.mockReturnValueOnce(qb(lastPractice)); // flashcard_practice

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).students).toHaveLength(1);
      expect(expectSuccess(result).students[0]?.name).toBe('Student');
      // The dead difficulty breakdown is gone: the endpoint must no longer read
      // quiz_attempts at all (#208).
      expect(mock.from).toHaveBeenCalledTimes(4);
      expect(mock.from.mock.calls.map((call: unknown[]) => call[0])).not.toContain('quiz_attempts');
      expect(result.data).not.toHaveProperty('quizzes');
    });

    it('handles 30d range', async () => {
      mock.from.mockReturnValueOnce(qb([{ user_id: 's-1' }]));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getClassActivity(ctx, { range: '30d' });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).dailyActivity).toHaveLength(30);
    });

    it('handles 90d range', async () => {
      mock.from.mockReturnValueOnce(qb([{ user_id: 's-1' }]));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([]));
      mock.from.mockReturnValueOnce(qb([]));

      const result = await service.getClassActivity(ctx, { range: '90d' });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).dailyActivity).toHaveLength(90);
    });

    it('reads a large class in bounded id chunks (#1780)', async () => {
      // 1,155 learners is about 52 KB of UUIDs: one `.in()` filter exceeded the
      // request URL limit and the endpoint answered 431/500.
      const studentIds = Array.from({ length: 1_155 }, (_, i) => `s-${i}`);
      const profiles = studentIds.map((id) => ({ id, email: `${id}@test.com`, full_name: id }));
      const memberRows = studentIds.map((user_id) => ({ user_id }));
      // The roster is paged too: a second page is what reaches the last 155 (#1786).
      const memberPages = [qb(memberRows.slice(0, 1_000)), qb(memberRows.slice(1_000))];
      const profileBuilders = Array.from({ length: 12 }, (_, i) =>
        qb(profiles.slice(i * 100, i * 100 + 100)),
      );
      const activityBuilders = Array.from({ length: 12 }, () => qb([]));
      const practiceBuilders = Array.from({ length: 12 }, () => qb([]));
      const chunkSizes: number[] = [];
      for (const builder of [...profileBuilders, ...activityBuilders, ...practiceBuilders]) {
        builder.in.mockImplementation((_column: string, ids: string[]) => {
          chunkSizes.push(ids.length);
          return builder;
        });
      }

      mock.from.mockReturnValueOnce(memberPages[0]);
      mock.from.mockReturnValueOnce(memberPages[1]);
      for (const b of profileBuilders) mock.from.mockReturnValueOnce(b);
      for (const b of activityBuilders) mock.from.mockReturnValueOnce(b);
      for (const b of practiceBuilders) mock.from.mockReturnValueOnce(b);

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).students).toHaveLength(1_155);
      expect(chunkSizes).toHaveLength(36);
      expect(Math.max(...chunkSizes)).toBeLessThanOrEqual(100);
    });

    it('keeps every page of the daily activity and asks for the next offset (#1780)', async () => {
      // A full page needs 1,000 distinct `(user_id, date)` pairs, so it is 100
      // learners over 10 days. Page two is five further days of s-1.
      const studentIds = Array.from({ length: 100 }, (_, i) => `s-${i}`);
      const pageOne = qb(dailyRows(studentIds, 10));
      const pageTwo = qb(dailyRows(['s-1'], 5, 10));

      mock.from.mockReturnValueOnce(qb(studentIds.map((user_id) => ({ user_id })))); // org_members
      mock.from.mockReturnValueOnce(
        qb(studentIds.map((id) => ({ id, email: `${id}@test.com`, full_name: id }))),
      );
      mock.from.mockReturnValueOnce(pageOne);
      mock.from.mockReturnValueOnce(pageTwo);
      mock.from.mockReturnValueOnce(qb([])); // flashcard_practice

      const result = await service.getClassActivity(ctx, { range: '30d' });

      expect(result.success).toBe(true);
      expect(pageOne.range).toHaveBeenCalledWith(0, 999);
      // The second page starts after the first: an offset of 0 would re-read it.
      expect(pageTwo.range).toHaveBeenCalledWith(1_000, 1_999);
      // 1,000 rows on page one + 5 on page two, not the first page alone.
      expect(expectSuccess(result).summary.totalPractices.current).toBe(1_005);
      const s1 = expectSuccess(result).students.find((row) => row.id === 's-1');
      expect(s1?.practices7d).toBe(15);
    });

    it('orders the last-practice read totally so a page boundary cannot skip a learner (#1780)', async () => {
      // One batch insert shares `practiced_at` (its default is `now()`), so
      // `(practiced_at, user_id)` is not unique; the primary key is.
      const practicePageOne = qb(practicePage('s-1', 1_000, TODAY));
      const practicePageTwo = qb(practicePage('s-2', 1, TODAY));

      mock.from.mockReturnValueOnce(qb([{ user_id: 's-1' }, { user_id: 's-2' }]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 's-1', email: 's1@test.com', full_name: 'S1' },
          { id: 's-2', email: 's2@test.com', full_name: 'S2' },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([])); // user_daily_activity
      mock.from.mockReturnValueOnce(practicePageOne);
      mock.from.mockReturnValueOnce(practicePageTwo);

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      expect(practicePageTwo.order.mock.calls).toEqual([
        ['practiced_at', { ascending: false }],
        ['user_id', { ascending: true }],
        ['id', { ascending: true }],
      ]);
      // The learner whose newest practice starts page two keeps that value.
      const rows = expectSuccess(result).students;
      expect(rows.map((row) => row.lastActive)).toEqual([TODAY, TODAY]);
    });

    it('stops the last-practice read after one request when the chunk has no practice (#1780)', async () => {
      const practice = qb([]);

      mock.from.mockReturnValueOnce(qb([{ user_id: 's-1' }, { user_id: 's-2' }]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 's-1', email: 's1@test.com', full_name: 'S1' },
          { id: 's-2', email: 's2@test.com', full_name: 'S2' },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([])); // user_daily_activity
      mock.from.mockReturnValueOnce(practice);

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      expect(practice.range).toHaveBeenCalledTimes(1);
      expect(expectSuccess(result).students.map((row) => row.lastActive)).toEqual([null, null]);
    });

    it('asks only for the learners still missing on the last-practice pages (#1780)', async () => {
      // s-1 fills page one; s-2 has no practice at all, so it stays missing.
      const practicePageOne = qb(practicePage('s-1', 1_000, TODAY));
      const practicePageTwo = qb([]);

      mock.from.mockReturnValueOnce(qb([{ user_id: 's-1' }, { user_id: 's-2' }]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 's-1', email: 's1@test.com', full_name: 'S1' },
          { id: 's-2', email: 's2@test.com', full_name: 'S2' },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([])); // user_daily_activity
      mock.from.mockReturnValueOnce(practicePageOne);
      mock.from.mockReturnValueOnce(practicePageTwo);

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      expect(practicePageOne.in).toHaveBeenCalledWith('user_id', ['s-1', 's-2']);
      // s-1 is satisfied, so page two asks for s-2 alone and ends the chunk.
      expect(practicePageTwo.in).toHaveBeenCalledWith('user_id', ['s-2']);
      const rows = expectSuccess(result).students;
      expect(rows.map((row) => row.lastActive)).toEqual([TODAY, null]);
    });

    it('stops the last-practice read once every learner of the chunk has a value (#1780)', async () => {
      // A full page that satisfies both learners leaves nothing to ask for.
      const practice = qb([...practicePage('s-1', 500, TODAY), ...practicePage('s-2', 500, TODAY)]);

      mock.from.mockReturnValueOnce(qb([{ user_id: 's-1' }, { user_id: 's-2' }]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 's-1', email: 's1@test.com', full_name: 'S1' },
          { id: 's-2', email: 's2@test.com', full_name: 'S2' },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([])); // user_daily_activity
      mock.from.mockReturnValueOnce(practice);

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      expect(practice.range).toHaveBeenCalledTimes(1);
      expect(expectSuccess(result).students.map((row) => row.lastActive)).toEqual([TODAY, TODAY]);
    });

    it('stops the last-practice read when a full page removes no learner (#1780)', async () => {
      // The `trg_reviews` trigger cannot store a practice row without a timestamp,
      // so this page is defensive. A loop that exits on a short page alone would
      // re-read these 1,000 rows at offset 0 forever.
      const undated = practicePage('s-1', 1_000, TODAY).map((row) => ({
        ...row,
        practiced_at: null,
      }));
      const practice = qb(undated);
      let reads = 0;
      practice.range.mockImplementation(() => {
        reads += 1;
        // A regression re-reads the same page; fail on the second read instead
        // of hanging the suite.
        if (reads > 1) throw new Error('last-practice read did not terminate');
        return practice;
      });

      mock.from.mockReturnValueOnce(qb([{ user_id: 's-1' }]));
      mock.from.mockReturnValueOnce(qb([{ id: 's-1', email: 's@test.com', full_name: 'S' }]));
      mock.from.mockReturnValueOnce(qb([])); // user_daily_activity
      mock.from.mockReturnValueOnce(practice);
      // Every later read is the same page, so a loop that cannot finish hits the cap.
      mock.from.mockReturnValue(practice);

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      expect(reads).toBe(1);
      expect(expectSuccess(result).students.map((row) => row.lastActive)).toEqual([null]);
    });

    it('fails when a later daily-activity page answers an error (#1780)', async () => {
      const studentIds = Array.from({ length: 100 }, (_, i) => `s-${i}`);

      mock.from.mockReturnValueOnce(qb(studentIds.map((user_id) => ({ user_id }))));
      mock.from.mockReturnValueOnce(
        qb(studentIds.map((id) => ({ id, email: `${id}@test.com`, full_name: id }))),
      );
      mock.from.mockReturnValueOnce(qb(dailyRows(studentIds, 10)));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));
      // Reached only if the failed page is mistaken for the end of the class.
      mock.from.mockReturnValueOnce(qb([])); // flashcard_practice

      const result = await service.getClassActivity(ctx, { range: '30d' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      // The failed page ends the request: the last-practice read never runs.
      expect(mock.from).toHaveBeenCalledTimes(4);
    });

    it('fails when a later last-practice page answers an error (#1780)', async () => {
      mock.from.mockReturnValueOnce(qb([{ user_id: 's-1' }, { user_id: 's-2' }]));
      mock.from.mockReturnValueOnce(
        qb([
          { id: 's-1', email: 's1@test.com', full_name: 'S1' },
          { id: 's-2', email: 's2@test.com', full_name: 'S2' },
        ]),
      );
      mock.from.mockReturnValueOnce(qb([])); // user_daily_activity
      mock.from.mockReturnValueOnce(qb(practicePage('s-1', 1_000, TODAY)));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('reaches the learners on the second roster page, not just the first 1,000 (#1786)', async () => {
      // PostgREST answers at most 1,000 `org_members` rows, so a class of 1,155
      // answered only 1,000 of them and every number under-reported.
      const studentIds = Array.from({ length: 1_155 }, (_, i) => `s-${i}`);
      const memberRows = studentIds.map((user_id) => ({ user_id }));
      const memberPageOne = qb(memberRows.slice(0, 1_000));
      const memberPageTwo = qb(memberRows.slice(1_000));
      const profileBuilders = Array.from({ length: 12 }, (_, index) =>
        qb(
          studentIds
            .slice(index * 100, index * 100 + 100)
            .map((id) => ({ id, email: `${id}@test.com`, full_name: id })),
        ),
      );
      // The last chunk holds s-1100…s-1154: learners that only arrive on page two.
      const activityBuilders = Array.from({ length: 12 }, (_, index) =>
        qb(index === 11 ? [dailyRow('s-1154', 0)] : []),
      );
      const practiceBuilders = Array.from({ length: 12 }, () => qb([]));
      const askedIds: string[] = [];
      for (const builder of profileBuilders) {
        builder.in.mockImplementation((_column: string, ids: string[]) => {
          askedIds.push(...ids);
          return builder;
        });
      }

      mock.from.mockReturnValueOnce(memberPageOne);
      mock.from.mockReturnValueOnce(memberPageTwo);
      for (const builder of profileBuilders) mock.from.mockReturnValueOnce(builder);
      for (const builder of activityBuilders) mock.from.mockReturnValueOnce(builder);
      for (const builder of practiceBuilders) mock.from.mockReturnValueOnce(builder);

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(memberPageOne.range).toHaveBeenCalledWith(0, 999);
      expect(memberPageTwo.range).toHaveBeenCalledWith(1_000, 1_999);
      // `joined_at` is not unique, so `user_id` makes the order total: a page
      // boundary can neither repeat nor skip a learner.
      expect(memberPageOne.order.mock.calls).toEqual([
        ['joined_at', { ascending: false }],
        ['user_id', { ascending: true }],
      ]);
      // Every learner reaches the profile read, not the first page alone.
      expect(askedIds.toSorted()).toEqual(studentIds.toSorted());
      expect(result.success).toBe(true);
      const students = expectSuccess(result).students;
      expect(students).toHaveLength(1_155);
      // A learner that only exists on page two still lands in the aggregate.
      expect(students.find((row) => row.id === 's-1154')?.practices7d).toBe(1);
      expect(expectSuccess(result).summary.totalPractices.current).toBe(1);
    });

    it('ends the roster read on a short page instead of asking for another (#1786)', async () => {
      const studentIds = Array.from({ length: 1_155 }, (_, i) => `s-${i}`);
      const memberRows = studentIds.map((user_id) => ({ user_id }));
      mock.from.mockReturnValueOnce(qb(memberRows.slice(0, 1_000)));
      mock.from.mockReturnValueOnce(qb(memberRows.slice(1_000)));
      mock.from.mockReturnValue(qb([])); // profiles, activity and practice

      const result = await service.getClassActivity(ctx, { range: '7d' });

      expect(result.success).toBe(true);
      // A full page continues the read; the short page after it ends it.
      expect(mock.from.mock.calls.filter(([table]) => table === 'org_members')).toHaveLength(2);
    });

    it('fails the request when the second roster page answers an error (#1786)', async () => {
      const studentIds = Array.from({ length: 1_155 }, (_, i) => `s-${i}`);
      const memberRows = studentIds.map((user_id) => ({ user_id }));
      mock.from.mockReturnValueOnce(qb(memberRows.slice(0, 1_000)));
      mock.from.mockReturnValueOnce(qb(null, { message: 'DB error' }));
      mock.from.mockReturnValue(qb([]));

      const result = await service.getClassActivity(ctx, { range: '7d' });

      // Page one alone would under-report the class, so the failure stands.
      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
      expect(mock.from).not.toHaveBeenCalledWith('profiles');
    });
  });
});
