import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { limitsResolver } from '@studiq/server/services/limits';

/** The token counts a nested `generateText` call reports; either may be missing. */
export interface NestedUsage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
}

/**
 * Records the tokens of a model call a tool made on its own (`fetch_material`, `evaluate_quality`)
 * against the caller's daily budget. Such a call never reaches the chat route's `onFinish`, whose
 * `totalUsage` only counts the outer turn, so without this it would be free of charge.
 *
 * Returns what was counted. A failed write is traced and swallowed: it must not turn the tool's
 * result into an error. Outside a conversation there is no caller to charge and nothing is written.
 */
export async function trackNestedUsage(
  usage: NestedUsage | undefined,
  label: string,
): Promise<{ input: number; output: number }> {
  const tokens = { input: usage?.inputTokens ?? 0, output: usage?.outputTokens ?? 0 };
  const store = conversationStorage.getStore();
  if (!store || (tokens.input === 0 && tokens.output === 0)) return tokens;

  try {
    await limitsResolver.trackTokenUsage(store.requestContext, tokens.input, tokens.output);
  } catch (error) {
    enqueueTrace({
      conversationId: store.conversationId,
      agentName: 'general',
      eventType: 'tool_call',
      label: `${label} metering failed`,
      data: { error: String(error) },
    });
  }
  return tokens;
}
