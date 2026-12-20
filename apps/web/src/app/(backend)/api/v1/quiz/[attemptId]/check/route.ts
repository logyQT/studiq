import { quizAttemptController } from '@studiq/server/controllers/quiz-attempt.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

export async function POST(req: NextRequest, context: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await context.params;
  return withAuth(req, async (ctx) => {
    const body: unknown = await req.json();
    return toNextResponse(await quizAttemptController.checkAnswer(body, attemptId, ctx));
  });
}
