import { questionController } from '@studiq/server/controllers/question.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

type Params = { id: string };

/**
 * The study sheet's reveal (R8): the explanation or model answer, and the correct option ids only
 * when the body asks for them. A sealed, deleted or unreadable item answers 404. The body is
 * optional, so an empty stream is the same request with nothing to ask.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<Params> }) {
  return withAuth(req, async (ctx) => {
    const { id } = await params;
    const body: unknown = await req.json().catch(() => null);
    return toNextResponse(await questionController.studyReveal(id, body, ctx));
  });
}
