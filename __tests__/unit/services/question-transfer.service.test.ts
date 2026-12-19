import { AccountType, type RequestContext } from '@studiq/authz';
import { can, check } from '@studiq/server/lib/authz';
import {
  type QuestionExportFile,
  QuestionTransferController,
} from '@studiq/server/controllers/question-transfer.controller';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { failure, success } from '@studiq/server/lib/service-result';
import type { TransferQuestion } from '@studiq/server/models/question-transfer.model';
import { limitsResolver } from '@studiq/server/services/limits';
import { questionService } from '@studiq/server/services/question.service';
import { questionBankService } from '@studiq/server/services/question-bank.service';
import { QuestionTransferService } from '@studiq/server/services/question-transfer.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { asService } from '#test/helpers/service-double';
import { asSupabaseClient } from '#test/helpers/supabase-double';
import { firstCall, firstRecorded } from '#test/mocks/recorded';

vi.mock('@studiq/server/lib/authz', () => ({
  can: vi.fn().mockResolvedValue(true),
  check: vi.fn().mockResolvedValue(undefined),
  Permission: {
    QUESTION_CREATE: 'question.create',
    QUESTION_BANK_UPDATE: 'question_bank.update',
  },
}));
vi.mock('@studiq/server/services/limits', () => ({
  limitsResolver: { checkLimit: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('@studiq/server/services/question.service', () => ({
  questionService: { listBankQuestions: vi.fn() },
}));
vi.mock('@studiq/server/services/question-bank.service', () => ({
  questionBankService: { getById: vi.fn() },
}));
vi.mock('@studiq/server/lib/log', () => ({
  log: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

// #652: export reads a bank through the same access-checked services as the screens; import
// validates against the database (bank, permission, plan limit) and lands completely or not
// at all.

type QueryResult = Record<string, unknown>;
type QueryChain = {
  select: Mock<(...args: unknown[]) => QueryChain>;
  eq: Mock<(...args: unknown[]) => QueryChain>;
  neq: Mock<(...args: unknown[]) => QueryChain>;
  is: Mock<(...args: unknown[]) => QueryChain>;
  in: Mock<(...args: unknown[]) => QueryChain>;
  insert: Mock<(rows: InsertedRow[]) => QueryChain>;
  delete: Mock<(...args: unknown[]) => QueryChain>;
  single: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  then: Promise<QueryResult>['then'];
};

/** A row handed to `insert()`, as recorded by the `inserts` log. */
type InsertedRow = {
  id?: string;
  question_id?: string;
  content?: string;
  is_correct?: boolean;
  order_index?: number;
};

/** A thenable query builder that records what was asked and resolves to `result`. */
function builder(result: QueryResult = { data: null, error: null }) {
  const promise = Promise.resolve(result);
  const b: QueryChain = {
    select: vi.fn(() => b),
    eq: vi.fn(() => b),
    neq: vi.fn(() => b),
    is: vi.fn(() => b),
    in: vi.fn(() => b),
    insert: vi.fn(() => b),
    delete: vi.fn(() => b),
    single: vi.fn().mockResolvedValue(result),
    then: promise.then.bind(promise),
  };
  return b;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isQuestionExportFile(value: unknown): value is QuestionExportFile {
  return (
    isRecord(value) &&
    typeof value.body === 'string' &&
    typeof value.contentType === 'string' &&
    typeof value.filename === 'string' &&
    (typeof value.notReimportable === 'number' || value.notReimportable === undefined)
  );
}

/** Reads the export payload of a successful controller response, failing on an error response. */
function exportFileOf(response: ControllerResponse): QuestionExportFile {
  if (!response.success) throw new Error(`expected success, got ${response.error}`);
  if (!isQuestionExportFile(response.data)) throw new Error('expected an export payload');
  return response.data;
}

const ctx: RequestContext = {
  userId: 'teacher-1',
  accountType: AccountType.EDUCATOR,
  traceId: 't',
  url: '',
  method: 'POST',
  activeOrgId: 'org-1',
  orgRoleId: null,
  groupIds: [],
  permissionScopes: {},
};

/** The same caller with no organisation selected in the app. */
const personalCtx: RequestContext = { ...ctx, activeOrgId: null };

const TEACHING =
  'Warszawa jest stolicą od 1596 roku, gdy przeniesiono tu stolicę z Krakowa, i pozostaje nią do dziś.';

const q = (over: Partial<TransferQuestion> = {}): TransferQuestion => ({
  type: 'mcq',
  content: 'Q',
  explanation: TEACHING,
  topics: [],
  answers: [
    { content: 'A', isCorrect: true },
    { content: 'B', isCorrect: false },
  ],
  ...over,
});

/** `total` is the query's exact count; it can exceed the rows PostgREST returned. */
const listed = (rows: unknown[], total = rows.length) => {
  vi.mocked(questionBankService.getById).mockResolvedValue(success({ name: 'B' }));
  vi.mocked(questionService.listBankQuestions).mockResolvedValue(
    success({ questions: rows, total }),
  );
};
const row = (over: Record<string, unknown> = {}) => ({
  type: 'mcq',
  content: 'Q',
  explanation: TEACHING,
  model_answer: null,
  topics: [],
  question_answers: [
    { content: 'A', is_correct: true, order_index: 0 },
    { content: 'B', is_correct: false, order_index: 1 },
  ],
  ...over,
});

describe('QuestionTransferService.exportBank', () => {
  let service: QuestionTransferService;
  beforeEach(() => {
    vi.clearAllMocks();
    service = new QuestionTransferService(() => Promise.resolve(asSupabaseClient({})));
  });

  it('maps the questions of a readable bank, answers in their stored order', async () => {
    vi.mocked(questionBankService.getById).mockResolvedValue(success({ name: 'Fizyka' }));
    vi.mocked(questionService.listBankQuestions).mockResolvedValue(
      success({
        total: 2,
        questions: [
          {
            type: 'mcq',
            content: 'Q1',
            explanation: TEACHING,
            model_answer: null,
            topics: [{ name: 'Mechanika' }],
            question_answers: [
              { content: 'B', is_correct: false, order_index: 1 },
              { content: 'A', is_correct: true, order_index: 0 },
            ],
          },
          {
            type: 'open',
            content: 'Q2',
            explanation: null,
            model_answer: 'Woda paruje, skrapla się w chmury i wraca na ziemię jako opad.',
            topics: [],
            question_answers: [],
          },
        ],
      }),
    );

    const result = await service.exportBank(ctx, 'bank-1');

    expect(questionService.listBankQuestions).toHaveBeenCalledWith('bank-1');
    expect(result.success && result.data).toEqual({
      bankName: 'Fizyka',
      questions: [
        {
          type: 'mcq',
          content: 'Q1',
          explanation: TEACHING,
          topics: ['Mechanika'],
          answers: [
            { content: 'A', isCorrect: true },
            { content: 'B', isCorrect: false },
          ],
        },
        {
          type: 'open',
          content: 'Q2',
          modelAnswer: 'Woda paruje, skrapla się w chmury i wraca na ziemię jako opad.',
          topics: [],
          answers: [],
        },
      ],
      notReimportable: 0,
    });
  });

  it('refuses a bank above the cap instead of shipping the clamped rows', async () => {
    // PostgREST hands back at most 1000 rows (max_rows); the exact total is what decides.
    listed(
      Array.from({ length: 1000 }, () => row()),
      1500,
    );

    const result = await service.exportBank(ctx, 'bank-1');

    expect(result).toMatchObject({ success: false, error: 'UNPROCESSABLE_ENTITY' });
  });

  it('fails instead of answering with fewer questions than the query matched', async () => {
    listed(
      Array.from({ length: 10 }, () => row()),
      12,
    );

    const result = await service.exportBank(ctx, 'bank-1');

    expect(result).toMatchObject({ success: false, error: 'INTERNAL_SERVER' });
  });

  it('exports a bank of exactly the cap', async () => {
    listed(Array.from({ length: 1000 }, () => row()));

    const result = await service.exportBank(ctx, 'bank-1');

    expect(result.success && result.data.questions).toHaveLength(1000);
  });

  it('counts the questions the importer would reject, and exports them anyway', async () => {
    const eleven = Array.from({ length: 11 }, (_, i) => ({
      content: `A${i}`,
      is_correct: i === 0,
      order_index: i,
    }));
    listed([row(), row({ question_answers: eleven })]);

    const result = await service.exportBank(ctx, 'bank-1');

    expect(result.success && result.data.notReimportable).toBe(1);
    expect(result.success && result.data.questions).toHaveLength(2);
  });

  it('answers NOT_FOUND for a bank the caller cannot read, without listing questions', async () => {
    vi.mocked(questionBankService.getById).mockResolvedValue(failure('NOT_FOUND'));

    const result = await service.exportBank(ctx, 'foreign');

    expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
    expect(questionService.listBankQuestions).not.toHaveBeenCalled();
  });

  it('lets a STUDENT caller holding the bank key export (the persona no longer decides)', async () => {
    // Changed behaviour (register row 5): the staff check below is the whole
    // gate, so a student with `question_bank.update` on the bank exports like
    // any other key holder.
    listed([row()], 1);

    const result = await service.exportBank({ ...ctx, accountType: AccountType.STUDENT }, 'bank-1');

    expect(result.success).toBe(true);
    expect(questionBankService.getById).toHaveBeenCalledWith(
      'bank-1',
      expect.objectContaining({
        accountType: AccountType.STUDENT,
      }),
    );
    expect(questionService.listBankQuestions).toHaveBeenCalledWith('bank-1');
  });

  it('refuses a caller without the staff key permission on the bank (R15)', async () => {
    vi.mocked(questionBankService.getById).mockResolvedValue(
      success({ name: 'B', created_by: 'someone-else', organization_id: 'org-1' }),
    );
    vi.mocked(can).mockResolvedValueOnce(false);

    const result = await service.exportBank(ctx, 'bank-1');

    expect(result).toMatchObject({ success: false, error: 'EXPORT_FORBIDDEN' });
    expect(questionService.listBankQuestions).not.toHaveBeenCalled();
  });

  it('refuses a STUDENT without the bank key with EXPORT_FORBIDDEN as well', async () => {
    vi.mocked(questionBankService.getById).mockResolvedValue(
      success({ name: 'B', created_by: 'someone-else', organization_id: 'org-1' }),
    );
    vi.mocked(can).mockResolvedValueOnce(false);

    const result = await service.exportBank({ ...ctx, accountType: AccountType.STUDENT }, 'bank-1');

    expect(result).toMatchObject({ success: false, error: 'EXPORT_FORBIDDEN' });
    expect(questionService.listBankQuestions).not.toHaveBeenCalled();
  });
});

describe('QuestionTransferService.importQuestions', () => {
  let tables: Record<string, QueryChain[]>;
  let inserts: Record<string, InsertedRow[][]>;
  let service: QuestionTransferService;
  let rpcError: { code: string; message: string } | null = null;

  /** `from()` hands out one builder per call; each table may be asked for several times. */
  function setup(overrides: Record<string, Array<Record<string, unknown>>> = {}) {
    inserts = {};
    const queues: Record<string, Array<Record<string, unknown>>> = {
      question_banks: [
        {
          data: {
            id: 'bank-1',
            visibility: 'group',
            created_by: 'teacher-1',
            organization_id: 'org-1',
          },
          error: null,
        },
      ],
      questions: [
        { count: 3, data: null, error: null },
        { data: null, error: null },
        { data: null, error: null },
      ],
      topics: [
        { data: [{ id: 'topic-1', name: 'Mechanika' }], error: null },
        { data: [{ id: 'topic-2', name: 'Optyka' }], error: null },
      ],
      question_options: [{ data: null, error: null }],
      question_topic_assignments: [{ data: null, error: null }],
      ...overrides,
    };
    tables = {};
    rpcError = null;
    const supabase = {
      rpc: vi.fn(() => Promise.resolve({ data: null, error: rpcError })),
      from: vi.fn((table: string) => {
        const result = queues[table]?.shift() ?? { data: null, error: null };
        const b = builder(result);
        const insert = b.insert;
        b.insert = vi.fn((rows: InsertedRow[]) => {
          (inserts[table] ??= []).push(rows);
          return insert(rows);
        });
        (tables[table] ??= []).push(b);
        return b;
      }),
    };
    service = new QuestionTransferService(() => Promise.resolve(asSupabaseClient(supabase)));
    return supabase;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(can).mockResolvedValue(true);
    vi.mocked(check).mockResolvedValue(undefined);
    vi.mocked(limitsResolver.checkLimit).mockResolvedValue(undefined);
  });

  it('refuses a caller without the question.create permission before touching the database', async () => {
    const supabase = setup();
    vi.mocked(can).mockResolvedValue(false);

    await expect(service.importQuestions(ctx, 'bank-1', [q()])).rejects.toThrow();
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('answers NOT_FOUND for an unknown bank', async () => {
    setup({ question_banks: [{ data: null, error: null }] });
    const result = await service.importQuestions(ctx, 'nope', [q()]);
    expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
  });

  it('requires the right to update the bank', async () => {
    setup();
    vi.mocked(check).mockRejectedValue(new Error('FORBIDDEN'));
    await expect(service.importQuestions(ctx, 'bank-1', [q()])).rejects.toThrow('FORBIDDEN');
    expect(inserts.questions).toBeUndefined();
  });

  it('checks the plan limit for the whole batch before writing anything', async () => {
    setup();
    vi.mocked(limitsResolver.checkLimit).mockRejectedValue(new Error('USAGE_LIMIT_EXCEEDED'));

    await expect(service.importQuestions(ctx, 'bank-1', [q(), q(), q()])).rejects.toThrow(
      'USAGE_LIMIT_EXCEEDED',
    );
    expect(limitsResolver.checkLimit).toHaveBeenCalledWith(ctx, 'max_questions', 3, 3);
    expect(inserts.questions).toBeUndefined();
  });

  it('hands the parsed questions to one database function and writes no table itself', async () => {
    const supabase = setup();
    const questions = [q({ content: 'One' }), q({ content: 'Two', type: 'open', answers: [] })];

    const result = await service.importQuestions(ctx, 'bank-1', questions);

    expect(result.success && result.data).toEqual({ imported: 2 });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith('import_bank_questions', {
      p_bank_id: 'bank-1',
      p_questions: questions,
    });
    expect(inserts).toEqual({});
  });

  // The authz mock resolves `check`, but the real `can()` (`own` scope) refuses these
  // cross-scope contexts with FORBIDDEN before this branch. The plan bucket still follows
  // the bank tenant so it stays correct if that refusal is lifted.
  it('counts a personal bank against the personal plan even when an organisation is active', async () => {
    setup({
      question_banks: [
        { data: { id: 'bank-1', created_by: 'teacher-1', organization_id: null }, error: null },
      ],
    });

    await service.importQuestions(ctx, 'bank-1', [q()]);

    // A personal bucket is `IS NULL`, never `eq(col, null)` (the 22P02/500 case).
    expect(firstRecorded(tables.questions).eq.mock.calls.map((call) => call[0])).toEqual([
      'created_by',
    ]);
    expect(firstRecorded(tables.questions).is).toHaveBeenCalledWith('organization_id', null);
    expect(firstCall(vi.mocked(limitsResolver.checkLimit))[0].activeOrgId).toBeNull();
  });

  it('counts against the plan of the bank organisation when no organisation is active', async () => {
    setup();

    await service.importQuestions(personalCtx, 'bank-1', [q()]);

    expect(firstRecorded(tables.questions).eq).toHaveBeenCalledWith('organization_id', 'org-1');
    expect(firstCall(vi.mocked(limitsResolver.checkLimit))[0].activeOrgId).toBe('org-1');
  });

  it.each([
    ['42501', 'FORBIDDEN'],
    ['P0002', 'NOT_FOUND'],
  ])('maps the database error %s to %s', async (code, expected) => {
    setup();
    rpcError = { code, message: 'refused' };

    const result = await service.importQuestions(ctx, 'bank-1', [q()]);

    expect(result).toMatchObject({ success: false, error: expected });
  });
});

describe('QuestionTransferController', () => {
  const service = { exportBank: vi.fn(), importQuestions: vi.fn() };
  const controller = new QuestionTransferController(asService<QuestionTransferService>(service));

  beforeEach(() => vi.clearAllMocks());

  it('exports CSV by default with a safe ASCII file name', async () => {
    service.exportBank.mockResolvedValue(
      success({
        bankName: 'Łódź: "Ćwiczenia"/1',
        questions: [q({ type: 'open', answers: [] })],
        notReimportable: 0,
      }),
    );

    const response = await controller.exportBank('b', {}, ctx);

    expect(response).toMatchObject({ success: true });
    const file = exportFileOf(response);
    expect(file.notReimportable).toBe(0);
    expect(file.filename).toBe('questions-lodz-cwiczenia-1.csv');
    expect(file.contentType).toBe('text/csv; charset=utf-8');
    expect(file.body.startsWith('﻿type,content')).toBe(true);
  });

  it('exports JSON with the format version, bank name and questions', async () => {
    service.exportBank.mockResolvedValue(success({ bankName: 'B', questions: [q()] }));

    const response = await controller.exportBank('b', { format: 'json' }, ctx);
    const file = exportFileOf(response);

    expect(file.filename).toBe('questions-b.json');
    expect(JSON.parse(file.body)).toMatchObject({ version: 1, bank: 'B', questions: [q()] });
  });

  it('answers 422 for an unknown format and for an invalid import body', async () => {
    expect(await controller.exportBank('b', { format: 'xml' }, ctx)).toMatchObject({
      success: false,
      statusCode: 422,
    });
    expect(await controller.importQuestions('b', { questions: [] }, ctx)).toMatchObject({
      success: false,
      statusCode: 422,
    });
    expect(await controller.importQuestions('b', null, ctx)).toMatchObject({
      success: false,
      statusCode: 422,
    });
    expect(service.importQuestions).not.toHaveBeenCalled();
  });

  it('answers 201 with the number of imported questions', async () => {
    service.importQuestions.mockResolvedValue(success({ imported: 1 }));

    const response = await controller.importQuestions('b', { questions: [q()] }, ctx);

    expect(response).toMatchObject({ success: true, statusCode: 201, data: { imported: 1 } });
    expect(service.importQuestions).toHaveBeenCalledWith(ctx, 'b', [
      expect.objectContaining({ content: 'Q', topics: [] }),
    ]);
  });
});
