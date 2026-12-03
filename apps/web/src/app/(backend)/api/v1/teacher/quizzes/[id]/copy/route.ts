import { quizTeacherController } from '@studiq/server/controllers/quiz-teacher.controller';
import { authedRouteWithParams } from '@studiq/server/lib/route-handler';

/** A new draft quiz with the items of this one (#1321). The body can name the copy. */
export const POST = authedRouteWithParams<{ id: string }, [string, unknown]>(
  ({ params: { id }, json }) => [id, json],
  (ctx, id, body) => quizTeacherController.copy(id, body, ctx),
  { readsBody: 'optional' },
);
