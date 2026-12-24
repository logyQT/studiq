import type { RequestContext } from '@studiq/authz';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readAppCaller: vi.fn(),
  getDetails: vi.fn(),
}));

vi.mock('@/lib/app-caller', () => ({ readAppCaller: mocks.readAppCaller }));
vi.mock('@studiq/server/controllers/quiz-attempt.controller', () => ({
  quizAttemptController: { getDetails: mocks.getDetails },
}));

import { loadQuizTakingAttempt } from '@/lib/quiz-taking';

const CTX: RequestContext = {
  traceId: '',
  userId: 'user-1',
  accountType: 'student',
  orgRoleId: null,
  activeOrgId: '00000000-0000-4000-8000-000000000001',
  url: '',
  method: 'GET',
  groupIds: [],
  groupRoles: {},
  permissionScopes: {},
};

function caller(ctx: RequestContext | null = CTX) {
  return {
    user: { id: 'user-1' },
    session: { access_token: 'token' },
    claims: { sub: 'user-1', app_metadata: { account_type: 'student' } },
    claimedAccountType: ctx ? 'student' : null,
    fullName: null,
    userId: 'user-1',
    ctx,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readAppCaller.mockResolvedValue(caller());
});

describe('loadQuizTakingAttempt', () => {
  it('loads the attempt through the verified caller context and controller', async () => {
    const attempt = {
      id: 'a-1',
      score: 0,
      total_questions: 1,
      completed_at: null,
      config: null,
      questions: [],
      answers: {},
    };
    mocks.getDetails.mockResolvedValue({
      success: true,
      statusCode: 200,
      data: attempt,
    });

    const result = await loadQuizTakingAttempt('a-1');

    expect(mocks.getDetails).toHaveBeenCalledWith('a-1', CTX);
    expect(result).toEqual({ kind: 'attempt', attempt });
  });

  it('reports a completed attempt without returning its answer payload', async () => {
    mocks.getDetails.mockResolvedValue({
      success: true,
      statusCode: 200,
      data: {
        id: 'a-1',
        completed_at: '2026-12-22T10:00:00.000Z',
        questions: [{ id: 'q-1', question_answers: [{ id: 'o-1', is_correct: true }] }],
      },
    });

    const result = await loadQuizTakingAttempt('a-1');

    expect(result).toEqual({ kind: 'completed' });
    expect(result).not.toHaveProperty('attempt');
  });

  it('maps a controller failure to not-found', async () => {
    mocks.getDetails.mockResolvedValue({
      success: false,
      statusCode: 404,
      error: 'NOT_FOUND',
      data: { completed_at: null },
    });

    await expect(loadQuizTakingAttempt('missing')).resolves.toEqual({ kind: 'not_found' });
  });

  it('does not call the controller without a verified typed caller', async () => {
    mocks.readAppCaller.mockResolvedValue(caller(null));

    await expect(loadQuizTakingAttempt('a-1')).resolves.toEqual({ kind: 'not_found' });
    expect(mocks.getDetails).not.toHaveBeenCalled();

    mocks.readAppCaller.mockResolvedValue(null);

    await expect(loadQuizTakingAttempt('a-1')).resolves.toEqual({ kind: 'not_found' });
    expect(mocks.getDetails).not.toHaveBeenCalled();
  });

  it('maps an unreadable or throwing read to not-found', async () => {
    mocks.getDetails.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(loadQuizTakingAttempt('a-1')).resolves.toEqual({ kind: 'not_found' });

    mocks.getDetails.mockResolvedValueOnce({ success: true, statusCode: 200, data: null });
    await expect(loadQuizTakingAttempt('a-1')).resolves.toEqual({ kind: 'not_found' });
  });
});
