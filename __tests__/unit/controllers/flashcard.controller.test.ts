import { AccountType, type RequestContext } from '@studiq/authz';
import { FlashcardController } from '@studiq/server/controllers/flashcard.controller';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { failure, success } from '@studiq/server/lib/service-result';
import type { FlashcardService } from '@studiq/server/services/flashcard.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asService } from '#test/helpers/service-double';

type FailureResponse = Extract<ControllerResponse, { success: false }>;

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

function createMockService() {
  return {
    create: vi.fn(),
    list: vi.fn(),
    bulkCreate: vi.fn(),
    getById: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    batchDelete: vi.fn(),
    batchMove: vi.fn(),
  };
}

let mockService: ReturnType<typeof createMockService>;
let controller: FlashcardController;

const mockCtx: RequestContext = {
  traceId: 'test-trace',
  userId: 'test-user-id',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: 'http://localhost',
  method: 'GET',
  groupIds: [],
  permissionScopes: {},
};

describe('FlashcardController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockService = createMockService();
    controller = new FlashcardController(asService<FlashcardService>(mockService));
  });

  describe('create', () => {
    const validDeckId = '550e8400-e29b-41d4-a716-446655440000';

    it('returns success when service creates successfully', async () => {
      const body = { front: 'Q', back: 'A', deckId: validDeckId };
      const created = { id: 'fc-1', ...body };
      mockService.create.mockResolvedValueOnce(success(created));

      const response = await controller.create(body, mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(201);
      expect(envelope(response).data).toEqual(created);
    });

    it('returns UNPROCESSABLE_ENTITY when body fails validation', async () => {
      const response = await controller.create(
        { front: '', back: 'A', deckId: validDeckId },
        mockCtx,
      );

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns error when service returns failure', async () => {
      mockService.create.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.create(
        { front: 'Q', back: 'A', deckId: validDeckId },
        mockCtx,
      );

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(envelope(response).error).toBe('INTERNAL_SERVER');
    });
  });

  describe('list', () => {
    it('returns flashcards with context', async () => {
      const flashcards = [{ id: 'fc-1', front: 'Q', back: 'A' }];
      mockService.list.mockResolvedValueOnce(success(flashcards));

      const response = await controller.list(mockCtx, {
        topicIds: ['550e8400-e29b-41d4-a716-446655440001'],
      });

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(envelope(response).data).toEqual(flashcards);
      expect(mockService.list).toHaveBeenCalledWith(
        mockCtx,
        expect.objectContaining({ topicIds: ['550e8400-e29b-41d4-a716-446655440001'] }),
      );
    });

    it('passes filters and context to service', async () => {
      mockService.list.mockResolvedValueOnce(success([]));

      await controller.list(mockCtx, {
        topicIds: ['550e8400-e29b-41d4-a716-446655440001'],
        deckIds: ['550e8400-e29b-41d4-a716-446655440002'],
      });

      expect(mockService.list).toHaveBeenCalledWith(
        mockCtx,
        expect.objectContaining({
          topicIds: ['550e8400-e29b-41d4-a716-446655440001'],
          deckIds: ['550e8400-e29b-41d4-a716-446655440002'],
        }),
      );
    });

    it('passes untagged and topic filters through the service', async () => {
      mockService.list.mockResolvedValueOnce(success([]));

      const response = await controller.list(mockCtx, { untagged: true });

      expect(response.success).toBe(true);
      expect(mockService.list).toHaveBeenCalledWith(
        mockCtx,
        expect.objectContaining({ untagged: true }),
      );
    });

    it('rejects untagged combined with topicIds as invalid input', async () => {
      const response = await controller.list(mockCtx, {
        untagged: true,
        topicIds: ['550e8400-e29b-41d4-a716-446655440001'],
      });

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
      expect(mockService.list).not.toHaveBeenCalled();
    });

    it('returns success when no filters provided', async () => {
      mockService.list.mockResolvedValueOnce(
        success({ items: [], nextCursor: null, hasMore: false }),
      );

      const response = await controller.list(mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
    });
  });

  describe('bulkCreate', () => {
    const validDeckId = '550e8400-e29b-41d4-a716-446655440000';

    it('returns success when service bulk creates successfully', async () => {
      const body = { cards: [{ front: 'Q1', back: 'A1' }], deckId: validDeckId };
      const created = [{ id: 'fc-1', front: 'Q1', back: 'A1' }];
      mockService.bulkCreate.mockResolvedValueOnce(success(created));

      const response = await controller.bulkCreate(body, mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(201);
      expect(envelope(response).data).toEqual(created);
    });

    it('returns UNPROCESSABLE_ENTITY when body fails validation', async () => {
      const response = await controller.bulkCreate({ cards: [] }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns error when service returns failure', async () => {
      mockService.bulkCreate.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.bulkCreate(
        { cards: [{ front: 'Q', back: 'A' }], deckId: validDeckId },
        mockCtx,
      );

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(envelope(response).error).toBe('INTERNAL_SERVER');
    });
  });

  describe('getById', () => {
    it('returns flashcard when found', async () => {
      const flashcard = { id: 'fc-1', front: 'Q', back: 'A' };
      mockService.getById.mockResolvedValueOnce(success(flashcard));

      const response = await controller.getById('fc-1', mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(envelope(response).data).toEqual(flashcard);
      expect(mockService.getById).toHaveBeenCalledWith('fc-1', mockCtx);
    });

    it('returns NOT_FOUND when service returns failure', async () => {
      mockService.getById.mockResolvedValueOnce(failure('NOT_FOUND'));

      const response = await controller.getById('nonexistent', mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(404);
      expect(envelope(response).error).toBe('NOT_FOUND');
    });

    it('returns error when service returns failure', async () => {
      mockService.getById.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.getById('fc-1', mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(envelope(response).error).toBe('INTERNAL_SERVER');
    });
  });

  describe('update', () => {
    it('returns success when service updates successfully', async () => {
      const updated = { id: 'fc-1', front: 'Updated' };
      mockService.update.mockResolvedValueOnce(success(updated));

      const response = await controller.update('fc-1', { front: 'Updated' }, mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(envelope(response).data).toEqual(updated);
    });

    it('returns UNPROCESSABLE_ENTITY when body fails validation', async () => {
      const response = await controller.update('fc-1', { front: '' }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns FORBIDDEN when service returns failure', async () => {
      mockService.update.mockResolvedValueOnce(failure('FORBIDDEN'));

      const response = await controller.update('fc-1', { front: 'Updated' }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(403);
      expect(envelope(response).error).toBe('FORBIDDEN');
    });

    it('returns error when service returns failure', async () => {
      mockService.update.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.update('fc-1', { front: 'Updated' }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(envelope(response).error).toBe('INTERNAL_SERVER');
    });
  });

  describe('batchDelete', () => {
    const validId = '550e8400-e29b-41d4-a716-446655440000';

    it('returns success when service deletes the batch successfully', async () => {
      mockService.batchDelete.mockResolvedValueOnce(success({ deleted: 1 }));

      const response = await controller.batchDelete({ ids: [validId] }, mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(envelope(response).data).toEqual({ deleted: 1 });
      expect(mockService.batchDelete).toHaveBeenCalledWith({ ids: [validId] }, mockCtx);
    });

    it('returns UNPROCESSABLE_ENTITY for invalid ids', async () => {
      const response = await controller.batchDelete({ ids: 'invalid' }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
      expect(mockService.batchDelete).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN when service returns failure', async () => {
      mockService.batchDelete.mockResolvedValueOnce(failure('FORBIDDEN'));

      const response = await controller.batchDelete({ ids: [validId] }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(403);
      expect(envelope(response).error).toBe('FORBIDDEN');
    });
  });

  describe('batchMove', () => {
    const validId = '550e8400-e29b-41d4-a716-446655440000';
    const sourceDeckId = '550e8400-e29b-41d4-a716-446655440001';
    const targetDeckId = '550e8400-e29b-41d4-a716-446655440002';

    it('returns success when the service moves the cards', async () => {
      mockService.batchMove.mockResolvedValueOnce(success({ moved: 1 }));

      const body = { ids: [validId], sourceDeckId, targetDeckId };
      const response = await controller.batchMove(body, mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(envelope(response).data).toEqual({ moved: 1 });
      expect(mockService.batchMove).toHaveBeenCalledWith(body, mockCtx);
    });

    it('returns UNPROCESSABLE_ENTITY when the id list is empty', async () => {
      const response = await controller.batchMove({ ids: [], sourceDeckId, targetDeckId }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
      expect(envelope(response).details?.length).toBeGreaterThan(0);
      expect(mockService.batchMove).not.toHaveBeenCalled();
    });

    it('returns UNPROCESSABLE_ENTITY when targetDeckId is missing', async () => {
      const response = await controller.batchMove({ ids: [validId], sourceDeckId }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(envelope(response).error).toBe('UNPROCESSABLE_ENTITY');
      expect(envelope(response).details?.length).toBeGreaterThan(0);
      expect(mockService.batchMove).not.toHaveBeenCalled();
    });

    it('returns FORBIDDEN when the service returns failure', async () => {
      mockService.batchMove.mockResolvedValueOnce(failure('FORBIDDEN'));

      const response = await controller.batchMove(
        { ids: [validId], sourceDeckId, targetDeckId },
        mockCtx,
      );

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(403);
      expect(envelope(response).error).toBe('FORBIDDEN');
    });
  });

  describe('delete', () => {
    it('returns success when service deletes successfully', async () => {
      mockService.delete.mockResolvedValueOnce(success(undefined));

      const response = await controller.delete('fc-1', mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(envelope(response).data).toEqual({ success: true });
    });

    it('returns 403 when service fails with FORBIDDEN', async () => {
      mockService.delete.mockResolvedValueOnce(failure('FORBIDDEN'));

      const response = await controller.delete('fc-1', mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(403);
      expect(envelope(response).error).toBe('FORBIDDEN');
    });

    it('returns 500 when service fails with INTERNAL_SERVER', async () => {
      mockService.delete.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.delete('fc-1', mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(envelope(response).error).toBe('INTERNAL_SERVER');
    });
  });
});
