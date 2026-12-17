import { resolveChatModel } from '@studiq/server/ai/model';
import { capToolOutput, estimatePlainTextTokens } from '@studiq/server/ai/token-budget';
import {
  admitNestedCall,
  settleNestedCall,
  type NestedUsage,
} from '@studiq/server/lib/ai/nested-usage';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { z } from '@studiq/server/lib/zod';
import { GENERATE_MATERIAL_PROMPT } from '@studiq/server/services/ai-prompts';
import { generateText, tool } from 'ai';

/**
 * The model-facing note when the request's hold cannot pay for a nested call.
 * Prompt content, not UI copy: the model writes the user-facing sentence.
 */
export const NESTED_SKIPPED_NOTE =
  'Not generated: this request has no token budget left for another content generation. ' +
  'Answer with the material you already have, and say that the content could not be generated.';

/** The suffix a nested call cut by its output cap ends with. */
export const BUDGET_CUT_SUFFIX = '\n\n[truncated: the request token budget ended this text early]';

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

    const promptTokens = estimatePlainTextTokens(GENERATE_MATERIAL_PROMPT, prompt);
    const grant = admitNestedCall(promptTokens);
    if (!grant) {
      return { content: NESTED_SKIPPED_NOTE, length: NESTED_SKIPPED_NOTE.length, truncated: false };
    }

    let text: string;
    let finishReason: string | undefined;
    let usage: NestedUsage | undefined;
    try {
      const result = await generateText({
        model: resolveChatModel(),
        system: GENERATE_MATERIAL_PROMPT,
        prompt,
        maxOutputTokens: grant.maxOutputTokens,
        maxRetries: 3,
      });
      text = result.text;
      finishReason = result.finishReason;
      usage = result.usage;
    } finally {
      // A throw reports no usage and costs nothing; a success adds its real usage
      // to the request's one settle. The tool writes no ledger row.
      settleNestedCall(grant, usage);
    }

    const capped = capToolOutput(text, finishReason === 'length' ? BUDGET_CUT_SUFFIX : '');
    return { content: capped.text, length: capped.text.length, truncated: capped.truncated };
  },
});
