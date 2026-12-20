import type { RequestContext } from '@studiq/authz';
import { QuizAttemptController } from '@studiq/server/controllers/quiz-attempt.controller';
import { failure, success } from '@studiq/server/lib/service-result';
import type { QuizAttemptService } from '@studiq/server/services/quiz-attempt.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asService } from '#test/helpers/service-double';

function createMockQuizAttemptService() {
  return {
    list: vi.fn(),
    getById: vi.fn(),
    submit: vi.fn(),
    saveDraft: vi.fn(),
    checkAnswer: vi.fn(),
  };
}

const mockCtx: RequestContext = {
  traceId: 'test-trace',
  userId: 'test-user-id',
  accountType: 'student',
  orgRoleId: null,
  activeOrgId: null,
  url: '/test',
  method: 'GET',
  groupIds: [],
  permissionScopes: {},
};

describe('QuizAttemptController', () => {
  let mockService: ReturnType<typeof createMockQuizAttemptService>;
  let controller: QuizAttemptController;

  beforeEach(() => {
    vi.clearAllMocks();
    mockService = createMockQuizAttemptService();
    // Only the four handlers under test are exercised; the rest is unreached.
    controller = new QuizAttemptController(asService<QuizAttemptService>(mockService));
  });

  describe('list', () => {
    it('returns attempts when service succeeds', async () => {
      const attempts = [{ id: 'a-1', score: 5 }];
      mockService.list.mockResolvedValueOnce(success(attempts));

      const response = await controller.list(mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: attempts });
    });

    it('returns error when service returns failure', async () => {
      mockService.list.mockResolvedValueOnce(failure('INTERNAL_SERVER'));

      const response = await controller.list(mockCtx);

      expect(response).toEqual({ success: false, statusCode: 500, error: 'INTERNAL_SERVER' });
    });
  });

  describe('getDetails', () => {
    it('returns attempt details when found', async () => {
      const attempt = { id: 'a-1', questions: [], answers: {} };
      mockService.getById.mockResolvedValueOnce(success(attempt));

      const response = await controller.getDetails('a-1', mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: attempt });
    });

    it('returns NOT_FOUND when service returns failure', async () => {
      mockService.getById.mockResolvedValueOnce(failure('NOT_FOUND'));

      const response = await controller.getDetails('nonexistent', mockCtx);

      expect(response).toEqual({ success: false, statusCode: 404, error: 'NOT_FOUND' });
    });
  });

  describe('submit', () => {
    it('returns success when service submits successfully', async () => {
      const body = {
        answers: [
          {
            questionId: '550e8400-e29b-41d4-a716-446655440001',
            selectedAnswerId: '550e8400-e29b-41d4-a716-446655440002',
          },
        ],
      };
      const result = { score: 1, totalQuestions: 1 };
      mockService.submit.mockResolvedValueOnce(success(result));

      const response = await controller.submit(
        body,
        '550e8400-e29b-41d4-a716-446655440000',
        mockCtx,
      );

      expect(response).toEqual({ success: true, statusCode: 200, data: result });
    });

    it('returns UNPROCESSABLE_ENTITY when body fails validation', async () => {
      const response = await controller.submit(
        { answers: [{ questionId: 'not-a-uuid' }] },
        '550e8400-e29b-41d4-a716-446655440000',
        mockCtx,
      );

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect('error' in response && response.error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns error when service returns failure', async () => {
      mockService.submit.mockResolvedValueOnce(failure('NOT_FOUND'));

      const response = await controller.submit(
        {
          answers: [{ questionId: '550e8400-e29b-41d4-a716-446655440001', skipped: true }],
        },
        '550e8400-e29b-41d4-a716-446655440000',
        mockCtx,
      );

      expect(response).toEqual({ success: false, statusCode: 404, error: 'NOT_FOUND' });
    });
  });

  describe('checkAnswer', () => {
    const attemptId = '550e8400-e29b-41d4-a716-446655440000';
    const answer = {
      questionId: '550e8400-e29b-41d4-a716-446655440001',
      textAnswer: 'house',
    };

    it('returns the answer feedback when the check succeeds', async () => {
      const result = {
        questionId: answer.questionId,
        correct: true,
        correctOptionIds: [],
        acceptedAnswers: ['house'],
        explanation: null,
        modelAnswer: null,
      };
      mockService.checkAnswer.mockResolvedValueOnce(success(result));

      const response = await controller.checkAnswer({ answer }, attemptId, mockCtx);

      expect(response).toEqual({ success: true, statusCode: 200, data: result });
      expect(mockService.checkAnswer).toHaveBeenCalledWith({ attemptId, answer }, mockCtx);
    });

    it('returns UNPROCESSABLE_ENTITY when the answer fails validation', async () => {
      const response = await controller.checkAnswer(
        { answer: { questionId: 'not-a-uuid', textAnswer: 'house' } },
        attemptId,
        mockCtx,
      );

      expect(response).toEqual(
        expect.objectContaining({
          success: false,
          statusCode: 422,
          error: 'UNPROCESSABLE_ENTITY',
        }),
      );
      expect(mockService.checkAnswer).not.toHaveBeenCalled();
    });

    it('maps a service failure to its status code', async () => {
      mockService.checkAnswer.mockResolvedValueOnce(failure('BAD_REQUEST'));

      const response = await controller.checkAnswer({ answer }, attemptId, mockCtx);

      expect(response).toEqual({ success: false, statusCode: 400, error: 'BAD_REQUEST' });
    });
  });

  describe('saveAnswers (#349)', () => {
    const attemptId = '550e8400-e29b-41d4-a716-446655440000';

    it('returns the saved count when the draft is stored', async () => {
      mockService.saveDraft.mockResolvedValueOnce(success({ saved: 1 }));

      const response = await controller.saveAnswers(
        {
          answers: [
            {
              questionId: '550e8400-e29b-41d4-a716-446655440001',
              selectedAnswerId: '550e8400-e29b-41d4-a716-446655440002',
            },
          ],
        },
        attemptId,
        mockCtx,
      );

      expect(response).toEqual({ success: true, statusCode: 200, data: { saved: 1 } });
      expect(mockService.saveDraft).toHaveBeenCalledWith(
        {
          attemptId,
          answers: [
            {
              questionId: '550e8400-e29b-41d4-a716-446655440001',
              selectedAnswerId: '550e8400-e29b-41d4-a716-446655440002',
            },
          ],
        },
        mockCtx,
      );
    });

    it('returns UNPROCESSABLE_ENTITY when the body fails validation', async () => {
      const response = await controller.saveAnswers(
        { answers: [{ questionId: 'not-a-uuid' }] },
        attemptId,
        mockCtx,
      );

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect('error' in response && response.error).toBe('UNPROCESSABLE_ENTITY');
      expect(mockService.saveDraft).not.toHaveBeenCalled();
    });

    it('maps a service failure to its status code', async () => {
      mockService.saveDraft.mockResolvedValueOnce(failure('BAD_REQUEST'));

      const response = await controller.saveAnswers({ answers: [] }, attemptId, mockCtx);

      expect(response).toEqual({ success: false, statusCode: 400, error: 'BAD_REQUEST' });
    });
  });
});
