import { topicController } from '@studiq/server/controllers/topic.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { topicSummary } from '../read/shared';
import { toolError } from '../shared';
import { runWrite, TOPIC_NAME_MAX_LENGTH, topicNameSchema } from './shared';

export const createTopicTool = tool({
  description:
    "Create a new personal topic for the current user. Call list_topics first and reuse an existing topic when it fits. name is 1-64 characters after trimming. The topic is always personal (no group sharing). This call asks the user for approval before it runs, then applies the caller's own permissions and organisation.",
  inputSchema: z.object({
    name: topicNameSchema.describe('The topic name, 1-64 characters after trimming'),
  }),
  needsApproval: true,
  execute: ({ name }) => {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (trimmed.length < 1 || trimmed.length > TOPIC_NAME_MAX_LENGTH) {
      return toolError('UNPROCESSABLE_ENTITY');
    }
    return runWrite({
      toolName: 'create_topic',
      callData: { hasName: true },
      load: (ctx) => topicController.create({ name: trimmed, visibility: 'personal' }, ctx),
      map: (data) => {
        const topic = topicSummary(data);
        return topic === null
          ? null
          : { type: 'topic_created' as const, topic: { id: topic.id, name: topic.name } };
      },
      traceResult: (output) => ({ topicId: output.topic.id }),
    });
  },
});
