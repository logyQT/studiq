import { flashcardPracticeController } from '@studiq/server/controllers/flashcard-practice.controller';
import { authedRoute } from '@studiq/server/lib/route-handler';

/** Makes the caller's own cards of a deck new again (#1345). */
export const POST = authedRoute(
  ({ json }) => [json],
  (ctx, body) => flashcardPracticeController.resetProgress(body, ctx),
  { readsBody: true },
);
