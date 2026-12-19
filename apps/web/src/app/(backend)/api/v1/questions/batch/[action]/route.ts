import { questionController } from '@studiq/server/controllers/question.controller';
import { batchActionRoute } from '@studiq/server/lib/batch-action-route';

export const POST = batchActionRoute({
  copy: (body, ctx) => questionController.batchCopy(body, ctx),
  delete: (body, ctx) => questionController.batchDelete(body, ctx),
  topics: (body, ctx) => questionController.batchTopics(body, ctx),
});
