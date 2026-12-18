import { AccountType, type RequestContext } from '@studiq/authz';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { QuestionController } from '@studiq/server/controllers/question.controller';
import { COPY_LABEL_MAX_LENGTH } from '@studiq/server/lib/question-copy';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { failure, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { QuestionService } from '@studiq/server/services/question.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type FailureResponse = Extract<ControllerResponse, { success: false }>;

/** The slice of the PostgREST chain `mockBankLookup` walks. */
interface QueryChain {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
}

/**
 * The controller answers with a union. Tests assert the branch themselves first,
 * then read the payload through this view instead of casting the response to `any`.
 */
function envelope(response: ControllerResponse) {
  return response as {
    success: boolean;
    statusCode: number;
    data?: unknown;
    error?: FailureResponse['error'];
    details?: FailureResponse['details'];
  };
}

function createMockQuestionService() {
  // The mocked methods never touch the database, so the client factory only
  // has to satisfy the constructor's type.
  return Object.assign(new QuestionService(() => Promise.reject(new Error('unused'))), {
    create: vi.fn(),
    list: vi.fn(),
    getById: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    exposureLedger: vi.fn(),
    studyReveal: vi.fn(),
    duplicate: vi.fn(),
    batchDelete: vi.fn(),
    batchTopics: vi.fn(),
    batchCopy: vi.fn(),
    usage: vi.fn(),
  });
}

const mockCtx: RequestContext = {
  traceId: 'test-trace',
  userId: 'test-user-id',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '/test',
  method: 'GET',
  groupIds: [],
  permissionScopes: {},
};

function mockBankLookup(bankId: string) {
  const queryChain: QueryChain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({
      data: {
        id: bankId,
        created_by: mockCtx.userId,
        organization_id: null,
        visibility: 'personal',
      },
      error: null,
    }),
  };
  const mockSupabase = mockSupabaseClient();
  mockSupabase.from.mockReturnValue(queryChain);
  vi.mocked(createClient).mockResolvedValue(mockSupabase);
}

describe('QuestionController', () => {
  let mockService: ReturnType<typeof createMockQuestionService>;
  let controller: QuestionController;

  beforeEach(() => {
    vi.clearAllMocks();
    mockService = createMockQuestionService();
    controller = new QuestionController(mockService);
  });

  describe('create', () => {
    const VALID_BANK_ID = '00000000-0000-4000-8020-000000000001';

    it('returns success when service creates successfully', async () => {
      mockBankLookup(VALID_BANK_ID);
      const body = {
        bankId: VALID_BANK_ID,
        type: 'mcq',
        content: 'What is 2+2?',
        explanation:
          'Cztery jest poprawne, bo dodanie dwóch jedynek daje dokładnie cztery, a nie pięć — to pierwszy krok do zrozumienia dodawania.',
        answers: [{ content: '4', isCorrect: true }],
      };
      const created = { id: 'q-1', ...body };
      mockService.create.mockResolvedValueOnce(success(created));

      const response = await controller.create(body, mockCtx);

      expect(response).toEqual({ success: true, statusCode: 201, data: created });
    });

    it('returns UNPROCESSABLE_ENTITY when body fails validation', async () => {
      const response = await controller.create({ type: 'mcq', content: '' }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns error when service returns failure', async () => {
      mockBankLookup(VALID_BANK_ID);
      mockService.create.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.create(
        {
          bankId: VALID_BANK_ID,
          type: 'mcq',
          content: 'Q',
          explanation:
            'Cztery jest poprawne, bo dodanie dwóch jedynek daje dokładnie cztery, a nie pięć — to pierwszy krok do zrozumienia dodawania.',
          answers: [{ content: 'A', isCorrect: true }],
        },
        mockCtx,
      );

      expect(response).toEqual({ success: false, statusCode: 500, error: 'INTERNAL_SERVER' });
    });

    it('passes bankVisibility to service when bankId is valid', async () => {
      const bankId = '550e8400-e29b-41d4-a716-446655440000';
      const body = {
        type: 'mcq',
        content: 'Q',
        bankId,
        explanation:
          'Cztery jest poprawne, bo dodanie dwóch jedynek daje dokładnie cztery, a nie pięć — to pierwszy krok do zrozumienia dodawania.',
        answers: [{ content: 'A', isCorrect: true }],
      };
      const created = { id: 'q-1', content: 'Q', bank_id: bankId };
      mockService.create.mockResolvedValueOnce(success(created));

      const queryChain: QueryChain = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({
          data: {
            id: bankId,
            created_by: mockCtx.userId,
            organization_id: null,
            visibility: 'personal',
          },
          error: null,
        }),
      };
      const mockSupabase = mockSupabaseClient();
      mockSupabase.from.mockReturnValue(queryChain);
      vi.mocked(createClient).mockResolvedValue(mockSupabase);

      const response = await controller.create(body, mockCtx);

      expect(response).toEqual({ success: true, statusCode: 201, data: created });
      expect(mockService.create).toHaveBeenCalledWith(
        expect.objectContaining({ bankId }),
        mockCtx,
        'personal',
      );
    });
  });

  describe('list', () => {
    it('returns questions without filters', async () => {
      const questions = [{ id: 'q-1', content: 'Q1' }];
      mockService.list.mockResolvedValueOnce(success(questions));

      const response = await controller.list(mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: questions });
    });

    it('passes the parsed filters, with defaults, to the service', async () => {
      mockService.list.mockResolvedValueOnce(success([]));
      const bankId = '11111111-1111-4111-8111-111111111111';

      await controller.list(mockCtx, { bankId, type: 'mcq' });

      expect(mockService.list).toHaveBeenCalledWith(mockCtx, {
        bankId,
        type: 'mcq',
        limit: 25,
        sortOrder: 'desc',
        topicIds: [],
      });
    });

    it('passes paging, search and sort to the service as numbers and enums (#651)', async () => {
      mockService.list.mockResolvedValueOnce(success({ items: [], total: 0, page: 2, limit: 10 }));

      await controller.list(mockCtx, {
        page: '2',
        limit: '10',
        search: ' algebra ',
        sortBy: 'content',
        sortOrder: 'asc',
      });

      expect(mockService.list).toHaveBeenCalledWith(mockCtx, {
        page: 2,
        limit: 10,
        search: 'algebra',
        sortBy: 'content',
        sortOrder: 'asc',
        topicIds: [],
      });
    });

    it('answers 422 for an invalid query without calling the service', async () => {
      const response = await controller.list(mockCtx, { page: '0', sortBy: 'password' });

      expect(response).toMatchObject({
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
      });
      expect(mockService.list).not.toHaveBeenCalled();
    });

    it('returns failure when service returns failure', async () => {
      mockService.list.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.list(mockCtx);

      expect(response).toEqual({ success: false, statusCode: 500, error: 'INTERNAL_SERVER' });
    });
  });

  describe('getById', () => {
    it('returns question when found', async () => {
      const question = { id: 'q-1', content: 'Q1' };
      mockService.getById.mockResolvedValueOnce(success(question));

      const response = await controller.getById('q-1', mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: question });
    });

    it('returns NOT_FOUND when service returns failure', async () => {
      mockService.getById.mockResolvedValueOnce(failure('NOT_FOUND'));

      const response = await controller.getById('nonexistent', mockCtx);

      expect(response).toEqual({ success: false, statusCode: 404, error: 'NOT_FOUND' });
    });
  });

  describe('update', () => {
    it('returns success when service updates successfully', async () => {
      const updated = { id: 'q-1', content: 'Updated' };
      mockService.update.mockResolvedValueOnce(success(updated));

      const response = await controller.update('q-1', { content: 'Updated' }, mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: updated });
    });

    it('returns UNPROCESSABLE_ENTITY when body fails validation', async () => {
      const response = await controller.update('q-1', { content: '' }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns FORBIDDEN when service returns failure', async () => {
      mockService.update.mockResolvedValueOnce(failure('FORBIDDEN'));

      const response = await controller.update('q-1', { content: 'Updated' }, mockCtx);

      expect(response).toEqual({ success: false, statusCode: 403, error: 'FORBIDDEN' });
    });
  });

  describe('delete', () => {
    it('returns success when service deletes successfully', async () => {
      mockService.delete.mockResolvedValueOnce(success(undefined));

      const response = await controller.delete('q-1', mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: { success: true } });
    });

    it('returns error when service returns failure', async () => {
      mockService.delete.mockResolvedValueOnce(failure('FORBIDDEN'));

      const response = await controller.delete('q-1', mockCtx);

      expect(response).toEqual({ success: false, statusCode: 403, error: 'FORBIDDEN' });
    });
  });

  describe('ledger permission gate (ADR-0015 §7, phase 2b-6)', () => {
    const inOrg = { ...mockCtx, activeOrgId: 'org-1', orgRoleId: 'role-1' };

    it('a caller inside an org without question_bank.update is 403', async () => {
      const response = await controller.ledger('q-1', { ...inOrg, permissionScopes: {} });
      expect(response).toEqual({ success: false, statusCode: 403, error: 'FORBIDDEN' });
      expect(mockService.exposureLedger).not.toHaveBeenCalled();
    });

    it.each(['own', 'organization'] as const)(
      'a caller holding question_bank.update at %s scope passes the gate',
      async (scope) => {
        mockService.exposureLedger.mockResolvedValueOnce(success([]));
        const response = await controller.ledger('q-1', {
          ...inOrg,
          permissionScopes: { 'question_bank.update': scope },
        });
        expect(response).toEqual({ success: true, statusCode: 200, data: [] });
      },
    );

    // #961: a content write cannot hold `group`, so a surviving row is no grant.
    it('a stored group content write is refused', async () => {
      const response = await controller.ledger('q-1', {
        ...inOrg,
        permissionScopes: { 'question_bank.update': 'group' },
      });
      expect(response).toEqual({ success: false, statusCode: 403, error: 'FORBIDDEN' });
      expect(mockService.exposureLedger).not.toHaveBeenCalled();
    });

    it('a student-persona holder of the key is allowed (D13)', async () => {
      mockService.exposureLedger.mockResolvedValueOnce(success([]));
      const response = await controller.ledger('q-1', {
        ...inOrg,
        accountType: AccountType.STUDENT,
        permissionScopes: { 'question_bank.update': 'organization' },
      });
      expect(response).toEqual({ success: true, statusCode: 200, data: [] });
    });
  });

  describe('duplicate (#1357)', () => {
    const inOrg = { ...mockCtx, activeOrgId: 'org-1', orgRoleId: 'role-1' };
    const copy = { id: 'q-copy' };

    it('answers 201 with the copy', async () => {
      mockService.duplicate.mockResolvedValueOnce(success(copy));

      const response = await controller.duplicate('q-1', { label: '(kopia)' }, mockCtx);

      expect(response).toEqual({ success: true, statusCode: 201, data: copy });
      expect(mockService.duplicate).toHaveBeenCalledWith('q-1', { label: '(kopia)' }, mockCtx);
    });

    it.each([null, undefined, {}])(
      'treats the body %j as a request with no label',
      async (body) => {
        mockService.duplicate.mockResolvedValueOnce(success(copy));

        await controller.duplicate('q-1', body, mockCtx);

        expect(mockService.duplicate).toHaveBeenCalledWith('q-1', {}, mockCtx);
      },
    );

    it('trims the label', async () => {
      mockService.duplicate.mockResolvedValueOnce(success(copy));

      await controller.duplicate('q-1', { label: '  (copy)  ' }, mockCtx);

      expect(mockService.duplicate).toHaveBeenCalledWith('q-1', { label: '(copy)' }, mockCtx);
    });

    it.each([
      ['empty', { label: '' }],
      ['only spaces', { label: '   ' }],
      ['too long', { label: 'x'.repeat(COPY_LABEL_MAX_LENGTH + 1) }],
      ['not text', { label: 5 }],
    ])('answers 422 for a label that is %s, and calls nothing', async (_name, body) => {
      const response = await controller.duplicate('q-1', body, mockCtx);

      expect(response).toMatchObject({
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
      });
      expect(mockService.duplicate).not.toHaveBeenCalled();
    });

    it('accepts a label of the longest length', async () => {
      const label = 'x'.repeat(COPY_LABEL_MAX_LENGTH);
      mockService.duplicate.mockResolvedValueOnce(success(copy));

      await controller.duplicate('q-1', { label }, mockCtx);

      expect(mockService.duplicate).toHaveBeenCalledWith('q-1', { label }, mockCtx);
    });

    it('is refused for a caller in an organisation without question.create', async () => {
      await expect(
        controller.duplicate('q-1', {}, { ...inOrg, permissionScopes: {} }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(mockService.duplicate).not.toHaveBeenCalled();
    });

    it.each([
      ['NOT_FOUND', 404],
      ['FORBIDDEN', 403],
    ] as const)('maps the service failure %s to %d', async (error, statusCode) => {
      mockService.duplicate.mockResolvedValueOnce(failure(error));

      const response = await controller.duplicate('q-1', {}, mockCtx);

      expect(response).toEqual({ success: false, statusCode, error });
    });
  });

  describe('studyReveal (#1175)', () => {
    const reveal = {
      type: 'mcq' as const,
      explanation: 'Because A',
      modelAnswer: null,
      correctOptionIds: [],
    };

    it('delegates the parsed body to the service', async () => {
      mockService.studyReveal.mockResolvedValueOnce(success(reveal));

      const response = await controller.studyReveal('q-1', { includeKey: true }, mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: reveal });
      expect(mockService.studyReveal).toHaveBeenCalledWith('q-1', { includeKey: true }, mockCtx);
    });

    it('treats an absent body as an empty reveal request', async () => {
      mockService.studyReveal.mockResolvedValueOnce(success(reveal));

      await controller.studyReveal('q-1', null, mockCtx);

      expect(mockService.studyReveal).toHaveBeenCalledWith('q-1', {}, mockCtx);
    });

    it('answers 422 for a malformed body without calling the service', async () => {
      const response = await controller.studyReveal('q-1', { includeKey: 'yes' }, mockCtx);

      expect(response).toMatchObject({
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
      });
      expect(mockService.studyReveal).not.toHaveBeenCalled();
    });

    it('maps a sealed or missing item to 404', async () => {
      mockService.studyReveal.mockResolvedValueOnce(failure('NOT_FOUND'));

      const response = await controller.studyReveal('q-1', {}, mockCtx);

      expect(response).toEqual({ success: false, statusCode: 404, error: 'NOT_FOUND' });
    });
  });

  describe('bulk actions (#1333)', () => {
    const ids = [crypto.randomUUID()];
    const bankId = crypto.randomUUID();
    const topicId = crypto.randomUUID();
    const actions = [
      ['batchDelete', { ids }],
      ['batchTopics', { ids, operation: 'add', topicIds: [topicId] }],
      ['batchCopy', { ids, targetBankId: bankId }],
    ] as const;

    it.each(actions)('%s answers 422 for a malformed body, before the service', async (name) => {
      const response = await controller[name]({ ids: ['not-a-uuid'] }, mockCtx);

      expect(response).toMatchObject({
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
      });
      expect(mockService[name]).not.toHaveBeenCalled();
    });

    it.each(actions)(
      '%s passes the parsed body and the caller to the service',
      async (name, body) => {
        const result = { done: ids, skipped: [] };
        mockService[name].mockResolvedValueOnce(success(result));

        const response = await controller[name](body, mockCtx);

        expect(response).toEqual({ success: true, statusCode: 200, data: result });
        expect(mockService[name]).toHaveBeenCalledWith(body, mockCtx);
      },
    );

    it('batchCopy needs `question.create`, as a single create does', async () => {
      const caller: RequestContext = {
        ...mockCtx,
        activeOrgId: 'org-1',
        permissionScopes: { 'question_bank.update': 'organization' },
      };

      await expect(controller.batchCopy({ ids, targetBankId: bankId }, caller)).rejects.toThrow(
        'FORBIDDEN',
      );
      expect(mockService.batchCopy).not.toHaveBeenCalled();
    });

    it.each(actions)('%s keeps the error of a refused batch', async (name, body) => {
      mockService[name].mockResolvedValueOnce(failure('NOT_FOUND'));

      const response = await controller[name](body, mockCtx);

      expect(response).toEqual({ success: false, statusCode: 404, error: 'NOT_FOUND' });
    });
  });

  describe('usage (#1323)', () => {
    it('answers 422 for a path id that is not a uuid, before any read', async () => {
      const response = await controller.usage('not-a-uuid', mockCtx);

      expect(response).toMatchObject({
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
      });
      expect(mockService.usage).not.toHaveBeenCalled();
    });

    it('reads the usage of a valid id and answers it', async () => {
      const id = crypto.randomUUID();
      const usage = { quizzes: [], assignments: [] };
      mockService.usage.mockResolvedValueOnce(success({ [id]: usage }));

      const response = await controller.usage(id, mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: usage });
      expect(mockService.usage).toHaveBeenCalledWith([id], mockCtx);
    });

    it('answers 403 for an id the caller may not audit', async () => {
      const id = crypto.randomUUID();
      mockService.usage.mockResolvedValueOnce(success({}));

      const response = await controller.usage(id, mockCtx);

      expect(response).toEqual({ success: false, statusCode: 403, error: 'FORBIDDEN' });
    });
  });
});
