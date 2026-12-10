import { statsController } from '@studiq/server/controllers/stats.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

export function GET(req: NextRequest) {
  // An absent `days` reaches the schema as an empty query, which has the default.
  const query = Object.fromEntries(req.nextUrl.searchParams);
  return withAuth(req, async (ctx) =>
    toNextResponse(await statsController.getReviewForecast(query, ctx)),
  );
}
