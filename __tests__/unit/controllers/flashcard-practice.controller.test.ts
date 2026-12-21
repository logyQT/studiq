import { AccountType, type RequestContext } from '@studiq/authz';
import { FlashcardPracticeController } from '@studiq/server/controllers/flashcard-practice.controller';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { failure, success } from '@studiq/server/lib/service-result';
import type { FlashcardPracticeService } from '@studiq/server/services/flashcard-practice.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asService } from '#test/helpers/service-double';

function createMockService() {
  return {
    log: vi.fn(),
    getDueCards: vi.fn(),
    getDueBreakdown: vi.fn(),
    getDueCount: vi.fn(),
    getStatsForFlashcard: vi.fn(),
    getStatsAll: vi.fn(),
    getCardsForPractice: vi.fn(),
  };
}

let mockService: ReturnType<typeof createMockService>;
let controller: FlashcardPracticeController;

const mockCtx: RequestContext = {
  traceId: 'test-trace',
  userId: 'test-user-id',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: 'http://localhost',
  method: 'POST',
  groupIds: [],
  permissionScopes: {},
};

function dataOf<T>(response: ControllerResponse<T>): T | undefined {
  return response.success ? response.data : undefined;
}

/** The failure branch of a controller response, so `error` / `details` are typed. */
function failureOf(response: ControllerResponse) {
  return response.success ? undefined : response;
}

describe('FlashcardPracticeController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockService = createMockService();
    controller = new FlashcardPracticeController(asService<FlashcardPracticeService>(mockService));
  });

  describe('log', () => {
    it('returns success when service logs successfully', async () => {
      const body = { wasCorrect: true };
      const result = {
        practice: { id: 'p-1', flashcard_id: 'fc-1', was_correct: true },
        reviewState: { id: 'rs-1', easiness_factor: 2.6, interval_days: 1, repetitions: 1 },
      };
      mockService.log.mockResolvedValueOnce(success(result));

      const response = await controller.log('fc-1', body, mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(201);
      expect(dataOf(response)).toEqual(result);
    });

    it('returns success with optional fields', async () => {
      const body = { wasCorrect: true, responseTimeMs: 1500, confidenceLevel: 4 };
      const result = {
        practice: {
          id: 'p-1',
          flashcard_id: 'fc-1',
          was_correct: true,
          response_time_ms: 1500,
          confidence_level: 4,
        },
        reviewState: { easiness_factor: 2.6, interval_days: 6, repetitions: 2 },
      };
      mockService.log.mockResolvedValueOnce(success(result));

      const response = await controller.log('fc-1', body, mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(201);
      expect(dataOf(response)).toEqual(result);
    });

    it('returns UNPROCESSABLE_ENTITY when body fails validation', async () => {
      const response = await controller.log('fc-1', { responseTimeMs: 1000 }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(failureOf(response)?.error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns error when service returns failure', async () => {
      mockService.log.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.log('fc-1', { wasCorrect: true }, mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(failureOf(response)?.error).toBe('INTERNAL_SERVER');
    });

    it('defaults the forwarded mode to "review" when the body omits it (#617)', async () => {
      mockService.log.mockResolvedValueOnce(success({ practice: null, reviewState: null }));

      await controller.log('fc-1', { wasCorrect: true }, mockCtx);

      expect(mockService.log).toHaveBeenCalledWith(
        'fc-1',
        true,
        mockCtx,
        undefined,
        undefined,
        undefined,
        'review',
      );
    });

    it('forwards mode "cram" as the 7th service argument (#617)', async () => {
      mockService.log.mockResolvedValueOnce(success({ practice: null, reviewState: null }));

      await controller.log('fc-1', { wasCorrect: true, mode: 'cram' }, mockCtx);

      expect(mockService.log).toHaveBeenCalledWith(
        'fc-1',
        true,
        mockCtx,
        undefined,
        undefined,
        undefined,
        'cram',
      );
    });
  });

  describe('getDueCards', () => {
    it('returns due cards for user', async () => {
      const dueCards = [{ id: 'fc-1', front: 'Q', back: 'A', reviewState: null }];
      mockService.getDueCards.mockResolvedValueOnce(success(dueCards));

      const response = await controller.getDueCards(mockCtx, {}, 20);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(dataOf(response)).toEqual(dueCards);
    });

    it('returns error when service returns failure', async () => {
      mockService.getDueCards.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.getDueCards(mockCtx, {}, 20);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(failureOf(response)?.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('getDueBreakdown', () => {
    it('returns due breakdown', async () => {
      const breakdown = {
        total: 10,
        byTopic: { 't-1': 5, 't-2': 5 },
        byDeck: { 'd-1': 7, 'd-2': 3 },
      };
      mockService.getDueBreakdown.mockResolvedValueOnce(success(breakdown));

      const response = await controller.getDueBreakdown(mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(dataOf(response)).toEqual(breakdown);
    });

    it('returns error when service returns failure', async () => {
      mockService.getDueBreakdown.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.getDueBreakdown(mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(failureOf(response)?.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('getDueCount', () => {
    it('returns due count', async () => {
      mockService.getDueCount.mockResolvedValueOnce(success({ count: 5 }));

      const response = await controller.getDueCount(mockCtx, {});

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(dataOf(response)).toEqual({ count: 5 });
    });
  });

  describe('getStatsForFlashcard', () => {
    it('returns stats for flashcard', async () => {
      const stats = {
        totalAttempts: 10,
        correctRate: 80,
        averageResponseTimeMs: 2000,
        reviewState: null,
      };
      mockService.getStatsForFlashcard.mockResolvedValueOnce(success(stats));

      const response = await controller.getStatsForFlashcard('fc-1', mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(dataOf(response)).toEqual(stats);
    });

    it('returns error when service returns failure', async () => {
      mockService.getStatsForFlashcard.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.getStatsForFlashcard('fc-1', mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(failureOf(response)?.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('getStatsAll', () => {
    it('returns aggregate stats', async () => {
      const stats = {
        totalPracticed: 50,
        totalDue: 10,
        totalCardsReviewed: 20,
        averageEasinessFactor: 2.3,
      };
      mockService.getStatsAll.mockResolvedValueOnce(success(stats));

      const response = await controller.getStatsAll(mockCtx);

      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(dataOf(response)).toEqual(stats);
    });

    it('returns error when service returns failure', async () => {
      mockService.getStatsAll.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.getStatsAll(mockCtx);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(500);
      expect(failureOf(response)?.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('prepare (#1865)', () => {
    const cursor = '550e8400-e29b-41d4-a716-446655440000';

    it('validates and forwards cursor, limit and filters to the paged service', async () => {
      const page = { items: [], nextCursor: null, hasMore: false };
      mockService.getCardsForPractice.mockResolvedValueOnce(success(page));

      const response = await controller.prepare(mockCtx, {
        deckIds: ['550e8400-e29b-41d4-a716-446655440001'],
        topicIds: ['550e8400-e29b-41d4-a716-446655440002'],
        cursor,
        limit: 50,
      });

      expect(response.success).toBe(true);
      expect(dataOf(response)).toEqual(page);
      expect(mockService.getCardsForPractice).toHaveBeenCalledWith(
        mockCtx,
        {
          deckIds: ['550e8400-e29b-41d4-a716-446655440001'],
          topicIds: ['550e8400-e29b-41d4-a716-446655440002'],
        },
        { cursor, limit: 50 },
      );
    });

    it('returns 422 for a limit over 200 or a non-uuid cursor and calls no service', async () => {
      const tooBig = await controller.prepare(mockCtx, { limit: 201 });
      const badCursor = await controller.prepare(mockCtx, { cursor: 'not-a-uuid' });

      expect(tooBig.success).toBe(false);
      expect(tooBig.success ? undefined : tooBig.statusCode).toBe(422);
      expect(badCursor.success).toBe(false);
      expect(badCursor.success ? undefined : badCursor.statusCode).toBe(422);
      expect(mockService.getCardsForPractice).not.toHaveBeenCalled();
    });
  });
});
