import { safeFetchText } from '@studiq/server/agents/tools/generic/safe-fetch';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';

export const webfetchTool = tool({
  description: 'Fetch content from a URL the user provides.',
  inputSchema: z.object({
    url: z.string().url().describe('The URL to fetch content from'),
  }),
  execute: async ({ url }) => {
    const cid = conversationStorage.getStore()?.conversationId;
    enqueueTrace({
      conversationId: cid,
      agentName: 'general',
      eventType: 'tool_call',
      label: 'webfetch',
      data: { url },
    });
    try {
      const res = await safeFetchText(url);
      if (!res.ok) {
        return {
          content: '',
          error: `HTTP ${res.status}: ${res.statusText}`,
          url,
          length: 0,
        };
      }
      return { content: res.content, url, length: res.content.length, truncated: res.truncated };
    } catch (error) {
      return {
        content: '',
        error: `Fetch failed: ${error instanceof Error ? error.message : String(error)}`,
        url,
        length: 0,
      };
    }
  },
});
