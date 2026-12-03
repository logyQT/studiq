import { chatModel } from '@studiq/server/ai/model';
import { capToolOutput } from '@studiq/server/ai/token-budget';
import { trackNestedUsage } from '@studiq/server/lib/ai/nested-usage';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { z } from '@studiq/server/lib/zod';
import { GENERATE_MATERIAL_PROMPT } from '@studiq/server/services/ai-prompts';
import { generateText, tool } from 'ai';

export const fetchMaterialTool = tool({
  description:
    'Generate educational content on a topic when the user did not provide material. Call this FIRST if you need content to work from.',
  inputSchema: z.object({
    topic: z.string().describe('The topic to generate content about'),
    depth: z
      .enum(['basic', 'moderate', 'advanced'])
      .optional()
      .describe('How detailed the content should be'),
    focusAreas: z.array(z.string()).optional().describe('Specific subtopics to focus on'),
  }),
  execute: async ({ topic, depth, focusAreas }) => {
    const cid = conversationStorage.getStore()?.conversationId;
    enqueueTrace({
      conversationId: cid,
      agentName: 'general',
      eventType: 'tool_call',
      label: 'fetch_material',
      data: { topic, depth, focusAreas },
    });

    const focusNote = focusAreas?.length ? `\nFocus on: ${focusAreas.join(', ')}` : '';
    const depthNote = depth ? `\nDepth level: ${depth}` : '';
    const prompt = `Topic: ${topic}${depthNote}${focusNote}`;

    const { text, usage } = await generateText({
      model: chatModel,
      system: GENERATE_MATERIAL_PROMPT,
      prompt,
      maxRetries: 3,
    });
    // The nested call is not part of the route's `onFinish` total, so it is recorded here.
    await trackNestedUsage(usage, 'fetch_material');

    const capped = capToolOutput(text);
    return { content: capped.text, length: capped.text.length, truncated: capped.truncated };
  },
});
