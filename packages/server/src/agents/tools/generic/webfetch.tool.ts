import { safeFetchText } from '@studiq/server/agents/tools/generic/safe-fetch';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';

/** Removes `user:pass@` from any URL in the text, so it cannot reach the trace or the model. */
function stripUserInfo(text: string): string {
  return text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1');
}

export const webfetchTool = tool({
  description: 'Fetch content from a URL the user provides.',
  inputSchema: z.object({
    url: z.string().url().describe('The URL to fetch content from'),
  }),
  execute: async ({ url }) => {
    const cid = conversationStorage.getStore()?.conversationId;
    // A pasted `http://user:pass@host` must not put that password in the trace
    // row, the tool result or an error message (undici quotes the full URL).
    const shownUrl = stripUserInfo(url);
    enqueueTrace({
      conversationId: cid,
      agentName: 'general',
      eventType: 'tool_call',
      label: 'webfetch',
      data: { url: shownUrl },
    });
    try {
      const res = await safeFetchText(url);
      if (!res.ok) {
        return {
          content: '',
          error: `HTTP ${res.status}: ${res.statusText}`,
          url: shownUrl,
          length: 0,
        };
      }
      return {
        content: res.content,
        url: shownUrl,
        length: res.content.length,
        truncated: res.truncated,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: '',
        error: `Fetch failed: ${stripUserInfo(message)}`,
        url: shownUrl,
        length: 0,
      };
    }
  },
});
