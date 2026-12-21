import { AccountType, type RequestContext } from '@studiq/authz';
import {
  readAssignmentSnapshotKeys,
  readAssignmentSnapshots,
} from '@studiq/server/lib/assignment-snapshot';
import { TeacherAssignmentService } from '@studiq/server/services/teacher-assignment.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { asJson } from '#test/helpers/json';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { firstCall, firstRecorded } from '#test/mocks/recorded';

// The assignment pages render the key through the service-role reader (#1170); these tests
// cover the ownership/shape logic, so the reader answers an empty map.
vi.mock('@studiq/server/lib/question-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/question-keys')>()),
  readQuestionKeys: vi.fn(() => Promise.resolve(new Map())),
}));

// The frozen snapshot's key column is service-role only (#1171); the ownership/shape tests never
// need its value. Slice 2 moved the link rows and the reader snapshots behind the same service-role
// seam, so each test declares the links it serves here.
type AssignmentLink = import('@studiq/server/lib/assignment-snapshot').AssignmentLink;
/** The `start` payload as far as the sampling tests read it. */
type AttemptPayload = { questions: Array<{ id: string }> };
type QuestionSnapshot = import('@studiq/server/lib/assignment-snapshot').QuestionSnapshot;

const linkRows = vi.hoisted(() => ({ rows: [] as AssignmentLink[] }));
const resumedQuestions = vi.hoisted(() => ({ rows: [] as QuestionSnapshot[] }));
vi.mock('@studiq/server/lib/assignment-snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/assignment-snapshot')>()),
  readAssignmentSnapshotKeys: vi.fn(() => Promise.resolve(new Map())),
  readAssignmentSnapshots: vi.fn(() => Promise.resolve({ success: true, data: new Map() })),
  readAssignmentLinks: vi.fn(() => Promise.resolve({ success: true, data: linkRows.rows })),
  // Resume serves the attempt's own frozen items; each test states them here.
  readAttemptQuestions: vi.fn(() =>
    Promise.resolve({ success: true, data: resumedQuestions.rows }),
  ),
  writeAssignmentSnapshots: vi.fn(() => Promise.resolve({ success: true, data: 1 })),
}));

// The retake sample reads the exposure ledger and the student's attempts with the service role
// (#1174); these tests state the history instead, so no test reaches a real database.
const attemptHistoryState = vi.hoisted(() => ({
  served: new Set<string>(),
  seen: new Set<string>(),
  exposed: new Set<string>(),
}));
vi.mock('@studiq/server/lib/attempt-sample', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/attempt-sample')>()),
  attemptHistory: vi.fn(() => Promise.resolve({ success: true, data: attemptHistoryState })),
}));

/** Cross-class exposure is derived from the database in production; these tests state the count. */
const exposureState = vi.hoisted(() => ({ openItemCount: 0, outsideStudentCount: 0 }));
vi.mock('@studiq/server/lib/assignment-exposure', () => ({
  assessExposure: vi.fn(() => Promise.resolve({ success: true, data: exposureState })),
}));

// A deadline edit settles a run whose clock has already run out before deciding on it (#1191); these
// tests state the row, so the service-role client is the same stub as the user-scoped one.
const serviceRole: { client: unknown } = vi.hoisted(() => ({ client: undefined }));
vi.mock('@studiq/server/lib/supabase/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/supabase/service')>()),
  createServiceClient: vi.fn(() => serviceRole.client),
}));

vi.mock('@studiq/server/lib/assignment-preexposure', () => ({
  assessPreExposure: vi.fn(() => Promise.resolve({ success: true, data: [] })),
}));

type QueryResult = { data: unknown; error: unknown; count?: number };
type QueryChain = {
  select: Mock<(columns: string) => QueryChain>;
  eq: Mock<(...args: unknown[]) => QueryChain>;
  in: Mock<(...args: unknown[]) => QueryChain>;
  or: Mock<(...args: unknown[]) => QueryChain>;
  not: Mock<(...args: unknown[]) => QueryChain>;
  order: Mock<(...args: unknown[]) => QueryChain>;
  filter: Mock<(...args: unknown[]) => QueryChain>;
  is: Mock<(...args: unknown[]) => QueryChain>;
  limit: Mock<(...args: unknown[]) => QueryChain>;
  single: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  maybeSingle: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  insert: Mock<(...args: unknown[]) => QueryChain>;
  update: Mock<(...args: unknown[]) => QueryChain>;
  delete: Mock<(...args: unknown[]) => QueryChain>;
  upsert: Mock<(...args: unknown[]) => QueryChain>;
  then: Promise<QueryResult>['then'];
};

function chain(result: unknown, count?: number) {
  const resolved: QueryResult =
    count !== undefined ? { data: result, count, error: null } : { data: result, error: null };
  const promise = Promise.resolve(resolved);
  const terminal = vi.fn().mockResolvedValue(resolved);
  const c: QueryChain = {
    select: vi.fn(() => c),
    eq: vi.fn(() => c),
    in: vi.fn(() => c),
    or: vi.fn(() => c),
    not: vi.fn(() => c),
    order: vi.fn(() => c),
    filter: vi.fn(() => c),
    is: vi.fn(() => c),
    limit: vi.fn(() => c),
    single: terminal,
    maybeSingle: terminal,
    insert: vi.fn(() => c),
    update: vi.fn(() => c),
    delete: vi.fn(() => c),
    upsert: vi.fn(() => c),
    then: promise.then.bind(promise),
  };
  return c;
}

/**
 * `quiz_attempts` stub with PostgREST cardinality: equality filters that match
 * more than one row make `.single()`/`.maybeSingle()` fail with PGRST116, which
 * is what a student's second attempt does to a read filtered by
 * `(assignment_id, user_id)` (#1062).
 */
function attemptRowsChain(rows: Array<Record<string, unknown>>) {
  const c = chain(rows);
  const filters: Array<[string, unknown]> = [];
  c.eq = vi.fn((column: string, value: unknown) => {
    filters.push([column, value]);
    return c;
  });
  const resolve = () => {
    const found = rows.filter((row) => filters.every(([column, value]) => row[column] === value));
    if (found.length > 1) {
      return Promise.resolve({
        data: null,
        error: {
          code: 'PGRST116',
          message: 'JSON object requested, multiple (or no) rows returned',
        },
      });
    }
    return Promise.resolve({ data: found[0] ?? null, error: null });
  };
  c.single = vi.fn(resolve);
  c.maybeSingle = c.single;
  return c;
}

/** A chain whose every terminal (await, `.single()`, `.maybeSingle()`) fails. */
function failingChain(failure: { code: string; message: string }) {
  const c = chain(null);
  const resolved: QueryResult = { data: null, error: failure };
  const promise = Promise.resolve(resolved);
  c.single = vi.fn().mockResolvedValue(resolved);
  c.maybeSingle = c.single;
  c.then = promise.then.bind(promise);
  return c;
}

/** `expect.any` is typed `any`; hoisted to `unknown` so expected objects stay typed. */
const anyTimestamp: unknown = expect.any(String);

/** A frozen snapshot row as `assignment_questions` stores it (#1171). */
function frozen(id: string, content = 'What?') {
  return { id, content, type: 'mcq', question_answers: [] };
}

/** Links whose snapshot type is `open` for an `open-*` id and `mcq` otherwise (#1295). */
const typed = (ids: string[]) =>
  ids.map((id, index) => ({
    question_id: id,
    order_index: index,
    points: 1,
    taught_item: false,
    snapshot: { ...frozen(id), type: id.startsWith('open') ? 'open' : 'mcq' },
    snapshot_version: 1,
  }));
const typeOfId = (id: string) => (id.startsWith('open') ? 'open' : 'mcq');

/** The `assignment_questions` rows `readAssignmentSnapshots` reads for a set of ids. */
function snapshotRows(ids: string[]) {
  return chain(ids.map((id) => ({ question_id: id, snapshot: frozen(id), snapshot_version: 1 })));
}

/**
 * The frozen items one assignment published, as `readAssignmentSnapshots` returns them. The
 * grading status is derived from these types (#1069), so each test states them.
 */
function stubSnapshots(entries: Array<[string, 'mcq' | 'open']>) {
  vi.mocked(readAssignmentSnapshots).mockResolvedValueOnce({
    success: true,
    data: new Map(
      entries.map(([questionId, type]) => [
        questionId,
        {
          id: questionId,
          content: questionId,
          type,
          question_answers: [],
        } satisfies QuestionSnapshot,
      ]),
    ),
  });
}

/** Any future close: the publish gate only needs the window to be well-formed. */
const PUBLISH_DEADLINE = new Date(Date.now() + 86_400_000).toISOString();

const userId = 'owner-user-id';

/** ownedClient → the stored row → targets → items → (the update). */
function publishFixture(
  mock: ReturnType<typeof mockSupabaseClient>,
  stored: Record<string, unknown> = {},
) {
  const before = {
    status: 'draft',
    start_time: null,
    deadline: PUBLISH_DEADLINE,
    max_attempts: 1,
    organization_id: orgId,
    ...stored,
  };
  const update = chain({ id: assignmentId, status: 'published' });
  mock.from
    .mockReturnValueOnce(chain({ id: assignmentId, created_by: userId, organization_id: orgId }))
    .mockReturnValueOnce(chain(before))
    .mockReturnValueOnce(chain([{ group_id: 'g-1', student_id: null }]))
    .mockReturnValueOnce(chain([{ question_id: 'q-1' }]))
    .mockReturnValueOnce(update);
  return update;
}
const orgId = '00000000-0000-4000-8000-000000000001';
const assignmentId = 'assignment-1';

const ctx: RequestContext = {
  userId,
  accountType: AccountType.EDUCATOR,
  traceId: 't',
  url: '',
  method: 'GET',
  activeOrgId: orgId,
  orgRoleId: 'role-id',
  groupIds: [],
  groupRoles: {},
  permissionScopes: {},
};

/** A caller whose role holds `assignment.read` at `group` (the seeded Teacher, D29). */
function withGroupScope(
  groupRoles: RequestContext['groupRoles'],
  groupIds: string[] = Object.keys(groupRoles),
): RequestContext {
  return {
    ...ctx,
    groupIds,
    groupRoles,
    permissionScopes: { 'assignment.read': 'group', 'assignment.update': 'own' },
  };
}

function withOrgScope(): RequestContext {
  return {
    ...ctx,
    permissionScopes: { 'assignment.read': 'organization', 'assignment.update': 'organization' },
  };
}

const owned = () => chain({ id: assignmentId, created_by: userId, organization_id: orgId });
const ownedAssignment = () =>
  chain({ id: assignmentId, created_by: userId, organization_id: orgId });

/** A live run: published, opened an hour ago, closing in a day, not closed. */
function liveRun() {
  return {
    id: assignmentId,
    status: 'published',
    start_time: new Date(Date.now() - 3_600_000).toISOString(),
    deadline: new Date(Date.now() + 86_400_000).toISOString(),
    closed_at: null,
  };
}

/** ownership → the stored window → the write, for a deadline edit (#1191). */
function deadlineFixture(
  mock: ReturnType<typeof mockSupabaseClient>,
  run: Record<string, unknown>,
  updated: unknown = { id: assignmentId },
) {
  const write = chain(updated);
  mock.from.mockReturnValueOnce(owned()).mockReturnValueOnce(chain(run)).mockReturnValueOnce(write);
  return write;
}

/** One `assignment_questions` row as the service reads it (#1173, R16): the published snapshot
 * carries the type, and an open item stays outside the denominator until a teacher grades it. */
const publishedItem = (questionId: string, points: number, type: 'mcq' | 'open') => ({
  question_id: questionId,
  points,
  snapshot: { id: questionId, content: questionId, type },
});

describe('TeacherAssignmentService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: TeacherAssignmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    serviceRole.client = mock;
    service = new TeacherAssignmentService(() => Promise.resolve(mock));
  });

  /** Ownership, then the one read that decides the freeze, then whatever the write returns. */
  function mockRun(row: Record<string, unknown>, written: Record<string, unknown> = {}) {
    const write = chain({ id: assignmentId, ...written });
    mock.from
      .mockReturnValueOnce(chain({ id: assignmentId, created_by: userId, organization_id: orgId }))
      .mockReturnValueOnce(chain(row))
      .mockReturnValue(write);
    return write;
  }

  describe('create', () => {
    it('creates an assignment successfully', async () => {
      const dbRow = { id: assignmentId, title: 'Quiz 1', organization_id: orgId };
      const createChain = chain(dbRow);
      mock.from.mockReturnValue(createChain);

      const result = await service.create(
        {
          title: 'Quiz 1',
          shuffleQuestions: true,
          shuffleAnswers: false,
          showResults: false,
          maxAttempts: 1,
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(createChain.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          organization_id: orgId,
          created_by: userId,
          title: 'Quiz 1',
          shuffle_questions: true,
          max_attempts: 1,
        }),
      );
      if (result.success) {
        expect(result.data).toEqual(dbRow);
      }
    });

    it('refuses a quiz copy whose item is retired or deleted with a code of its own (#1171, #1185)', async () => {
      mock.from
        .mockReturnValueOnce(chain([{ question_id: 'q-1', order_index: 0, points: 1 }]))
        .mockReturnValueOnce(chain([])) // the item is no longer open
        .mockReturnValue(chain({ id: assignmentId }));

      const result = await service.create(
        {
          title: 'From a quiz',
          shuffleQuestions: true,
          shuffleAnswers: false,
          showResults: false,
          maxAttempts: 1,
          quizId: 'quiz-1',
        },
        ctx,
      );

      expect(result).toEqual({ success: false, error: 'QUESTION_NOT_OPEN' });
      // The quiz rows and the open-items check only: nothing was created.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('returns FORBIDDEN without an active org and never queries (row 11b)', async () => {
      // The mock resolves, so a removed guard fails the assertions below instead of crashing.
      mock.from.mockReturnValue(chain({ id: assignmentId }));

      const result = await service.create(
        {
          title: 'Quiz 1',
          shuffleQuestions: true,
          shuffleAnswers: false,
          showResults: false,
          maxAttempts: 1,
        },
        { ...ctx, activeOrgId: null },
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('FORBIDDEN');
      expect(mock.from).not.toHaveBeenCalled();
    });

    it('returns INTERNAL_SERVER on DB error', async () => {
      mock.from.mockReturnValue({
        insert: vi.fn(() => ({
          select: vi.fn(() => ({
            single: vi
              .fn()
              .mockResolvedValue({ data: null, error: { message: 'DB error', code: 'XXX' } }),
          })),
        })),
      });

      const result = await service.create(
        {
          title: 'Quiz 1',
          shuffleQuestions: true,
          shuffleAnswers: false,
          showResults: false,
          maxAttempts: 1,
        },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('getById', () => {
    const assignment = {
      id: assignmentId,
      title: 'Quiz 1',
      created_by: userId,
      organization_id: orgId,
      status: 'draft',
      assignment_questions: [],
    };

    it('returns assignment when owned by user', async () => {
      mock.from.mockReturnValue(chain(assignment));

      const result = await service.getById(assignmentId, ctx);

      expect(result.success).toBe(true);
      // A draft also carries the composer's cross-class forecast (R3); it is counts only.
      if (result.success)
        expect(result.data).toEqual({
          ...assignment,
          exposure: { openItemCount: 0, outsideStudentCount: 0 },
          // R8: the draft's per-class pre-exposure warning; empty when nothing is burnt.
          preExposure: [],
        });
    });

    it('returns assignment for org scope', async () => {
      const otherUserAssignment = { ...assignment, created_by: 'other-user' };
      mock.from.mockReturnValue(chain(otherUserAssignment));

      const result = await service.getById(assignmentId, withOrgScope());

      expect(result.success).toBe(true);
      if (result.success)
        expect(result.data).toEqual({
          ...otherUserAssignment,
          exposure: { openItemCount: 0, outsideStudentCount: 0 },
          preExposure: [],
        });
    });

    it('returns NOT_FOUND when no assignment', async () => {
      mock.from.mockReturnValue(chain(null));

      const result = await service.getById(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns FORBIDDEN when not owner and no org scope', async () => {
      mock.from.mockReturnValue(
        chain({ ...assignment, created_by: 'other-user', organization_id: orgId }),
      );

      const result = await service.getById(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('FORBIDDEN');
    });

    it('returns FORBIDDEN when org scope but wrong org', async () => {
      mock.from.mockReturnValue(
        chain({ ...assignment, created_by: 'other-user', organization_id: 'other-org' }),
      );

      const result = await service.getById(assignmentId, withOrgScope());

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('FORBIDDEN');
    });

    it('returns INTERNAL_SERVER on DB error', async () => {
      const dbError = vi.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } });
      mock.from.mockReturnValue({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({ single: dbError, maybeSingle: dbError })),
        })),
      });

      const result = await service.getById(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('list', () => {
    const listRows = [
      { id: assignmentId, title: 'Quiz 1', created_by: userId, organization_id: orgId },
    ];

    it('returns assignments for org scope', async () => {
      const listChain = chain(listRows);
      mock.from.mockReturnValue(listChain);

      const result = await service.list(withOrgScope());

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual(listRows);
      // The org branch scopes the read to the active org, not to the caller.
      expect(listChain.eq).toHaveBeenCalledWith('organization_id', orgId);
    });

    it('returns assignments filtered by owner', async () => {
      const listChain = chain(listRows);
      mock.from.mockReturnValue(listChain);

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual(listRows);
      expect(listChain.eq).toHaveBeenCalledWith('created_by', userId);
    });

    it('widens a group-scope read to the runs authored or targeting a taught class', async () => {
      const authoredRows = [
        {
          id: 'a-authored',
          title: 'Mine',
          created_by: userId,
          organization_id: orgId,
          created_at: '2026-01-02T00:00:00.000Z',
        },
      ];
      const targetedRows = [
        {
          id: 'a-targeted',
          title: 'Colleague',
          created_by: 'colleague',
          organization_id: orgId,
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ];
      const targets = chain([{ assignment_id: 'a-targeted' }]);
      const authoredChain = chain(authoredRows);
      const targetedChain = chain(targetedRows);
      mock.from
        .mockReturnValueOnce(targets)
        .mockReturnValueOnce(authoredChain)
        .mockReturnValueOnce(targetedChain);

      const result = await service.list(withGroupScope({ 'g-taught': 'teacher' }));

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual([...authoredRows, ...targetedRows]);
      // The taught class's runs are resolved from the target table, then merged with
      // the caller's authored runs inside the active org.
      expect(targets.in).toHaveBeenCalledWith('group_id', ['g-taught']);
      expect(authoredChain.eq).toHaveBeenCalledWith('organization_id', orgId);
      expect(authoredChain.eq).toHaveBeenCalledWith('created_by', userId);
      expect(targetedChain.eq).toHaveBeenCalledWith('organization_id', orgId);
      expect(targetedChain.in).toHaveBeenCalledWith('id', ['a-targeted']);
      // The org conjunct stays: the group arm lives inside the active org.
    });

    it('fetches targeted runs in URL-sized batches and merges them by id', async () => {
      const targetedIds = Array.from({ length: 250 }, (_, index) => `a${index}`);
      const targetedRows = targetedIds.map((id, index) => ({
        id,
        title: `Colleague ${id}`,
        created_by: 'colleague',
        organization_id: orgId,
        created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      }));
      const authoredOnly = {
        id: 'authored-only',
        title: 'Mine',
        created_by: userId,
        organization_id: orgId,
        created_at: '2027-01-01T00:00:00.000Z',
      };
      // `a5` arrives in both arms: authored here, targeted in the colleague's rows. The
      // merge must return it once, from the targeted arm (fetched last).
      const a5 = targetedRows[5];
      if (!a5) throw new Error('expected a5 in the targeted rows');
      const authoredRows = [
        authoredOnly,
        { ...a5, created_by: userId, created_at: '2026-06-01T00:00:00.000Z' },
      ];

      const chunks: string[][] = [];
      mock.from.mockImplementation((table: string) => {
        if (table === 'assignment_targets') {
          return chain(targetedIds.map((assignment_id) => ({ assignment_id })));
        }
        let ids: Set<string> | null = null;
        let author: string | null = null;
        const rowChain = chain([...authoredRows, ...targetedRows]);
        rowChain.eq = vi.fn((column: string, value: unknown) => {
          if (column === 'created_by') author = String(value);
          return rowChain;
        });
        rowChain.in = vi.fn((column: string, values: unknown) => {
          const idArgument = Array.isArray(values)
            ? values.filter((value): value is string => typeof value === 'string')
            : [];
          chunks.push(idArgument);
          ids = new Set(idArgument);
          return rowChain;
        });
        rowChain.then = ((onFulfilled, onRejected) =>
          Promise.resolve({
            data: [...authoredRows, ...targetedRows].filter(
              (row) =>
                (ids === null || ids.has(row.id)) && (author === null || row.created_by === author),
            ),
            error: null,
          }).then(onFulfilled, onRejected)) as QueryChain['then'];
        return rowChain;
      });

      const result = await service.list(withGroupScope({ 'g-taught': 'teacher' }));

      expect(result.success).toBe(true);
      const fetchCount = mock.from.mock.calls.filter(([table]) => table === 'teacher_assignments');
      expect(fetchCount.length, 'authored arm plus one fetch per chunk').toBeGreaterThan(1);
      expect(chunks.length, 'the id list is split').toBeGreaterThan(1);
      for (const ids of chunks) expect(ids.length).toBeLessThanOrEqual(200);

      const merged = result.success ? asJson<Array<{ id: string }>>(result.data) : [];
      const ids = merged.map((row) => row.id);
      expect(ids).toHaveLength(new Set(ids).size);
      expect(new Set(ids)).toEqual(new Set([...targetedIds, authoredOnly.id]));

      const expected = new Map(authoredRows.map((row) => [row.id, row]));
      for (const row of targetedRows) expected.set(row.id, row);
      expect(ids).toEqual(
        [...expected.values()]
          .toSorted((a, b) => b.created_at.localeCompare(a.created_at))
          .map((row) => row.id),
      );
    });

    it('falls back to the author filter when the caller teaches no class', async () => {
      const listChain = chain(listRows);
      mock.from.mockReturnValue(listChain);

      const result = await service.list(withGroupScope({}, []));

      expect(result.success).toBe(true);
      // Nothing taught: no target query, no `id.in.()` arm, just their own runs.
      expect(mock.from.mock.calls.map(([table]: [string]) => table)).toEqual([
        'teacher_assignments',
      ]);
      expect(listChain.eq).toHaveBeenCalledWith('created_by', userId);
      expect(listChain.or).not.toHaveBeenCalled();
    });

    it('keeps an own-scope caller on the author filter even when they teach a class', async () => {
      const listChain = chain(listRows);
      mock.from.mockReturnValue(listChain);

      const result = await service.list({
        ...ctx,
        groupIds: ['g-taught'],
        groupRoles: { 'g-taught': 'teacher' },
        permissionScopes: { 'assignment.read': 'own' },
      });

      expect(result.success).toBe(true);
      expect(mock.from.mock.calls.map(([table]: [string]) => table)).toEqual([
        'teacher_assignments',
      ]);
      expect(listChain.eq).toHaveBeenCalledWith('created_by', userId);
      expect(listChain.or).not.toHaveBeenCalled();
    });

    it('does not widen to a class the caller is merely a member of', async () => {
      const listChain = chain(listRows);
      mock.from.mockReturnValue(listChain);

      // `ctx.groupIds` contains the class — the membership is real — but the
      // caller is its `member`, not its teacher (ADR-0015 §4.3).
      const result = await service.list(withGroupScope({ 'g-member': 'member' }, ['g-member']));

      expect(result.success).toBe(true);
      expect(mock.from).not.toHaveBeenCalledWith('assignment_targets');
      expect(listChain.or).not.toHaveBeenCalled();
      expect(listChain.eq).toHaveBeenCalledWith('created_by', userId);
    });

    it('returns empty array when no assignments', async () => {
      mock.from.mockReturnValue(chain([]));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual([]);
    });

    it('returns INTERNAL_SERVER on DB error', async () => {
      mock.from.mockReturnValue(failingChain({ code: 'XX000', message: 'DB error' }));

      const result = await service.list(ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('update', () => {
    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.update(assignmentId, { title: 'Updated' }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns INTERNAL_SERVER on DB error', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue({
          update: vi.fn(() => ({
            eq: vi.fn(() => ({
              select: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } }),
              })),
            })),
          })),
        });

      const result = await service.update(assignmentId, { title: 'Updated' }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });

    describe('unseenOnly (R8)', () => {
      it('refuses to flip the sampling mode on a published run', async () => {
        mock.from
          .mockReturnValueOnce(
            chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
          )
          .mockReturnValueOnce(chain({ status: 'published', unseen_only: false }));

        const result = await service.update(assignmentId, { unseenOnly: true }, ctx);

        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toBe('ASSESSMENT_LIVE');
        // Ownership and the mode read only: the refused edit never reaches the write.
        expect(mock.from).toHaveBeenCalledTimes(2);
      });

      it('accepts a save that re-sends the mode the run already has', async () => {
        const updated = { id: assignmentId, title: 'T', unseen_only: true };
        mock.from
          .mockReturnValueOnce(
            chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
          )
          .mockReturnValueOnce(chain({ status: 'published', unseen_only: true }))
          .mockReturnValue(chain(updated));

        const result = await service.update(assignmentId, { title: 'T', unseenOnly: true }, ctx);

        expect(result.success).toBe(true);
      });

      it('lets a draft choose the mode', async () => {
        const updated = { id: assignmentId, unseen_only: true };
        mock.from
          .mockReturnValueOnce(
            chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
          )
          .mockReturnValueOnce(chain({ status: 'draft', unseen_only: false }))
          .mockReturnValue(chain(updated));

        const result = await service.update(assignmentId, { unseenOnly: true }, ctx);

        expect(result.success).toBe(true);
      });
    });

    describe('sampling rules frozen at publish (#1300)', () => {
      const stored = {
        unseen_only: false,
        allow_same_item_retake: false,
        attempt_item_count: 2,
      };

      it.each([
        ['the unseen-only mode', { unseenOnly: true }],
        ['the same-item retake flag', { allowSameItemRetake: true }],
        ['the item count', { attemptItemCount: 5 }],
        ['the item count back to the whole pool', { attemptItemCount: null }],
      ])('refuses to change %s on a published run', async (_label, patch) => {
        mockRun({ status: 'published', ...stored });

        const result = await service.update(assignmentId, patch, ctx);

        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toBe('ASSESSMENT_LIVE');
        // Ownership and the one read only: the refused edit never reaches the write.
        expect(mock.from).toHaveBeenCalledTimes(2);
      });

      it('refuses when only one of several sampling fields changes', async () => {
        mockRun({ status: 'published', ...stored });

        const result = await service.update(
          assignmentId,
          { title: 'T', unseenOnly: false, allowSameItemRetake: true, attemptItemCount: 2 },
          ctx,
        );

        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toBe('ASSESSMENT_LIVE');
      });

      it('accepts a save that re-sends every stored sampling value', async () => {
        const write = mockRun({ status: 'published', ...stored });

        const result = await service.update(
          assignmentId,
          {
            title: 'New title',
            unseenOnly: false,
            allowSameItemRetake: false,
            attemptItemCount: 2,
          },
          ctx,
        );

        expect(result.success).toBe(true);
        expect(write.update).toHaveBeenCalled();
      });

      it('accepts re-sending the whole pool (a stored null count)', async () => {
        mockRun({ status: 'published', ...stored, attempt_item_count: null });

        const result = await service.update(assignmentId, { attemptItemCount: null }, ctx);

        expect(result.success).toBe(true);
      });

      it('does not read the run for a save that names no sampling field', async () => {
        mock.from
          .mockReturnValueOnce(
            chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
          )
          .mockReturnValue(chain({ id: assignmentId, title: 'T' }));

        const result = await service.update(assignmentId, { title: 'T' }, ctx);

        expect(result.success).toBe(true);
        // Ownership, then straight to the write.
        expect(mock.from).toHaveBeenCalledTimes(2);
      });

      it('lets a draft change every sampling rule, including clearing the count', async () => {
        const write = mockRun({ status: 'draft', ...stored });

        const result = await service.update(
          assignmentId,
          { unseenOnly: true, allowSameItemRetake: true, attemptItemCount: null },
          ctx,
        );

        expect(result.success).toBe(true);
        expect(write.update).toHaveBeenCalledWith(
          expect.objectContaining({
            unseen_only: true,
            allow_same_item_retake: true,
            attempt_item_count: null,
          }),
        );
      });
    });

    describe('deadline (R12/R20, #1191)', () => {
      it("refuses a live run's deadline at or before now, naming the field", async () => {
        deadlineFixture(mock, liveRun());

        const result = await service.update(
          assignmentId,
          { deadline: new Date(Date.now() - 60_000).toISOString() },
          ctx,
        );

        expect(result).toEqual({
          success: false,
          error: 'UNPROCESSABLE_ENTITY',
          details: [
            {
              code: 'custom',
              path: ['deadline'],
              message: 'VALIDATION_DEADLINE_END_IS_CLOSE',
            },
          ],
        });
        // Ownership, the window read, and nothing else: the refused edit never reaches the write.
        expect(mock.from).toHaveBeenCalledTimes(2);
      });

      it('accepts a live run shrinking to a future instant', async () => {
        const deadline = new Date(Date.now() + 3_600_000).toISOString();
        const updated = { id: assignmentId, deadline };
        const write = deadlineFixture(mock, liveRun(), updated);

        const result = await service.update(assignmentId, { deadline }, ctx);

        expect(result).toEqual({ success: true, data: updated });
        expect(write.update).toHaveBeenCalledWith(expect.objectContaining({ deadline }));
      });

      it('accepts a past deadline on a draft, where nothing is live yet', async () => {
        const deadline = new Date(Date.now() - 60_000).toISOString();
        const updated = { id: assignmentId, deadline };
        const write = deadlineFixture(mock, { ...liveRun(), status: 'draft' }, updated);

        const result = await service.update(assignmentId, { deadline }, ctx);

        expect(result).toEqual({ success: true, data: updated });
        expect(write.update).toHaveBeenCalledWith(expect.objectContaining({ deadline }));
      });

      it('refuses a deadline at or before the window start', async () => {
        const startTime = new Date(Date.now() + 86_400_000).toISOString();
        deadlineFixture(mock, {
          ...liveRun(),
          status: 'draft',
          start_time: startTime,
          deadline: null,
        });

        const result = await service.update(assignmentId, { deadline: startTime }, ctx);

        expect(result.success).toBe(false);
        if (!result.success) {
          expect(result.error).toBe('UNPROCESSABLE_ENTITY');
          expect(result.details).toEqual([
            { code: 'custom', path: ['deadline'], message: 'VALIDATION_INVALID_INPUT' },
          ]);
        }
      });
    });
  });

  describe('delete', () => {
    it('deletes assignment successfully', async () => {
      const deleteChain = chain(null);
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(deleteChain);

      const result = await service.delete(assignmentId, ctx);

      expect(result.success).toBe(true);
      expect(deleteChain.delete).toHaveBeenCalled();
      expect(deleteChain.eq).toHaveBeenCalledWith('id', assignmentId);
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.delete(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    // The DELETE policy asks `assignment.delete`; a role that may edit a run it
    // did not author is not therefore allowed to remove it (R4: the service
    // check is the same key as the policy, so the API and the table agree).
    it('requires assignment.delete for a run the caller did not author', async () => {
      const otherCtx: RequestContext = {
        ...ctx,
        userId: 'other-user-id',
        permissionScopes: { 'assignment.update': 'organization' },
      };
      mock.from.mockReturnValueOnce(
        chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
      );

      const refused = await service.delete(assignmentId, otherCtx);

      expect(refused.success).toBe(false);
      if (!refused.success) expect(refused.error).toBe('NOT_FOUND');
    });

    it('lets an org-scope assignment.delete holder remove a run it did not author', async () => {
      const deleteChain = chain(null);
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(deleteChain);
      const otherCtx: RequestContext = {
        ...ctx,
        userId: 'other-user-id',
        permissionScopes: { 'assignment.delete': 'organization' },
      };

      const result = await service.delete(assignmentId, otherCtx);

      expect(result.success).toBe(true);
      expect(deleteChain.delete).toHaveBeenCalled();
    });

    it('returns INTERNAL_SERVER on DB error', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue({
          delete: vi.fn(() => ({
            eq: vi.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } }),
          })),
        });

      const result = await service.delete(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('publish', () => {
    beforeEach(() => {
      exposureState.openItemCount = 0;
      exposureState.outsideStudentCount = 0;
    });

    it('publishes a complete run and records the seal scope', async () => {
      const update = publishFixture(mock);

      const result = await service.publish(
        assignmentId,
        { acknowledgeExposure: true, sealOrgWide: false },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(update.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'published', seal_org_wide: false }),
      );
    });

    it('refuses a run with no items, naming the field', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(
          chain({ status: 'draft', start_time: null, deadline: PUBLISH_DEADLINE, max_attempts: 1 }),
        )
        .mockReturnValueOnce(chain([{ group_id: 'g-1', student_id: null }]))
        .mockReturnValueOnce(chain([]));

      const result = await service.publish(assignmentId, { acknowledgeExposure: true }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe('UNPROCESSABLE_ENTITY');
        expect(result.details?.map((issue) => issue.path.join('.'))).toContain('items');
      }
    });

    it('refuses a second publish of an already published run', async () => {
      publishFixture(mock, { status: 'published' });

      const result = await service.publish(assignmentId, { acknowledgeExposure: true }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('ASSESSMENT_ALREADY_PUBLISHED');
    });

    it('requires the acknowledgement for cross-class exposure', async () => {
      exposureState.openItemCount = 2;
      exposureState.outsideStudentCount = 5;
      publishFixture(mock);

      const refused = await service.publish(assignmentId, {}, ctx);

      expect(refused.success).toBe(false);
      if (!refused.success) expect(refused.error).toBe('EXPOSURE_ACK_REQUIRED');
    });

    it('publishes an exposed run once it is sealed for the whole organisation', async () => {
      exposureState.openItemCount = 2;
      const update = publishFixture(mock);

      const result = await service.publish(assignmentId, { sealOrgWide: true }, ctx);

      expect(result.success).toBe(true);
      expect(update.update).toHaveBeenCalledWith(expect.objectContaining({ seal_org_wide: true }));
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.publish(assignmentId, {}, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('unpublish', () => {
    it('withdraws a scheduled run to draft', async () => {
      const draft = { id: assignmentId, status: 'draft' };
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'published', start_time: '2999-01-01T00:00:00.000Z' }))
        .mockReturnValue(chain(draft));

      const result = await service.unpublish(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data.status).toBe('draft');
    });

    it('refuses to withdraw a live run', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(
          chain({ status: 'published', start_time: '2026-01-01T00:00:00.000Z' }),
        );

      const result = await service.unpublish(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('ASSESSMENT_LIVE');
    });

    it('returns BAD_REQUEST when assignment is already draft', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(chain({ id: assignmentId, status: 'draft' }));

      const result = await service.unpublish(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('BAD_REQUEST');
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.unpublish(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('addQuestions', () => {
    it('adds new questions', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([{ id: 'q-1' }, { id: 'q-2' }]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValue(chain(null));

      const result = await service.addQuestions(assignmentId, { questionIds: ['q-1', 'q-2'] }, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual({ added: 2 });
    });

    it('refuses a retired or deleted question with a code of its own (#1171, #1185)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([{ id: 'q-1' }])) // q-2 is no longer open
        .mockReturnValue(chain(null));

      const result = await service.addQuestions(assignmentId, { questionIds: ['q-1', 'q-2'] }, ctx);

      expect(result).toEqual({ success: false, error: 'QUESTION_NOT_OPEN' });
      // Ownership, status, existing links and the open-items check: nothing was written.
      expect(mock.from).toHaveBeenCalledTimes(4);
    });

    it('skips already-added questions', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValueOnce(chain([{ question_id: 'q-1' }]))
        .mockReturnValueOnce(chain([{ id: 'q-2' }]))
        .mockReturnValueOnce(chain([{ order_index: 0 }]))
        .mockReturnValue(chain(null));

      const result = await service.addQuestions(assignmentId, { questionIds: ['q-1', 'q-2'] }, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual({ added: 1 });
    });

    it('returns success with 0 when all already exist', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValueOnce(chain([{ question_id: 'q-1' }]));

      const result = await service.addQuestions(assignmentId, { questionIds: ['q-1'] }, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual({ added: 0 });
    });

    it('refuses to change a published assignment (#1171 R13)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'published' }));

      const result = await service.addQuestions(assignmentId, { questionIds: ['q-1'] }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('ASSESSMENT_LIVE');
      // Ownership + status only: nothing is written.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.addQuestions(assignmentId, { questionIds: ['q-1'] }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('removeQuestion', () => {
    it('removes question successfully', async () => {
      const deleteChain = chain(null);
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValue(deleteChain);

      const result = await service.removeQuestion(assignmentId, 'q-1', ctx);

      expect(result.success).toBe(true);
      expect(deleteChain.delete).toHaveBeenCalled();
      expect(deleteChain.eq).toHaveBeenCalledWith('assignment_id', assignmentId);
      expect(deleteChain.eq).toHaveBeenCalledWith('question_id', 'q-1');
    });

    it('refuses to remove an item from a published assignment (#1171 R13)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'published' }));

      const result = await service.removeQuestion(assignmentId, 'q-1', ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('ASSESSMENT_LIVE');
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.removeQuestion(assignmentId, 'q-1', ctx);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('randomize', () => {
    it('selects random questions from bank source', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValueOnce(chain([{ id: 'q-1' }, { id: 'q-2' }]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValue(chain(null));

      const result = await service.randomize(
        assignmentId,
        { source: 'bank', sourceId: 'bank-1', count: 2 },
        ctx,
      );

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual({ added: 2 });
    });

    it('returns success with 0 when no available questions', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([{ order_index: 0 }]))
        .mockReturnValue(chain(null));

      const result = await service.randomize(assignmentId, { source: 'all', count: 5 }, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual({ added: 0 });
    });

    it('refuses to randomize into a published assignment (#1171 R13)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'published' }));

      const result = await service.randomize(assignmentId, { source: 'all', count: 5 }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('ASSESSMENT_LIVE');
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.randomize(assignmentId, { source: 'all', count: 5 }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('draws from the caller own questions when there is no active org (#148)', async () => {
      const questionsChain = chain([{ id: 'q-1' }]);

      mock.from
        .mockReturnValueOnce(chain({ id: assignmentId, created_by: userId, organization_id: null }))
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValueOnce(questionsChain)
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValue(chain(null));

      const result = await service.randomize(
        assignmentId,
        { source: 'all', count: 1 },
        { ...ctx, activeOrgId: null },
      );

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual({ added: 1 });
      expect(questionsChain.eq).toHaveBeenCalledWith('created_by', userId);
      // Strict personal: an org question of the same caller is another scope (#1710).
      expect(questionsChain.is).toHaveBeenCalledWith('organization_id', null);
      // `.or('organization_id.eq.null,…')` would be rejected by Postgres (22P02 → 500).
      expect(questionsChain.or).not.toHaveBeenCalled();
    });

    it('scopes the pool to the active org and the caller own questions (#148)', async () => {
      const questionsChain = chain([{ id: 'q-1' }]);

      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // not live
        .mockReturnValueOnce(questionsChain)
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([{ order_index: 0 }]))
        .mockReturnValue(chain(null));

      const result = await service.randomize(assignmentId, { source: 'all', count: 1 }, ctx);

      expect(result.success).toBe(true);
      expect(questionsChain.or).toHaveBeenCalledWith(
        `organization_id.eq.${orgId},created_by.eq.${userId}`,
      );
      expect(questionsChain.eq).not.toHaveBeenCalledWith('created_by', userId);
    });
  });

  describe('setTargets', () => {
    it('sets group and student targets', async () => {
      mock.from
        .mockReturnValueOnce(owned())
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(chain({ organization_id: orgId })) // the assignment's organisation
        .mockReturnValueOnce(chain(null, 1)) // the group is in it
        .mockReturnValueOnce(chain(null, 1)) // and so is the student
        .mockReturnValue(chain(null));

      const result = await service.setTargets(
        assignmentId,
        { groupIds: ['g-1'], studentIds: ['s-1'] },
        ctx,
      );

      expect(result.success).toBe(true);
    });

    it('refuses a group of another organisation and writes nothing (#235)', async () => {
      mock.from
        .mockReturnValueOnce(owned())
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(chain({ organization_id: orgId }))
        .mockReturnValueOnce(chain(null, 0)) // no group of this organisation matches
        .mockReturnValue(chain(null));

      const result = await service.setTargets(assignmentId, { groupIds: ['g-foreign'] }, ctx);

      expect(result).toMatchObject({ success: false, error: 'BAD_REQUEST' });
      const tables = mock.from.mock.calls.map(([table]: [string]) => table);
      expect(tables).not.toContain('assignment_targets');
    });

    it('refuses a student who is not in the assignment organisation', async () => {
      mock.from
        .mockReturnValueOnce(owned())
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(chain({ organization_id: orgId }))
        .mockReturnValueOnce(chain(null, 1)) // only one of the two is a member
        .mockReturnValue(chain(null));

      const result = await service.setTargets(
        assignmentId,
        { studentIds: ['s-1', 's-foreign'] },
        ctx,
      );

      expect(result).toMatchObject({ success: false, error: 'BAD_REQUEST' });
    });

    it('accepts a direct student target on a personal assignment (no organisation)', async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: assignmentId, created_by: userId, organization_id: null }))
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(chain({ organization_id: null }))
        .mockReturnValue(chain(null));

      const result = await service.setTargets(assignmentId, { studentIds: ['s-1'] }, ctx);

      expect(result.success).toBe(true);
      const tables = mock.from.mock.calls.map(([table]: [string]) => table);
      expect(tables).toContain('assignment_targets');
    });

    it("accepts a group target on a personal assignment when it is one of the caller's groups", async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: assignmentId, created_by: userId, organization_id: null }))
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(chain({ organization_id: null }))
        .mockReturnValueOnce(chain([{ organization_id: orgId }])) // the caller's organisations
        .mockReturnValueOnce(chain(null, 1)) // the group is in one of them
        .mockReturnValue(chain(null));

      const result = await service.setTargets(assignmentId, { groupIds: ['g-1'] }, ctx);

      expect(result.success).toBe(true);
    });

    it('refuses a group of another organisation on a personal assignment', async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: assignmentId, created_by: userId, organization_id: null }))
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(chain({ organization_id: null }))
        .mockReturnValueOnce(chain([{ organization_id: orgId }]))
        .mockReturnValueOnce(chain(null, 0))
        .mockReturnValue(chain(null));

      const result = await service.setTargets(assignmentId, { groupIds: ['g-foreign'] }, ctx);

      expect(result).toMatchObject({ success: false, error: 'BAD_REQUEST' });
      const tables = mock.from.mock.calls.map(([table]: [string]) => table);
      expect(tables).not.toContain('assignment_targets');
    });

    it('checks a long student list in chunks and sums the matches', async () => {
      const studentIds = Array.from({ length: 250 }, (_, i) => `s${i}`);
      mock.from
        .mockReturnValueOnce(owned())
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(chain({ organization_id: orgId }))
        .mockReturnValueOnce(chain(null, 200))
        .mockReturnValueOnce(chain(null, 50))
        .mockReturnValue(chain(null));

      const result = await service.setTargets(assignmentId, { studentIds }, ctx);

      expect(result.success).toBe(true);
      expect(mock.from.mock.calls.filter(([table]) => table === 'org_members')).toHaveLength(2);
    });

    it('refuses targets when the assignment read fails instead of treating it as personal', async () => {
      mock.from
        .mockReturnValueOnce(owned())
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(failingChain({ code: 'PGRST116', message: 'no rows' }))
        .mockReturnValue(chain(null));

      const result = await service.setTargets(assignmentId, { studentIds: ['s-1'] }, ctx);

      expect(result).toMatchObject({ success: false, error: 'BAD_REQUEST' });
      const tables = mock.from.mock.calls.map(([table]: [string]) => table);
      expect(tables).not.toContain('assignment_targets');
    });

    it('clears targets when no groups or students', async () => {
      const clearChain = chain(null);
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValue(clearChain);

      const result = await service.setTargets(assignmentId, {}, ctx);

      expect(result.success).toBe(true);
      // An empty target list clears the rows and withdraws the run to draft.
      expect(mock.from).toHaveBeenCalledWith('assignment_targets');
      expect(clearChain.delete).toHaveBeenCalled();
      expect(clearChain.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' }));
    });

    it('refuses to replace a cohort the delete could not remove', async () => {
      mock.from
        .mockReturnValueOnce(owned())
        .mockReturnValueOnce(chain({ status: 'draft' })) // the run is still editable
        .mockReturnValueOnce(chain([{ id: 't-1' }, { id: 't-2' }])) // rows the caller can see
        .mockReturnValueOnce(chain([{ id: 't-1' }])) // the DELETE policy admitted only one
        .mockReturnValue(chain(null));

      const result = await service.setTargets(assignmentId, {}, ctx);

      expect(result).toMatchObject({ success: false, error: 'FORBIDDEN' });
      // Two `assignment_targets` calls (the count and the delete), no insert.
      const targetCalls = mock.from.mock.calls.filter(
        ([table]: [string]) => table === 'assignment_targets',
      );
      expect(targetCalls).toHaveLength(2);
    });

    it('refuses every target change once the run is published (#1171, R20)', async () => {
      const statusChain = chain({ status: 'published' });
      mock.from
        .mockReturnValueOnce(owned())
        .mockReturnValueOnce(statusChain)
        .mockReturnValue(chain(null));

      const result = await service.setTargets(assignmentId, { groupIds: [] }, ctx);

      expect(result).toMatchObject({ success: false, error: 'ASSESSMENT_LIVE' });
      const tables = mock.from.mock.calls.map(([table]: [string]) => table);
      expect(tables).not.toContain('assignment_targets');
      expect(statusChain.update, 'the status is never touched').not.toHaveBeenCalled();
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.setTargets(assignmentId, { groupIds: ['g-1'] }, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('getResults', () => {
    const attempts = [
      {
        id: 'attempt-1',
        assignment_id: assignmentId,
        user_id: 'student-1',
        score: 8,
        total_questions: 10,
        user: { id: 'student-1', email: 's@t.com', full_name: 'Student' },
      },
    ];

    it('returns attempts for assignment', async () => {
      linkRows.rows = [];
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(chain(attempts));

      const result = await service.getResults(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const data = asJson<{
          attempts: unknown[];
          fairness: { respondents: number; minRespondents: number; items: unknown[] };
        }>(result.data);
        expect(data.attempts).toHaveLength(1);
        // R9: the fairness block counts the cohort, and no bound item means no cells.
        expect(data.fairness).toMatchObject({ respondents: 1, minRespondents: 5, items: [] });
      }
    });

    it('returns empty array when no attempts', async () => {
      linkRows.rows = [];
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(chain([]));

      const result = await service.getResults(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(asJson<{ attempts: unknown[] }>(result.data).attempts).toEqual([]);
      }
    });

    it('resolves a choice answer to its published option text (#1238)', async () => {
      const attempt = {
        ...attempts[0],
        quiz_answers: [
          {
            question_id: 'q-1',
            selected_option_id: 'option-a',
            text_answer: null,
            teacher_points: null,
            teacher_feedback: null,
          },
          {
            question_id: 'q-2',
            selected_option_id: null,
            text_answer: null,
            teacher_points: null,
            teacher_feedback: null,
          },
        ],
      };
      vi.mocked(readAssignmentSnapshots).mockResolvedValueOnce({
        success: true,
        data: new Map([
          [
            'q-1',
            {
              id: 'q-1',
              content: 'Which planet is closest?',
              type: 'mcq',
              question_answers: [
                {
                  id: 'option-a',
                  content: 'Merkury',
                  order_index: 0,
                  match_group: null,
                  match_side: null,
                },
              ],
            },
          ],
        ]),
      });
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(chain([attempt]));

      const result = await service.getResults(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      const [row] = asJson<{
        attempts: Array<{ quiz_answers: Array<{ selected_option_content: string | null }> }>;
      }>(result.data).attempts;
      expect(row?.quiz_answers[0]?.selected_option_content).toBe('Merkury');
      expect(row?.quiz_answers[1]?.selected_option_content, 'a skipped answer has no option').toBe(
        null,
      );
    });

    it('adds a spelling distance hint only to an incorrect spelling answer', async () => {
      linkRows.rows = [];
      const attempt = {
        ...attempts[0],
        quiz_answers: [
          {
            question_id: 'q-spell-wrong',
            text_answer: 'hous',
            is_correct: false,
            teacher_points: null,
            teacher_feedback: null,
          },
          {
            question_id: 'q-spell-right',
            text_answer: 'home',
            is_correct: true,
            teacher_points: null,
            teacher_feedback: null,
          },
          {
            question_id: 'q-mcq-wrong',
            selected_option_id: 'option-b',
            text_answer: null,
            is_correct: false,
            teacher_points: null,
            teacher_feedback: null,
          },
        ],
      };
      vi.mocked(readAssignmentSnapshots).mockResolvedValueOnce({
        success: true,
        data: new Map([
          [
            'q-spell-wrong',
            { id: 'q-spell-wrong', content: 'dom', type: 'spelling', question_answers: [] },
          ],
          [
            'q-spell-right',
            { id: 'q-spell-right', content: 'dom', type: 'spelling', question_answers: [] },
          ],
          ['q-mcq-wrong', { id: 'q-mcq-wrong', content: 'Q?', type: 'mcq', question_answers: [] }],
        ]),
      });
      vi.mocked(readAssignmentSnapshotKeys).mockResolvedValueOnce(
        new Map([
          [
            'q-spell-wrong',
            {
              explanation: null,
              modelAnswer: null,
              correctOptionIds: [],
              acceptedAnswers: ['house', 'home'],
            },
          ],
          [
            'q-spell-right',
            {
              explanation: null,
              modelAnswer: null,
              correctOptionIds: [],
              acceptedAnswers: ['house', 'home'],
            },
          ],
        ]),
      );
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(chain([attempt]));

      const result = await service.getResults(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      const rows = asJson<{
        attempts: Array<{ quiz_answers: Array<Record<string, unknown>> }>;
      }>(result.data).attempts[0]?.quiz_answers;
      expect(rows[0]).toMatchObject({ spelling_closeness: 'almost', closest_spelling: 'house' });
      expect(rows[1]).not.toHaveProperty('spelling_closeness');
      expect(rows[2]).not.toHaveProperty('spelling_closeness');
    });

    it('lists the auto-graded items, never the open one (#1301)', async () => {
      linkRows.rows = [];
      vi.mocked(readAssignmentSnapshots).mockResolvedValueOnce({
        success: true,
        data: new Map(
          ['mcq', 'true_false', 'open'].map((type) => [
            `q-${type}`,
            { id: `q-${type}`, content: type, type, question_answers: [] },
          ]),
        ),
      });
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(chain(attempts));

      const result = await service.getResults(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (!result.success) return;
      // The per-question page hides its grading fields for exactly these ids.
      expect(asJson<{ auto_graded_item_ids: string[] }>(result.data).auto_graded_item_ids).toEqual([
        'q-mcq',
        'q-true_false',
      ]);
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.getResults(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('getStudentAnswers', () => {
    const attempt = {
      id: 'attempt-1',
      assignment_id: assignmentId,
      user_id: 'student-1',
      quiz_attempt_questions: [],
      quiz_answers: [],
      assignment_answer_images: [],
    };

    it('returns student answers', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain(attempt))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([]));

      const result = await service.getStudentAnswers(assignmentId, 'attempt-1', ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(asJson<{ id: string }>(result.data).id).toBe('attempt-1');
    });

    it('loads the requested attempt when the student has two attempts (#1062)', async () => {
      const attempts = attemptRowsChain([
        {
          ...attempt,
          id: 'attempt-1',
          quiz_answers: [{ id: 'answer-1', question_id: 'q-open' }],
        },
        {
          ...attempt,
          id: 'attempt-2',
          quiz_answers: [{ id: 'answer-2', question_id: 'q-open' }],
        },
      ]);

      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(attempts)
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([]));

      const result = await service.getStudentAnswers(assignmentId, 'attempt-2', ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const loaded = asJson<{ id: string; quiz_answers: Array<{ id: string }> }>(result.data);
        expect(loaded.id).toBe('attempt-2');
        expect(loaded.quiz_answers.map((answer) => answer.id)).toEqual(['answer-2']);
      }
      // The attempt id alone must not resolve: `assignment_id` is the IDOR guard.
      expect(attempts.eq).toHaveBeenCalledWith('assignment_id', assignmentId);
    });

    it('returns NOT_FOUND for an attempt of another assignment (#1062)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(
          attemptRowsChain([
            { ...attempt, id: 'attempt-foreign', assignment_id: 'assignment-other' },
          ]),
        )
        .mockReturnValue(chain([]));

      const result = await service.getStudentAnswers(assignmentId, 'attempt-foreign', ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('attaches the per-question maximum and null for a removed question (#169)', async () => {
      const gradedAttempt = {
        ...attempt,
        quiz_attempt_questions: [
          { question_id: 'q-open', order_index: 0, question: { id: 'q-open' } },
          { question_id: 'q-gone', order_index: 1, question: { id: 'q-gone' } },
        ],
      };

      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValueOnce(chain(gradedAttempt))
        .mockReturnValueOnce(chain([{ question_id: 'q-open', points: 2 }]))
        .mockReturnValueOnce(chain([]));

      const result = await service.getStudentAnswers(assignmentId, 'attempt-1', ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const rows = asJson<{ quiz_attempt_questions: Array<{ max_points: number | null }> }>(
          result.data,
        ).quiz_attempt_questions;
        expect(rows.map((q) => q.max_points)).toEqual([2, null]);
      }
    });

    it('returns NOT_FOUND when no attempt', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
        )
        .mockReturnValue(chain(null));

      const result = await service.getStudentAnswers(assignmentId, 'attempt-1', ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.getStudentAnswers(assignmentId, 'attempt-1', ctx);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });

  /** The results-list row of one attempt, as the table reads it. */
  async function resultsRow(attempt: Record<string, unknown>) {
    mock.from
      .mockReturnValueOnce(ownedAssignment())
      .mockReturnValueOnce(chain([attempt]))
      .mockReturnValue(chain([]));
    const result = await service.getResults(assignmentId, ctx);
    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    return asJson<{ graded: boolean; pending_grades: number }>(
      asJson<{ attempts: unknown[] }>(result.data).attempts[0],
    );
  }

  describe('derived grading status (#1069)', () => {
    const completedAt = '2026-11-16T09:00:00.000Z';

    /** One closed item plus one open one, the open answer carrying the grade under test. */
    const mixedAttempt = (teacherPoints: number | null) => ({
      id: 'attempt-1',
      user_id: 'student-1',
      completed_at: completedAt,
      graded_at: null,
      quiz_attempt_questions: [{ question_id: 'q-mcq' }, { question_id: 'q-open' }],
      quiz_answers: [
        { question_id: 'q-mcq', selected_option_id: 'o-1', teacher_points: null },
        { question_id: 'q-open', selected_option_id: null, teacher_points: teacherPoints },
      ],
    });

    /** Two open items; `graded_at` is already stamped by the first of them. */
    const twoOpenAttempt = (points: [number | null, number | null]) => ({
      id: 'attempt-1',
      user_id: 'student-1',
      completed_at: completedAt,
      graded_at: '2026-11-16T10:00:00.000Z',
      quiz_attempt_questions: [{ question_id: 'q-open-a' }, { question_id: 'q-open-b' }],
      quiz_answers: [
        { question_id: 'q-open-a', selected_option_id: null, teacher_points: points[0] },
        { question_id: 'q-open-b', selected_option_id: null, teacher_points: points[1] },
      ],
    });

    it('reads an all-auto-graded attempt as graded, with no manual grade (#1069)', async () => {
      stubSnapshots([['q-mcq', 'mcq']]);

      const row = await resultsRow({
        id: 'attempt-1',
        user_id: 'student-1',
        completed_at: completedAt,
        graded_at: null,
        quiz_attempt_questions: [{ question_id: 'q-mcq' }],
        quiz_answers: [{ question_id: 'q-mcq', selected_option_id: 'o-1', teacher_points: null }],
      });

      expect(row).toMatchObject({ graded: true, pending_grades: 0 });
    });

    it('keeps a mixed attempt submitted until its open answer is graded (#1069)', async () => {
      stubSnapshots([
        ['q-mcq', 'mcq'],
        ['q-open', 'open'],
      ]);
      expect(await resultsRow(mixedAttempt(null))).toMatchObject({
        graded: false,
        pending_grades: 1,
      });

      stubSnapshots([
        ['q-mcq', 'mcq'],
        ['q-open', 'open'],
      ]);
      expect(await resultsRow(mixedAttempt(2))).toMatchObject({
        graded: true,
        pending_grades: 0,
      });
    });

    it('stays submitted until the last of two open answers is graded (#1069)', async () => {
      stubSnapshots([
        ['q-open-a', 'open'],
        ['q-open-b', 'open'],
      ]);
      // `graded_at` is already stamped: it records the first manual grade, not the status.
      expect(await resultsRow(twoOpenAttempt([1, null]))).toMatchObject({
        graded: false,
        pending_grades: 1,
      });

      stubSnapshots([
        ['q-open-a', 'open'],
        ['q-open-b', 'open'],
      ]);
      expect(await resultsRow(twoOpenAttempt([1, 1]))).toMatchObject({
        graded: true,
        pending_grades: 0,
      });
    });

    it('does not hold the attempt open for a skipped open item (#1069)', async () => {
      stubSnapshots([
        ['q-mcq', 'mcq'],
        ['q-open', 'open'],
      ]);

      const row = await resultsRow({
        id: 'attempt-1',
        user_id: 'student-1',
        completed_at: completedAt,
        graded_at: null,
        quiz_attempt_questions: [{ question_id: 'q-mcq' }, { question_id: 'q-open' }],
        // The student skipped the open item: there is no answer row to grade.
        quiz_answers: [{ question_id: 'q-mcq', selected_option_id: 'o-1', teacher_points: null }],
      });

      expect(row).toMatchObject({ graded: true, pending_grades: 0 });
    });

    it('is not graded while the attempt is still running (#1069)', async () => {
      stubSnapshots([['q-mcq', 'mcq']]);

      const row = await resultsRow({
        id: 'attempt-1',
        user_id: 'student-1',
        completed_at: null,
        graded_at: null,
        quiz_attempt_questions: [{ question_id: 'q-mcq' }],
        quiz_answers: [],
      });

      expect(row).toMatchObject({ graded: false, pending_grades: 0 });
    });

    it('reports the same state on the grading header (#1069)', async () => {
      stubSnapshots([['q-open', 'open']]);
      mock.from
        .mockReturnValueOnce(ownedAssignment())
        .mockReturnValueOnce(
          chain({
            id: 'attempt-1',
            assignment_id: assignmentId,
            user_id: 'student-1',
            completed_at: completedAt,
            graded_at: null,
            quiz_attempt_questions: [{ question_id: 'q-open', order_index: 0 }],
            quiz_answers: [{ question_id: 'q-open', teacher_points: null }],
            assignment_answer_images: [],
          }),
        )
        .mockReturnValueOnce(chain([{ question_id: 'q-open', points: 2 }]));

      const result = await service.getStudentAnswers(assignmentId, 'attempt-1', ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(asJson<{ graded: boolean; pending_grades: number }>(result.data)).toMatchObject({
          graded: false,
          pending_grades: 1,
        });
      }
    });

    /**
     * An open item answered with a photo only: the submission marks it skipped, so it has no
     * answer row, and the photo is its own record (#1303).
     */
    const photoOnlyAttempt = (overrides: Record<string, unknown> = {}) => ({
      id: 'attempt-1',
      assignment_id: assignmentId,
      user_id: 'student-1',
      score: 0,
      total_questions: 1,
      total_points: 0,
      completed_at: completedAt,
      graded_at: null,
      user: null,
      quiz_attempt_questions: [{ question_id: 'q-open', order_index: 0 }],
      quiz_answers: [],
      assignment_answer_images: [{ question_id: 'q-open' }],
      ...overrides,
    });

    it('waits for a grade on an open item answered with a photo only (#1303)', async () => {
      stubSnapshots([['q-open', 'open']]);

      expect(await resultsRow(photoOnlyAttempt())).toMatchObject({
        graded: false,
        pending_grades: 1,
      });
    });

    it('stops waiting once the photo-only item has points, zero included (#1303)', async () => {
      stubSnapshots([['q-open', 'open']]);

      const row = await resultsRow(
        photoOnlyAttempt({ quiz_answers: [{ question_id: 'q-open', teacher_points: 0 }] }),
      );

      expect(row).toMatchObject({ graded: true, pending_grades: 0 });
    });

    it('ignores a photo on an auto-graded item and a photo of a running attempt (#1303)', async () => {
      stubSnapshots([['q-open', 'mcq']]);
      expect(await resultsRow(photoOnlyAttempt())).toMatchObject({
        graded: true,
        pending_grades: 0,
      });

      stubSnapshots([['q-open', 'open']]);
      expect(await resultsRow(photoOnlyAttempt({ completed_at: null }))).toMatchObject({
        graded: false,
        pending_grades: 0,
      });
    });

    it('says the same on the grading header for a photo-only item (#1303)', async () => {
      stubSnapshots([['q-open', 'open']]);
      mock.from
        .mockReturnValueOnce(ownedAssignment())
        .mockReturnValueOnce(chain(photoOnlyAttempt()))
        .mockReturnValueOnce(chain([{ question_id: 'q-open', points: 2 }]));

      const result = await service.getStudentAnswers(assignmentId, 'attempt-1', ctx);

      expect(result).toMatchObject({ success: true, data: { graded: false, pending_grades: 1 } });
    });

    it('exports a photo-only attempt as submitted, and reads the photos for that (#1303)', async () => {
      stubSnapshots([['q-open', 'open']]);
      const attempts = chain([photoOnlyAttempt()]);
      mock.from.mockReturnValueOnce(ownedAssignment()).mockReturnValueOnce(attempts);

      const result = await service.exportAnswers(assignmentId, undefined, ctx);

      expect(result).toMatchObject({ success: true, data: [{ status: 'submitted' }] });
      // The mock answers whatever is asked: the projection has to name the photos.
      expect(attempts.select).toHaveBeenCalledWith(
        expect.stringContaining('assignment_answer_images(question_id)'),
      );
    });

    it('exports the derived status, never `graded_at` (#1069)', async () => {
      stubSnapshots([
        ['q-mcq', 'mcq'],
        ['q-open', 'open'],
      ]);
      mock.from.mockReturnValueOnce(ownedAssignment()).mockReturnValueOnce(
        chain([
          {
            id: 'attempt-1',
            score: 5,
            total_questions: 5,
            total_points: 5,
            completed_at: completedAt,
            graded_at: null,
            user: null,
            quiz_attempt_questions: [{ question_id: 'q-mcq' }],
            quiz_answers: [{ question_id: 'q-mcq', teacher_points: null }],
          },
          {
            id: 'attempt-2',
            score: 4,
            total_questions: 5,
            total_points: 4,
            completed_at: completedAt,
            // A first manual grade landed, but the second open item still waits.
            graded_at: '2026-11-16T10:00:00.000Z',
            user: null,
            quiz_attempt_questions: [{ question_id: 'q-open' }],
            quiz_answers: [{ question_id: 'q-open', teacher_points: null }],
          },
        ]),
      );

      const result = await service.exportAnswers(assignmentId, undefined, ctx);

      expect(result.success).toBe(true);
      if (result.success)
        expect(result.data.map((row) => row.status)).toEqual(['graded', 'submitted']);
    });
  });

  const baseSetup = () => {
    mock.from.mockReturnValueOnce(
      chain({ id: assignmentId, created_by: userId, organization_id: orgId }),
    );
  };

  describe('gradeAnswer', () => {
    it('grades only the requested attempt when the student has two attempts (#1062)', async () => {
      const attemptUpdate = chain(null);
      const attempts = attemptRowsChain([
        { id: 'attempt-1', assignment_id: assignmentId, user_id: 'student-1', graded_at: null },
        { id: 'attempt-2', assignment_id: assignmentId, user_id: 'student-1', graded_at: null },
      ]);

      baseSetup();
      mock.from
        .mockReturnValueOnce(attempts)
        .mockReturnValueOnce(chain([{ question_id: 'q-open', points: 2 }]))
        .mockReturnValueOnce(chain([{ question_id: 'q-open' }])) // served
        .mockReturnValueOnce(chain({ id: 'answer-2' }))
        .mockReturnValueOnce(chain(null)) // student_answers update
        .mockReturnValueOnce(
          chain([{ question_id: 'q-open', is_correct: false, teacher_points: 2 }]),
        )
        .mockReturnValueOnce(attemptUpdate);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-2',
        { questionId: 'q-open', points: 2 },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(attemptUpdate.update).toHaveBeenCalledWith({
        score: 2,
        total_points: 2,
        graded_at: anyTimestamp,
      });
      expect(attemptUpdate.eq).toHaveBeenCalledWith('id', 'attempt-2');
      // The attempt id alone must not resolve: `assignment_id` is the IDOR guard.
      expect(attempts.eq).toHaveBeenCalledWith('assignment_id', assignmentId);
    });

    it('does not grade an attempt of another assignment (#1062)', async () => {
      baseSetup();
      mock.from
        .mockReturnValueOnce(
          attemptRowsChain([
            {
              id: 'attempt-foreign',
              assignment_id: 'assignment-other',
              user_id: 'student-1',
              graded_at: null,
            },
          ]),
        )
        .mockReturnValue(chain([]));

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-foreign',
        { questionId: 'q-open', points: 2 },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      // Ownership + the attempt read only: nothing was graded or scored.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('maps an attempt-read failure instead of reporting NOT_FOUND', async () => {
      baseSetup();
      mock.from
        .mockReturnValueOnce(failingChain({ code: 'XX000', message: 'connection reset' }))
        .mockReturnValue(chain([]));

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-open', points: 1 },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('updates existing answer grade and recomputes the attempt score', async () => {
      const attemptChain = chain({ id: 'attempt-1', user_id: 'student-1' });
      const pool = chain([
        { question_id: 'q-mcq', points: 1 },
        { question_id: 'q-open', points: 2 },
      ]);
      const servedChain = chain([{ question_id: 'q-mcq' }, { question_id: 'q-open' }]);
      const answersChain = chain([
        { question_id: 'q-mcq', is_correct: true, teacher_points: null },
        { question_id: 'q-open', is_correct: true, teacher_points: 2 },
      ]);
      const updateChain = chain(null);

      baseSetup();
      mock.from
        .mockReturnValueOnce(attemptChain)
        .mockReturnValueOnce(pool) // max points
        .mockReturnValueOnce(servedChain)
        .mockReturnValueOnce(chain({ id: 'answer-1' }))
        .mockReturnValueOnce(chain(null)) // student_answers upsert
        .mockReturnValueOnce(answersChain)
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-open', points: 2, feedback: 'Good' },
        ctx,
      );

      expect(result.success).toBe(true);
      // 1 auto-graded point + 2 manual points, out of the two items' 3.
      expect(updateChain.update).toHaveBeenCalledWith({
        score: 3,
        total_points: 3,
        graded_at: anyTimestamp,
      });
    });

    it.each(['mcq', 'true_false'])(
      'refuses a manual grade on a %s item before any write (#1301)',
      async (type) => {
        const link = { question_id: 'q-auto', points: 2, snapshot: { ...frozen('q-auto'), type } };

        baseSetup();
        mock.from
          .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
          .mockReturnValueOnce(chain([link]))
          .mockReturnValueOnce(chain([{ question_id: 'q-auto' }]));

        const result = await service.gradeAnswer(
          assignmentId,
          'attempt-1',
          { questionId: 'q-auto', points: 0 },
          ctx,
        );

        expect(result).toMatchObject({ success: false, error: 'UNPROCESSABLE_ENTITY' });
        // Ownership, attempt, assignment items and served set: no answer or score write.
        expect(mock.from).toHaveBeenCalledTimes(4);
      },
    );

    it('grades an item that was published as open (#1301)', async () => {
      const link = {
        question_id: 'q-open',
        points: 2,
        snapshot: { ...frozen('q-open'), type: 'open' },
      };
      const answerUpdate = chain(null);

      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(chain([link]))
        .mockReturnValueOnce(chain([{ question_id: 'q-open' }]))
        .mockReturnValueOnce(chain({ id: 'answer-1' }))
        .mockReturnValueOnce(answerUpdate)
        .mockReturnValueOnce(
          chain([{ question_id: 'q-open', is_correct: true, teacher_points: 2 }]),
        )
        .mockReturnValueOnce(chain(null));

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-open', points: 2 },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(answerUpdate.update).toHaveBeenCalledWith(
        expect.objectContaining({ teacher_points: 2 }),
      );
    });

    it('rejects points above the question maximum (#169)', async () => {
      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(chain([{ question_id: 'q-open', points: 2 }]))
        .mockReturnValueOnce(chain([{ question_id: 'q-open' }]));

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-open', points: 5 },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      // Rejected before any write: ownership, attempt, max-points and served-set lookups only.
      expect(mock.from).toHaveBeenCalledTimes(4);
    });

    it('accepts points equal to the question maximum (#169)', async () => {
      const attemptChain = chain({ id: 'attempt-1', user_id: 'student-1' });
      const servedChain = chain([{ question_id: 'q-open' }]);
      const answersChain = chain([{ question_id: 'q-open', is_correct: false, teacher_points: 2 }]);
      const updateChain = chain(null);

      baseSetup();
      mock.from
        .mockReturnValueOnce(attemptChain)
        .mockReturnValueOnce(chain([{ question_id: 'q-open', points: 2 }]))
        .mockReturnValueOnce(servedChain)
        .mockReturnValueOnce(chain({ id: 'answer-1' }))
        .mockReturnValueOnce(chain(null)) // student_answers update
        .mockReturnValueOnce(answersChain)
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-open', points: 2 },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(updateChain.update).toHaveBeenCalledWith({
        score: 2,
        total_points: 2,
        graded_at: anyTimestamp,
      });
    });

    it('puts a graded open item into the denominator (#1173)', async () => {
      const updateChain = chain(null);
      const items = [publishedItem('q-closed', 2, 'mcq'), publishedItem('q-open', 1, 'open')];

      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(chain(items)) // max points
        .mockReturnValueOnce(chain([{ question_id: 'q-closed' }, { question_id: 'q-open' }]))
        .mockReturnValueOnce(chain({ id: 'answer-1' }))
        .mockReturnValueOnce(chain(null)) // student_answers update
        .mockReturnValueOnce(
          chain([
            { question_id: 'q-open', question_type: 'open', is_correct: false, teacher_points: 1 },
            {
              question_id: 'q-closed',
              question_type: 'mcq',
              is_correct: true,
              teacher_points: null,
            },
          ]),
        )
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-open', points: 1 },
        ctx,
      );

      expect(result.success).toBe(true);
      // The two closed points (correct) + the open item the teacher just graded.
      expect(updateChain.update).toHaveBeenCalledWith(
        expect.objectContaining({ score: 3, total_points: 3 }),
      );
    });

    it('counts an already-graded open item once when the next one is graded (#1173)', async () => {
      // The attempt's `total_points` already holds the first open grade; deriving the denominator
      // from it would add that item again and inflate the sheet with every further grade.
      const updateChain = chain(null);
      const items = [
        publishedItem('q-closed', 2, 'mcq'),
        publishedItem('q-open-1', 1, 'open'),
        publishedItem('q-open-2', 1, 'open'),
      ];

      baseSetup();
      mock.from
        .mockReturnValueOnce(
          chain({ id: 'attempt-1', user_id: 'student-1', total_points: 3, graded_at: 'earlier' }),
        )
        .mockReturnValueOnce(chain(items))
        .mockReturnValueOnce(
          chain([
            { question_id: 'q-closed' },
            { question_id: 'q-open-1' },
            { question_id: 'q-open-2' },
          ]),
        )
        .mockReturnValueOnce(chain({ id: 'answer-2' }))
        .mockReturnValueOnce(chain(null)) // student_answers update
        .mockReturnValueOnce(
          chain([
            { question_id: 'q-open-1', question_type: 'open', is_correct: true, teacher_points: 1 },
            { question_id: 'q-open-2', question_type: 'open', is_correct: true, teacher_points: 1 },
            {
              question_id: 'q-closed',
              question_type: 'mcq',
              is_correct: false,
              teacher_points: null,
            },
          ]),
        )
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-open-2', points: 1 },
        ctx,
      );

      expect(result.success).toBe(true);
      // 2 closed + 1 + 1 open, each once.
      expect(updateChain.update).toHaveBeenCalledWith(
        expect.objectContaining({ score: 2, total_points: 4 }),
      );
    });

    it('scores a partial draw against the served items, not the whole pool (#1298)', async () => {
      const updateChain = chain(null);
      const pool = [
        ...Array.from({ length: 19 }, (_, index) => publishedItem(`q-pool-${index}`, 1, 'mcq')),
        publishedItem('q-open', 1, 'open'),
      ];
      // The attempt drew four closed items and the open one; the other fifteen pool items were
      // never served, so a manual grade must not widen the denominator to the pool's 20 points.
      const served = [0, 1, 2, 3].map((index) => ({ question_id: `q-pool-${index}` }));
      served.push({ question_id: 'q-open' });

      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(chain(pool)) // max points
        .mockReturnValueOnce(chain(served))
        .mockReturnValueOnce(chain({ id: 'answer-open' }))
        .mockReturnValueOnce(chain(null)) // student_answers update
        .mockReturnValueOnce(
          chain([
            // q-pool-3 was served and skipped: no answer row, still part of the denominator.
            { question_id: 'q-pool-0', is_correct: true, teacher_points: null },
            { question_id: 'q-pool-1', is_correct: true, teacher_points: null },
            { question_id: 'q-pool-2', is_correct: true, teacher_points: null },
            { question_id: 'q-open', is_correct: false, teacher_points: 1 },
          ]),
        )
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-open', points: 1 },
        ctx,
      );

      expect(result.success).toBe(true);
      // 3 auto-graded points + 1 manual, out of the 5 served items — not the pool's 20.
      expect(updateChain.update).toHaveBeenCalledWith(
        expect.objectContaining({ score: 4, total_points: 5 }),
      );
    });

    it('rejects grading a pool item the attempt was not served (#1298)', async () => {
      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(
          chain([publishedItem('q-served', 1, 'mcq'), publishedItem('q-unserved', 1, 'open')]),
        )
        .mockReturnValueOnce(chain([{ question_id: 'q-served' }]));

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-unserved', points: 1 },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).toHaveBeenCalledTimes(4);
    });

    it('rejects a question that is not part of the assignment (#169)', async () => {
      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(chain([{ question_id: 'q-open', points: 2 }]))
        .mockReturnValueOnce(chain([{ question_id: 'q-open' }]));

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-forged', points: 1 },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).toHaveBeenCalledTimes(4);
    });

    it('clamps legacy teacher points above the maximum when recomputing the score (#169)', async () => {
      const updateChain = chain(null);

      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(
          chain([
            { question_id: 'q-open', points: 2 },
            { question_id: 'q-other', points: 3 },
          ]),
        )
        .mockReturnValueOnce(chain([{ question_id: 'q-open' }, { question_id: 'q-other' }]))
        .mockReturnValueOnce(chain({ id: 'answer-1' }))
        .mockReturnValueOnce(chain(null)) // student_answers update
        .mockReturnValueOnce(
          chain([
            // Pre-fix row: 5 points on a 2-point question.
            { question_id: 'q-open', is_correct: true, teacher_points: 5 },
            { question_id: 'q-other', is_correct: false, teacher_points: 1 },
          ]),
        )
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-other', points: 1 },
        ctx,
      );

      expect(result.success).toBe(true);
      // 5 → clamped to 2, plus the new 1 point on q-other.
      expect(updateChain.update).toHaveBeenCalledWith({
        score: 3,
        total_points: 5,
        graded_at: anyTimestamp,
      });
    });

    it('lets manual points win over auto correctness (0 points on a correct answer)', async () => {
      const updateChain = chain(null);

      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(chain([{ question_id: 'q-mcq', points: 1 }]))
        .mockReturnValueOnce(chain([{ question_id: 'q-mcq' }]))
        .mockReturnValueOnce(chain({ id: 'answer-1' }))
        .mockReturnValueOnce(chain(null)) // student_answers upsert
        .mockReturnValueOnce(chain([{ question_id: 'q-mcq', is_correct: true, teacher_points: 0 }]))
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-mcq', points: 0 },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(updateChain.update).toHaveBeenCalledWith({
        score: 0,
        total_points: 1,
        graded_at: anyTimestamp,
      });
    });

    it('adds 0 for a correct answer whose question is no longer in the assignment', async () => {
      const updateChain = chain(null);

      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(chain([{ question_id: 'q-1', points: 1 }]))
        .mockReturnValueOnce(chain([{ question_id: 'q-1' }, { question_id: 'q-gone' }]))
        .mockReturnValueOnce(chain({ id: 'answer-1' }))
        .mockReturnValueOnce(chain(null)) // student_answers upsert
        .mockReturnValueOnce(
          chain([
            { question_id: 'q-1', is_correct: false, teacher_points: 1 },
            { question_id: 'q-gone', is_correct: true, teacher_points: null },
          ]),
        )
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-1', points: 1 },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(updateChain.update).toHaveBeenCalledWith({
        score: 1,
        total_points: 1,
        graded_at: anyTimestamp,
      });
    });

    it('inserts new answer grade when no existing answer', async () => {
      const updateChain = chain(null);

      baseSetup();
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'student-1' }))
        .mockReturnValueOnce(chain([{ question_id: 'q-1', points: 5 }]))
        .mockReturnValueOnce(chain([{ question_id: 'q-1' }]))
        .mockReturnValueOnce(chain(null)) // no existing answer
        .mockReturnValueOnce(chain(null)) // student_answers insert
        .mockReturnValueOnce(chain([{ question_id: 'q-1', is_correct: true, teacher_points: 5 }]))
        .mockReturnValueOnce(updateChain);

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-1', points: 5 },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(updateChain.update).toHaveBeenCalledWith({
        score: 5,
        total_points: 5,
        graded_at: anyTimestamp,
      });
    });

    it('returns NOT_FOUND when no attempt', async () => {
      baseSetup();
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-1', points: 3 },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns NOT_FOUND when ownership check fails', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.gradeAnswer(
        assignmentId,
        'attempt-1',
        { questionId: 'q-1', points: 3 },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('listForStudent', () => {
    it('returns published assignments for student', async () => {
      const groupRow = { group_id: 'g-1' };
      const orgRow = { organization_id: orgId };
      const assignmentRow = {
        id: assignmentId,
        title: 'Quiz 1',
        created_by: 'teacher-1',
        organization_id: orgId,
        status: 'published',
        assignment_targets: [{ group_id: 'g-1', student_id: null }],
      };
      const attemptRow = {
        assignment_id: assignmentId,
        id: 'a-1',
        score: 5,
        total_questions: 10,
        completed_at: null,
        started_at: '2026-07-13T00:00:00Z',
      };

      mock.from
        .mockReturnValueOnce(chain([groupRow]))
        .mockReturnValueOnce(chain([orgRow]))
        .mockReturnValueOnce(chain([assignmentRow]))
        .mockReturnValue(chain([attemptRow]));

      const studentCtx = { ...ctx, groupIds: ['g-1'] };
      const result = await service.listForStudent(studentCtx);

      expect(result.success).toBe(true);
      if (result.success) {
        const rows = asJson<Array<{ attempt: unknown }>>(result.data);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.attempt).toBeDefined();
      }
    });

    it('exposes the attempt budget for a completed-but-retakeable assignment (#372)', async () => {
      const attemptRow = {
        assignment_id: assignmentId,
        id: 'attempt-1',
        score: 2,
        total_questions: 2,
        total_points: 2,
        completed_at: '2026-07-13T01:00:00Z',
        started_at: '2026-07-13T00:00:00Z',
      };

      mock.from
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValueOnce(chain([{ organization_id: orgId }]))
        .mockReturnValueOnce(
          chain([
            {
              id: assignmentId,
              title: 'Kartkówka max 2 próby',
              created_by: 'teacher-1',
              organization_id: orgId,
              status: 'published',
              max_attempts: 2,
              assignment_targets: [{ group_id: 'g-1', student_id: null }],
            },
          ]),
        )
        .mockReturnValue(chain([attemptRow]));

      const studentCtx = { ...ctx, groupIds: ['g-1'] };
      const result = await service.listForStudent(studentCtx);

      expect(result.success).toBe(true);
      if (result.success) {
        const row = firstRecorded(
          asJson<
            Array<{
              max_attempts: number;
              attempts_used: number;
              attempt: { id: string };
              last_completed_attempt: { id: string };
            }>
          >(result.data),
        );
        expect(row.attempts_used).toBe(1);
        expect(row.attempt.id).toBe('attempt-1');
        expect(row.last_completed_attempt.id).toBe('attempt-1');
      }
    });

    it('does not count a running retake as used and keeps the last completed attempt (#372)', async () => {
      mock.from
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValueOnce(chain([{ organization_id: orgId }]))
        .mockReturnValueOnce(
          chain([
            {
              id: assignmentId,
              title: 'Kartkówka max 2 próby',
              created_by: 'teacher-1',
              organization_id: orgId,
              status: 'published',
              max_attempts: 2,
              assignment_targets: [{ group_id: 'g-1', student_id: null }],
            },
          ]),
        )
        .mockReturnValue(
          chain([
            {
              assignment_id: assignmentId,
              id: 'attempt-1',
              score: 2,
              total_questions: 2,
              total_points: 2,
              completed_at: '2026-07-13T01:00:00Z',
              started_at: '2026-07-13T00:00:00Z',
            },
            {
              assignment_id: assignmentId,
              id: 'attempt-2',
              score: 0,
              total_questions: 2,
              total_points: 2,
              completed_at: null,
              started_at: '2026-07-13T02:00:00Z',
            },
          ]),
        );

      const studentCtx = { ...ctx, groupIds: ['g-1'] };
      const result = await service.listForStudent(studentCtx);

      expect(result.success).toBe(true);
      if (result.success) {
        const row = firstRecorded(
          asJson<
            Array<{
              attempts_used: number;
              attempt: { id: string; completed_at: string | null };
              last_completed_attempt: { id: string };
            }>
          >(result.data),
        );
        expect(row.attempts_used).toBe(1);
        expect(row.attempt.id).toBe('attempt-2');
        expect(row.attempt.completed_at).toBeNull();
        expect(row.last_completed_attempt.id).toBe('attempt-1');
      }
    });

    it('reports the exhausted budget after the last allowed attempt (#372)', async () => {
      const completedAttempt = (id: string, at: string) => ({
        assignment_id: assignmentId,
        id,
        score: 2,
        total_questions: 2,
        total_points: 2,
        completed_at: at,
        started_at: at,
      });

      mock.from
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValueOnce(chain([{ organization_id: orgId }]))
        .mockReturnValueOnce(
          chain([
            {
              id: assignmentId,
              title: 'Kartkówka max 2 próby',
              created_by: 'teacher-1',
              organization_id: orgId,
              status: 'published',
              max_attempts: 2,
              assignment_targets: [{ group_id: 'g-1', student_id: null }],
            },
          ]),
        )
        .mockReturnValue(
          chain([
            completedAttempt('attempt-1', '2026-07-13T00:00:00Z'),
            completedAttempt('attempt-2', '2026-07-13T02:00:00Z'),
          ]),
        );

      const studentCtx = { ...ctx, groupIds: ['g-1'] };
      const result = await service.listForStudent(studentCtx);

      expect(result.success).toBe(true);
      if (result.success) {
        const row = firstRecorded(
          asJson<
            Array<{
              attempts_used: number;
              attempt: { id: string };
              last_completed_attempt: { id: string };
            }>
          >(result.data),
        );
        expect(row.attempts_used).toBe(2);
        expect(row.attempt.id).toBe('attempt-2');
        expect(row.last_completed_attempt.id).toBe('attempt-2');
      }
    });

    it('picks the newest attempt by started_at regardless of row order (#372)', async () => {
      mock.from
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValueOnce(chain([{ organization_id: orgId }]))
        .mockReturnValueOnce(
          chain([
            {
              id: assignmentId,
              title: 'Kartkówka max 2 próby',
              created_by: 'teacher-1',
              organization_id: orgId,
              status: 'published',
              max_attempts: 2,
              assignment_targets: [{ group_id: 'g-1', student_id: null }],
            },
          ]),
        )
        .mockReturnValue(
          chain([
            {
              assignment_id: assignmentId,
              id: 'attempt-newest',
              score: 0,
              total_questions: 2,
              total_points: 2,
              completed_at: null,
              started_at: '2026-07-13T03:00:00Z',
            },
            {
              assignment_id: assignmentId,
              id: 'attempt-oldest',
              score: 2,
              total_questions: 2,
              total_points: 2,
              completed_at: '2026-07-13T01:00:00Z',
              started_at: '2026-07-13T00:00:00Z',
            },
          ]),
        );

      const studentCtx = { ...ctx, groupIds: ['g-1'] };
      const result = await service.listForStudent(studentCtx);

      expect(result.success).toBe(true);
      if (result.success) {
        const row = firstRecorded(
          asJson<Array<{ attempt: { id: string } }>>(result.data),
          'the student attempt row',
        );
        expect(row.attempt.id).toBe('attempt-newest');
      }
    });

    it('returns INTERNAL_SERVER when the attempts query fails (#372)', async () => {
      mock.from
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValueOnce(chain([{ organization_id: orgId }]))
        .mockReturnValueOnce(
          chain([
            {
              id: assignmentId,
              title: 'Kartkówka',
              created_by: 'teacher-1',
              organization_id: orgId,
              status: 'published',
              max_attempts: 2,
              assignment_targets: [{ group_id: 'g-1', student_id: null }],
            },
          ]),
        )
        .mockReturnValue(failingChain({ code: '57014', message: 'attempts query failed' }));

      const studentCtx = { ...ctx, groupIds: ['g-1'] };
      const result = await service.listForStudent(studentCtx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('returns empty array when no assignments', async () => {
      mock.from
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValueOnce(chain([{ organization_id: orgId }]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValue(chain([]));

      const studentCtx = { ...ctx, groupIds: ['g-1'] };
      const result = await service.listForStudent(studentCtx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual([]);
    });

    it('hides an org assignment when the caller has no org_members row, even with a stale group_members row (#249)', async () => {
      const assignmentRow = {
        id: assignmentId,
        title: 'QA MGR-MEM-04 assignment',
        created_by: 'teacher-1',
        organization_id: orgId,
        status: 'published',
        assignment_targets: [{ group_id: 'g-1', student_id: null }],
      };

      mock.from
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([assignmentRow]))
        .mockReturnValue(chain([]));

      const result = await service.listForStudent(ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual([]);
    });

    it('still lists a personal assignment (organization_id null) targeted directly at the student with no orgs', async () => {
      const assignmentRow = {
        id: assignmentId,
        title: 'Personal quiz',
        created_by: 'teacher-1',
        organization_id: null,
        status: 'published',
        assignment_targets: [{ group_id: null, student_id: userId }],
      };

      mock.from
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([assignmentRow]))
        .mockReturnValue(chain([]));

      const result = await service.listForStudent(ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toHaveLength(1);
    });

    it('returns INTERNAL_SERVER on group query error', async () => {
      mock.from.mockReturnValue({
        select: vi.fn(() => ({
          eq: vi.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } }),
        })),
      });

      const result = await service.listForStudent(ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('withholds the score while show_results is off, keeping the completion metadata (#374)', async () => {
      mock.from
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(
          chain([
            {
              id: assignmentId,
              title: 'Hidden quiz',
              created_by: 'teacher-1',
              organization_id: null,
              status: 'published',
              show_results: false,
              assignment_targets: [{ group_id: null, student_id: userId }],
            },
          ]),
        )
        .mockReturnValue(
          chain([
            {
              assignment_id: assignmentId,
              id: 'attempt-1',
              score: 3,
              total_questions: 4,
              total_points: 4,
              completed_at: '2026-07-13T01:00:00Z',
              started_at: '2026-07-13T00:00:00Z',
            },
          ]),
        );

      const result = await service.listForStudent(ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const row = firstRecorded(
          asJson<
            Array<{
              attempts_used: number;
              attempt: { id: string; score: number | null };
              last_completed_attempt: { id: string; score: number | null; completed_at: string };
            }>
          >(result.data),
        );
        expect(row.attempt.score).toBeNull();
        expect(row.last_completed_attempt.score).toBeNull();
        expect(row.last_completed_attempt.id).toBe('attempt-1');
        expect(row.last_completed_attempt.completed_at).toBe('2026-07-13T01:00:00Z');
        expect(row.attempts_used).toBe(1);
      }
    });

    it('reports the score when show_results is on (#374)', async () => {
      mock.from
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(
          chain([
            {
              id: assignmentId,
              title: 'Visible quiz',
              created_by: 'teacher-1',
              organization_id: null,
              status: 'published',
              show_results: true,
              assignment_targets: [{ group_id: null, student_id: userId }],
            },
          ]),
        )
        .mockReturnValue(
          chain([
            {
              assignment_id: assignmentId,
              id: 'attempt-1',
              score: 3,
              total_questions: 4,
              total_points: 4,
              completed_at: '2026-07-13T01:00:00Z',
              started_at: '2026-07-13T00:00:00Z',
            },
          ]),
        );

      const result = await service.listForStudent(ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const row = firstRecorded(
          asJson<
            Array<{
              last_completed_attempt: { score: number | null };
            }>
          >(result.data),
        );
        expect(row.last_completed_attempt.score).toBe(3);
      }
    });
  });

  describe('getForStudent', () => {
    const assignment = {
      id: assignmentId,
      title: 'Quiz 1',
      status: 'published',
      assignment_targets: [{ group_id: null, student_id: userId }],
    };

    it('returns assignment with attempt', async () => {
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValue(
          chain([{ id: 'attempt-1', score: 5, completed_at: '2026-07-13T01:00:00Z' }]),
        );

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.attempt).toBeDefined();
      }
    });

    it('returns the latest attempt instead of failing on multiple rows (#176)', async () => {
      const attemptChain = chain([
        {
          assignment_id: assignmentId,
          id: 'attempt-1',
          score: 3,
          total_questions: 2,
          total_points: 4,
          completed_at: '2026-07-13T01:00:00Z',
          started_at: '2026-07-13T00:00:00Z',
        },
        {
          assignment_id: assignmentId,
          id: 'attempt-2',
          score: 4,
          total_questions: 2,
          total_points: 4,
          completed_at: null,
          started_at: '2026-07-13T02:00:00Z',
        },
      ]);
      mock.from.mockReturnValueOnce(chain(assignment)).mockReturnValueOnce(attemptChain);

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const data = asJson<{
          attempt: { id: string; completed_at: string | null };
          last_completed_attempt: { id: string };
          attempts_used: number;
        }>(result.data);
        expect(data.attempt.id).toBe('attempt-2');
        expect(data.attempt.completed_at).toBeNull();
        expect(data.last_completed_attempt.id).toBe('attempt-1');
        expect(data.attempts_used).toBe(1);
      }
    });

    it('reports an empty attempt budget when the student has no attempts yet (#372)', async () => {
      mock.from.mockReturnValueOnce(chain(assignment)).mockReturnValueOnce(chain([]));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const data = asJson<{
          attempt: unknown;
          last_completed_attempt: unknown;
          attempts_used: number;
        }>(result.data);
        expect(data.attempt).toBeNull();
        expect(data.last_completed_attempt).toBeNull();
        expect(data.attempts_used).toBe(0);
      }
    });

    it('returns INTERNAL_SERVER when the attempts query fails (#372)', async () => {
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValueOnce(failingChain({ code: '57014', message: 'attempts query failed' }));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('allows a student targeted through one of their groups', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ ...assignment, assignment_targets: [{ group_id: 'g-1', student_id: null }] }),
        )
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValue(chain(null));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(true);
    });

    it('allows the author of the assignment', async () => {
      mock.from
        .mockReturnValueOnce(chain({ ...assignment, created_by: userId, assignment_targets: [] }))
        .mockReturnValue(chain(null));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(true);
    });

    it('returns NOT_FOUND for a student outside the targeted groups (#193)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({ ...assignment, assignment_targets: [{ group_id: 'g-other', student_id: null }] }),
        )
        .mockReturnValueOnce(chain([]));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('returns NOT_FOUND when the assignment has no targets for the student (#193)', async () => {
      mock.from.mockReturnValueOnce(chain({ ...assignment, assignment_targets: [] }));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns NOT_FOUND for an org assignment when the caller is no longer an org member (#249)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({
            ...assignment,
            organization_id: orgId,
            assignment_targets: [{ group_id: null, student_id: userId }],
          }),
        )
        .mockReturnValueOnce(chain(null));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('allows an org member targeted through one of their groups (#249)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({
            ...assignment,
            organization_id: orgId,
            assignment_targets: [{ group_id: 'g-1', student_id: null }],
          }),
        )
        .mockReturnValueOnce(chain({ id: 'member-1' }))
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValue(chain(null));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(true);
    });

    it('returns NOT_FOUND for an org assignment the caller authored after removal (#249)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({
            ...assignment,
            organization_id: orgId,
            created_by: userId,
            assignment_targets: [],
          }),
        )
        .mockReturnValueOnce(chain(null));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns NOT_FOUND when no assignment', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns INTERNAL_SERVER on DB error', async () => {
      const dbError = vi.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } });
      mock.from.mockReturnValue({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            eq: vi.fn(() => ({ single: dbError, maybeSingle: dbError })),
          })),
        })),
      });

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('withholds the score while show_results is off (#374)', async () => {
      mock.from.mockReturnValueOnce(chain({ ...assignment, show_results: false })).mockReturnValue(
        chain([
          {
            assignment_id: assignmentId,
            id: 'attempt-1',
            score: 3,
            total_questions: 4,
            total_points: 4,
            completed_at: '2026-07-13T01:00:00Z',
            started_at: '2026-07-13T00:00:00Z',
          },
        ]),
      );

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const data = asJson<{
          last_completed_attempt: {
            id: string;
            score: number | null;
          };
        }>(result.data);
        expect(data.last_completed_attempt.id).toBe('attempt-1');
        expect(data.last_completed_attempt.score).toBeNull();
      }
    });

    it('reports the score when show_results is on (#374)', async () => {
      mock.from.mockReturnValueOnce(chain({ ...assignment, show_results: true })).mockReturnValue(
        chain([
          {
            assignment_id: assignmentId,
            id: 'attempt-1',
            score: 3,
            total_questions: 4,
            total_points: 4,
            completed_at: '2026-07-13T01:00:00Z',
            started_at: '2026-07-13T00:00:00Z',
          },
        ]),
      );

      const result = await service.getForStudent(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const data = asJson<{
          last_completed_attempt: { score: number | null };
        }>(result.data);
        expect(data.last_completed_attempt.score).toBe(3);
      }
    });
  });

  describe('startAttempt', () => {
    const assignment = {
      id: assignmentId,
      max_attempts: 1,
      shuffle_questions: false,
      shuffle_answers: false,
      assignment_questions: [
        {
          question_id: 'q-1',
          order_index: 0,
          points: 1,
          snapshot: frozen('q-1'),
          snapshot_version: 1,
        },
      ],
      assignment_targets: [{ group_id: null, student_id: userId }],
    };
    // The service reads the item set through the service-role seam; the fixture above is the
    // default set every test in this block starts from.
    beforeEach(() => {
      linkRows.rows = assignment.assignment_questions;
    });
    it('starts a new attempt successfully', async () => {
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain({ id: 'attempt-1' }))
        .mockReturnValue(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.id).toBe('attempt-1');
        expect(result.data.questions).toHaveLength(1);
      }
    });

    it('serves the frozen snapshot, never the live item or its key (#1171)', async () => {
      const assignmentChain = chain(assignment);
      mock.from
        .mockReturnValueOnce(assignmentChain)
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain({ id: 'attempt-1' }))
        .mockReturnValue(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      const projection = firstCall(assignmentChain.select)[0];
      expect(projection).not.toContain('snapshot_key');
      if (result.success) {
        const payload = JSON.stringify(result.data.questions);
        expect(payload).not.toContain('is_correct');
        expect(payload).not.toContain('explanation');
        // The published version travels with the payload so a mismatch is visible.
        expect(payload).toContain('"snapshot_version":1');
      }
    });

    const spellingSnapshot = {
      id: 'q-spell',
      content: 'dom',
      type: 'spelling',
      question_answers: [
        { id: 'o-1', content: 'house', order_index: 0, match_group: null, match_side: null },
        { id: 'o-2', content: 'home', order_index: 1, match_group: null, match_side: null },
      ],
    };
    const choiceSnapshot = {
      id: 'q-mcq',
      content: 'Stolica?',
      type: 'mcq',
      question_answers: [
        { id: 'o-3', content: 'Warszawa', order_index: 0, match_group: null, match_side: null },
        { id: 'o-4', content: 'Kraków', order_index: 1, match_group: null, match_side: null },
      ],
    };

    it('redacts accepted spellings from a started assignment take payload and keeps choice options', async () => {
      linkRows.rows = [
        {
          question_id: 'q-spell',
          order_index: 0,
          points: 1,
          taught_item: false,
          snapshot: spellingSnapshot,
          snapshot_version: 1,
        },
        {
          question_id: 'q-mcq',
          order_index: 1,
          points: 1,
          taught_item: false,
          snapshot: choiceSnapshot,
          snapshot_version: 1,
        },
      ];
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain({ id: 'attempt-1' }))
        .mockReturnValue(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const payload = asJson<{
          questions: Array<{ id: string; question_answers: unknown[] }>;
        }>(result.data);
        expect(payload.questions.find((q) => q.id === 'q-spell')?.question_answers).toEqual([]);
        expect(payload.questions.find((q) => q.id === 'q-mcq')?.question_answers).toHaveLength(2);
      }
    });

    it('redacts accepted spellings from a continued assignment attempt payload', async () => {
      resumedQuestions.rows = [spellingSnapshot, choiceSnapshot];
      mock.from.mockReturnValueOnce(chain(assignment)).mockReturnValueOnce(
        chain([
          {
            id: 'attempt-open',
            assignment_id: assignmentId,
            user_id: userId,
            completed_at: null,
          },
        ]),
      );

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        const payload = asJson<{
          questions: Array<{ id: string; question_answers: unknown[] }>;
        }>(result.data);
        expect(payload.questions.find((q) => q.id === 'q-spell')?.question_answers).toEqual([]);
        expect(payload.questions.find((q) => q.id === 'q-mcq')?.question_answers).toHaveLength(2);
      }
    });

    it('starts an attempt for a student targeted through a group', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({
            ...assignment,
            assignment_targets: [{ group_id: 'g-1', student_id: null }],
          }),
        )
        .mockReturnValueOnce(chain([{ group_id: 'g-1' }]))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain({ id: 'attempt-1' }))
        .mockReturnValue(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
    });

    it('snapshots the assignment total points on the attempt (#167)', async () => {
      const attemptChain = chain({ id: 'attempt-1' });
      const questions = [
        {
          question_id: 'q-1',
          order_index: 0,
          points: 1,
          snapshot: frozen('q-1'),
          snapshot_version: 1,
        },
        {
          question_id: 'q-2',
          order_index: 1,
          points: 1,
          snapshot: frozen('q-2'),
          snapshot_version: 1,
        },
        {
          question_id: 'q-3',
          order_index: 2,
          points: 1,
          snapshot: frozen('q-3'),
          snapshot_version: 1,
        },
        {
          question_id: 'q-4',
          order_index: 3,
          points: 2,
          snapshot: frozen('q-4'),
          snapshot_version: 1,
        },
      ];

      linkRows.rows = questions;
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(attemptChain)
        .mockReturnValue(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      expect(attemptChain.insert).toHaveBeenCalledWith({
        user_id: userId,
        assignment_id: assignmentId,
        score: 0,
        total_questions: 4,
        total_points: 5,
      });
    });

    it('refuses a student outside the targeted groups and creates no attempt (#193)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({
            ...assignment,
            assignment_targets: [{ group_id: 'g-other', student_id: null }],
          }),
        )
        .mockReturnValueOnce(chain([]));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      // assignment lookup + group membership lookup only: no attempt / question inserts
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('returns NO_ATTEMPTS_LEFT when the budget is spent (#1174)', async () => {
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValueOnce(chain([{ id: 'a-1', completed_at: '2026-07-13T00:00:00Z' }]));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NO_ATTEMPTS_LEFT');
    });

    it('returns NOT_FOUND when no questions', async () => {
      linkRows.rows = [];
      mock.from.mockReturnValueOnce(chain(assignment)).mockReturnValueOnce(chain([]));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns NOT_FOUND when assignment is not published', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });

    it('returns NOT_FOUND for an org assignment when the caller is no longer an org member (#249)', async () => {
      mock.from
        .mockReturnValueOnce(
          chain({
            ...assignment,
            organization_id: orgId,
            assignment_targets: [{ group_id: 'g-1', student_id: null }],
          }),
        )
        .mockReturnValueOnce(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      // assignment lookup + org membership lookup only: no group lookup / attempt insert
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('shuffles questions when shuffle_questions is true', async () => {
      const shuffleAssignment = {
        ...assignment,
        shuffle_questions: true,
        assignment_questions: [
          {
            question_id: 'q-1',
            order_index: 0,
            points: 1,
            snapshot: frozen('q-1', 'Q1'),
            snapshot_version: 1,
          },
          {
            question_id: 'q-2',
            order_index: 1,
            points: 1,
            snapshot: frozen('q-2', 'Q2'),
            snapshot_version: 1,
          },
        ],
      };
      linkRows.rows = shuffleAssignment.assignment_questions;
      mock.from
        .mockReturnValueOnce(chain(shuffleAssignment))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain({ id: 'attempt-1' }))
        .mockReturnValue(chain(null));

      // A constant RNG makes the shuffle deterministic: an RNG near 1 always draws the last remaining item, reversing the order.
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
      try {
        const result = await service.startAttempt(assignmentId, ctx);

        expect(result.success).toBe(true);
        // Two items, served in the shuffled order the constant RNG produces.
        expect(result.data).toMatchObject({ questions: [{ id: 'q-2' }, { id: 'q-1' }] });
      } finally {
        random.mockRestore();
      }
    });

    it('resumes the open attempt instead of inserting a new one (#369)', async () => {
      const openAttempt = {
        id: 'attempt-open',
        assignment_id: assignmentId,
        user_id: userId,
        completed_at: null,
        started_at: '2026-10-23T13:13:26Z',
      };
      const attemptsChain = chain([openAttempt]);
      resumedQuestions.rows = [frozen('q-1'), frozen('q-2')];
      mock.from.mockReturnValueOnce(chain(assignment)).mockReturnValueOnce(attemptsChain);

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.id).toBe('attempt-open');
        expect(result.data.questions).toHaveLength(2);
      }
      // Only: assignment lookup + attempt lookup. No insert.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('resumes the open attempt even when max_attempts is already used up (#369)', async () => {
      resumedQuestions.rows = [frozen('q-1')];
      mock.from
        .mockReturnValueOnce(chain({ ...assignment, max_attempts: 1 }))
        .mockReturnValueOnce(chain([{ id: 'attempt-open', completed_at: null }]));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data.id).toBe('attempt-open');
    });

    it('resumes an open attempt even when the assignment questions were emptied (#369)', async () => {
      linkRows.rows = [];
      resumedQuestions.rows = [frozen('q-1')];
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValueOnce(chain([{ id: 'attempt-open', completed_at: null }]));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data.id).toBe('attempt-open');
    });

    it('never ships the draft column or the answer key when resuming (#331, #349)', async () => {
      resumedQuestions.rows = [frozen('q-1')];
      mock.from.mockReturnValueOnce(chain(assignment)).mockReturnValueOnce(
        chain([
          {
            id: 'attempt-open',
            assignment_id: assignmentId,
            completed_at: null,
            draft_answers: { 'q-1': { selected_answer_id: 'opt-1', text_answer: null } },
          },
        ]),
      );

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).not.toHaveProperty('draft_answers');
        expect(JSON.stringify(result.data)).not.toContain('opt-1');
      }
      // The reader payload itself carries no key material; the service-role projection that
      // feeds it is covered by the integration suite.
      expect(JSON.stringify(result.data)).not.toContain('is_correct');
      expect(JSON.stringify(result.data)).not.toContain('snapshot_key');
    });

    it('still starts a new attempt when every previous attempt is completed (#369)', async () => {
      const attemptChain = chain({ id: 'attempt-2' });
      mock.from
        .mockReturnValueOnce(chain({ ...assignment, max_attempts: 2 }))
        .mockReturnValueOnce(chain([{ id: 'attempt-1', completed_at: '2026-10-23T12:00:00Z' }]))
        .mockReturnValueOnce(attemptChain)
        .mockReturnValue(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data.id).toBe('attempt-2');
      expect(attemptChain.insert).toHaveBeenCalled();
    });

    it('falls back to the open attempt when a concurrent start wins the insert race (#369)', async () => {
      const racedAttempt = {
        id: 'attempt-raced',
        assignment_id: assignmentId,
        completed_at: null,
      };
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(failingChain({ code: '23505', message: 'duplicate key value' }))
        .mockReturnValueOnce(chain(racedAttempt))
        .mockReturnValueOnce(chain([{ question_id: 'q-1' }]))
        .mockReturnValueOnce(snapshotRows(['q-1']));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data.id).toBe('attempt-raced');
    });

    it('surfaces an attempt lookup error instead of starting a second attempt (#369)', async () => {
      mock.from
        .mockReturnValueOnce(chain(assignment))
        .mockReturnValueOnce(failingChain({ code: 'XX000', message: 'attempts lookup failed' }));

      const result = await service.startAttempt(assignmentId, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    /** The item ids the started attempt was served, for a first attempt of `assignmentOverride`. */
    async function servedIds(assignmentOverride: Record<string, unknown>): Promise<string[]> {
      mock.from
        .mockReturnValueOnce(chain({ ...assignment, ...assignmentOverride }))
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(chain({ id: 'attempt-1' }))
        .mockReturnValue(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);
      expect(result.success, JSON.stringify(result)).toBe(true);
      if (!result.success) return [];
      return asJson<AttemptPayload>(result.data).questions.map((question) => question.id);
    }

    /** The ids a second attempt (a retake) of `assignmentOverride` was served. */
    async function retakeIds(assignmentOverride: Record<string, unknown>): Promise<string[]> {
      mock.from
        .mockReturnValueOnce(chain({ ...assignment, max_attempts: 2, ...assignmentOverride }))
        .mockReturnValueOnce(chain([{ id: 'a-1', completed_at: '2026-11-01T00:00:00Z' }]))
        .mockReturnValueOnce(chain({ id: 'attempt-2' }))
        .mockReturnValue(chain(null));

      const result = await service.startAttempt(assignmentId, ctx);
      expect(result.success, JSON.stringify(result)).toBe(true);
      if (!result.success) return [];
      return asJson<AttemptPayload>(result.data).questions.map((question) => question.id);
    }

    // The model change (#1172 revisited): exposure is information, not a default exclusion. A
    // student who studied must still be served the item on a **first** attempt.
    describe('unseen_only', () => {
      const twoItems = [
        { question_id: 'q-1', order_index: 0, points: 1, taught_item: false },
        { question_id: 'q-2', order_index: 1, points: 1, taught_item: false },
      ].map((link) => ({ ...link, snapshot: frozen(link.question_id), snapshot_version: 1 }));

      beforeEach(() => {
        attemptHistoryState.served = new Set();
        attemptHistoryState.seen = new Set();
        attemptHistoryState.exposed = new Set();
      });

      it('serves an item whose key the student already saw on a first attempt (the default)', async () => {
        linkRows.rows = twoItems;
        attemptHistoryState.exposed = new Set(['q-1']);

        expect(await servedIds({ unseen_only: false })).toEqual(['q-1', 'q-2']);
      });

      it('excludes that item when the assessment is unseen-only', async () => {
        linkRows.rows = twoItems;
        attemptHistoryState.exposed = new Set(['q-1']);

        expect(await servedIds({ unseen_only: true })).toEqual(['q-2']);
      });

      it('refuses NO_UNSEEN_ITEMS on an unseen-only run with nothing left', async () => {
        linkRows.rows = twoItems;
        attemptHistoryState.exposed = new Set(['q-1', 'q-2']);
        mock.from
          .mockReturnValueOnce(chain({ ...assignment, unseen_only: true }))
          .mockReturnValueOnce(chain([]));

        const result = await service.startAttempt(assignmentId, ctx);

        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toBe('NO_UNSEEN_ITEMS');
      });

      it('keeps a retake disjoint with the flag off: served and answered items stay out', async () => {
        linkRows.rows = twoItems;
        attemptHistoryState.served = new Set(['q-1']);
        attemptHistoryState.seen = new Set(['q-1']);
        mock.from
          .mockReturnValueOnce(chain({ ...assignment, unseen_only: false, max_attempts: 2 }))
          .mockReturnValueOnce(chain([{ id: 'a-1', completed_at: '2026-11-01T00:00:00Z' }]))
          .mockReturnValueOnce(chain({ id: 'attempt-2' }))
          .mockReturnValue(chain(null));

        const result = await service.startAttempt(assignmentId, ctx);

        expect(result.success, JSON.stringify(result)).toBe(true);
        if (result.success) {
          expect(asJson<AttemptPayload>(result.data).questions.map((q) => q.id)).toEqual(['q-2']);
        }
      });

      it('waives the exclusion for a taught item when the run is unseen-only', async () => {
        linkRows.rows = twoItems.map((link) =>
          link.question_id === 'q-1' ? { ...link, taught_item: true } : link,
        );
        attemptHistoryState.exposed = new Set(['q-1']);

        expect(await servedIds({ unseen_only: true })).toEqual(['q-1', 'q-2']);
      });

      it('leaves taughtItem inert with the flag off: a retake still skips the served item', async () => {
        linkRows.rows = twoItems.map((link) =>
          link.question_id === 'q-1' ? { ...link, taught_item: true } : link,
        );
        attemptHistoryState.seen = new Set(['q-1']);
        mock.from
          .mockReturnValueOnce(chain({ ...assignment, unseen_only: false, max_attempts: 2 }))
          .mockReturnValueOnce(chain([{ id: 'a-1', completed_at: '2026-11-01T00:00:00Z' }]))
          .mockReturnValueOnce(chain({ id: 'attempt-2' }))
          .mockReturnValue(chain(null));

        const result = await service.startAttempt(assignmentId, ctx);

        expect(result.success, JSON.stringify(result)).toBe(true);
        if (result.success) {
          expect(asJson<AttemptPayload>(result.data).questions.map((q) => q.id)).toEqual(['q-2']);
        }
      });
    });

    // #1295: a subset is stratified by item type, on the pool the retake rule leaves eligible.
    describe('type-balanced samples (#1295)', () => {
      const ATTEMPTS = 15;

      beforeEach(() => {
        attemptHistoryState.served = new Set();
        attemptHistoryState.seen = new Set();
        attemptHistoryState.exposed = new Set();
      });

      it('gives every student the pool mix on a first attempt', async () => {
        linkRows.rows = typed(['q-1', 'q-2', 'q-3', 'q-4', 'open-1', 'open-2', 'open-3', 'open-4']);

        // A plain random slice of 4 from 4 + 4 is 2 + 2 only about half the time; fifteen
        // attempts in a row are the pool mix by construction.
        for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
          const ids = await servedIds({ attempt_item_count: 4 });
          expect(
            ids.filter((id) => typeOfId(id) === 'open'),
            ids.join(),
          ).toHaveLength(2);
          expect(
            ids.filter((id) => typeOfId(id) === 'mcq'),
            ids.join(),
          ).toHaveLength(2);
        }
      });

      it('keeps a retake disjoint from the served items and balanced on what is left', async () => {
        linkRows.rows = typed(['q-1', 'q-2', 'q-3', 'q-4', 'open-1', 'open-2', 'open-3', 'open-4']);
        const served = new Set(['q-1', 'q-2', 'open-1', 'open-2']);
        attemptHistoryState.served = served;
        attemptHistoryState.seen = served;

        for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
          const ids = await retakeIds({ attempt_item_count: 2 });
          expect(
            ids.filter((id) => served.has(id)),
            'a fresh sample is disjoint',
          ).toEqual([]);
          // What is left is q-3, q-4, open-3 and open-4: one of each type.
          expect(ids.map(typeOfId).toSorted()).toEqual(['mcq', 'open']);
        }
      });

      it('follows the mix of the eligible pool, not of the original one, on a retake', async () => {
        linkRows.rows = typed(['q-1', 'q-2', 'q-3', 'q-4', 'open-1', 'open-2', 'open-3', 'open-4']);
        const served = new Set(['q-1', 'q-2', 'q-3']);
        attemptHistoryState.served = served;
        attemptHistoryState.seen = served;

        // Left: one mcq and four open items, so the mcq share of the two seats is 0.4 and the
        // leftover seat is stochastic. Forty attempts observe that share instead of asserting which
        // way one seat fell: the minority item must reach some students, never all of them.
        let withMcq = 0;
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const ids = await retakeIds({ attempt_item_count: 2 });
          expect(
            ids.filter((id) => served.has(id)),
            'a fresh sample is disjoint',
          ).toEqual([]);
          expect(ids).toHaveLength(2);
          if (ids.some((id) => typeOfId(id) === 'mcq')) withMcq += 1;
        }
        expect(withMcq, 'the eligible pool’s minority item is reachable').toBeGreaterThan(0);
        expect(withMcq, 'a 4 + 4 pool would serve it every time').toBeLessThan(40);
      });

      it('serves the whole pool, unchanged, when no count is set', async () => {
        linkRows.rows = typed(['q-1', 'open-1', 'q-2', 'open-2']);

        expect((await servedIds({ attempt_item_count: null })).toSorted()).toEqual([
          'open-1',
          'open-2',
          'q-1',
          'q-2',
        ]);
      });
    });
  });

  describe('exportAnswers', () => {
    it('maps every attempt to the results-view row', async () => {
      const attempts = [
        {
          id: 'attempt-1',
          score: 3,
          total_questions: 4,
          total_points: 4,
          completed_at: '2026-10-19T09:00:00.000Z',
          graded_at: '2026-10-20T09:00:00.000Z',
          user: {
            id: 'student-1',
            email: 'student-classroom@dev.local',
            full_name: 'Classroom Student',
          },
          quiz_attempt_questions: [{ question_id: 'q-open' }],
          quiz_answers: [{ question_id: 'q-open', teacher_points: 3 }],
        },
        {
          id: 'attempt-2',
          score: 2,
          total_questions: 4,
          total_points: 4,
          completed_at: '2026-10-18T09:00:00.000Z',
          graded_at: null,
          user: {
            id: 'student-2',
            email: 'second@dev.local',
            full_name: 'Second Student',
          },
          quiz_attempt_questions: [{ question_id: 'q-open' }],
          quiz_answers: [{ question_id: 'q-open', teacher_points: null }],
        },
        {
          id: 'attempt-3',
          score: 0,
          total_questions: 4,
          total_points: null,
          completed_at: null,
          graded_at: null,
          user: null,
          quiz_attempt_questions: [],
          quiz_answers: [],
        },
      ];

      vi.mocked(readAssignmentSnapshots).mockResolvedValueOnce({
        success: true,
        data: new Map([
          ['q-open', { id: 'q-open', content: 'q-open', type: 'open', question_answers: [] }],
        ]),
      });
      mock.from.mockReturnValueOnce(ownedAssignment()).mockReturnValueOnce(chain(attempts));

      const result = await service.exportAnswers(assignmentId, undefined, ctx);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual([
          {
            studentName: 'Classroom Student',
            email: 'student-classroom@dev.local',
            score: '3/4',
            status: 'graded',
            completedAt: '2026-10-19T09:00:00.000Z',
          },
          {
            studentName: 'Second Student',
            email: 'second@dev.local',
            score: '2/4',
            status: 'submitted',
            completedAt: '2026-10-18T09:00:00.000Z',
          },
          {
            studentName: null,
            email: null,
            score: '-',
            status: 'in_progress',
            completedAt: null,
          },
        ]);
      }

      // Ownership check + one attempt query — the assignment/question payload
      // is not read by an export download.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('keeps a 0 denominator and falls back to total_questions only when total_points is null', async () => {
      const attempts = [
        {
          id: 'attempt-1',
          score: 5,
          total_questions: 8,
          total_points: 0,
          completed_at: '2026-10-19T09:00:00.000Z',
          graded_at: null,
          user: null,
        },
        {
          id: 'attempt-2',
          score: 3,
          total_questions: 8,
          total_points: null,
          completed_at: '2026-10-18T09:00:00.000Z',
          graded_at: null,
          user: null,
        },
      ];

      mock.from.mockReturnValueOnce(ownedAssignment()).mockReturnValueOnce(chain(attempts));

      const result = await service.exportAnswers(assignmentId, undefined, ctx);

      // `0` is the real denominator of a sheet of open items (R16: ungraded items are excluded),
      // so only a missing value may fall back to the question count.
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.map((row) => row.score)).toEqual(['5/0', '3/8']);
    });

    it('returns an empty list when there are no attempts', async () => {
      mock.from.mockReturnValueOnce(ownedAssignment()).mockReturnValueOnce(chain([]));

      const result = await service.exportAnswers(assignmentId, undefined, ctx);

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual([]);
    });

    it('filters by studentId when provided', async () => {
      const attemptsChain = chain([]);
      mock.from.mockReturnValueOnce(ownedAssignment()).mockReturnValue(attemptsChain);

      await service.exportAnswers(assignmentId, 'student-1', ctx);

      expect(attemptsChain.eq).toHaveBeenCalledWith('user_id', 'student-1');
    });

    it('orders attempts like the results view, newest first', async () => {
      const attemptsChain = chain([]);
      mock.from.mockReturnValueOnce(ownedAssignment()).mockReturnValueOnce(attemptsChain);

      await service.exportAnswers(assignmentId, undefined, ctx);

      expect(attemptsChain.order).toHaveBeenCalledWith('started_at', { ascending: false });
    });

    it('returns NOT_FOUND when the caller does not own the assignment', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.exportAnswers(assignmentId, undefined, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      expect(mock.from).toHaveBeenCalledTimes(1);
    });

    it('maps a database error to a failure', async () => {
      mock.from
        .mockReturnValueOnce(ownedAssignment())
        .mockReturnValueOnce(failingChain({ code: 'XX000', message: 'attempts lookup failed' }));

      const result = await service.exportAnswers(assignmentId, undefined, ctx);

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('uploadImage', () => {
    it('uploads image successfully', async () => {
      mock.from
        .mockReturnValueOnce(chain({ id: 'attempt-1', user_id: userId }))
        .mockReturnValue(chain(null));

      const result = await service.uploadImage(
        assignmentId,
        'attempt-1',
        'q-1',
        'https://example.com/img.png',
        ctx,
      );

      expect(result.success).toBe(true);
      // The student's take page renders this URL as the thumbnail of the attached photo (#338).
      if (result.success) expect(result.data).toEqual({ imageUrl: 'https://example.com/img.png' });
    });

    it('returns FORBIDDEN when attempt belongs to another user', async () => {
      mock.from.mockReturnValueOnce(chain({ id: 'attempt-1', user_id: 'other-student' }));

      const result = await service.uploadImage(
        assignmentId,
        'attempt-1',
        'q-1',
        'https://example.com/img.png',
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('FORBIDDEN');
    });

    it('returns NOT_FOUND when attempt does not exist', async () => {
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.uploadImage(
        assignmentId,
        'nonexistent',
        'q-1',
        'https://example.com/img.png',
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
    });
  });
});
