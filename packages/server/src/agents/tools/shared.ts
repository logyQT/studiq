import type { RequestContext } from '@studiq/authz';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { type AppErrorCode, isAppError } from '@studiq/server/lib/errors';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';

/** The stated failure shape of every agent tool. */
export interface ToolError {
  type: 'error';
  error: AppErrorCode;
}

export function toolError(error: AppErrorCode): ToolError {
  return { type: 'error', error };
}

export function currentRequestContext(): RequestContext | null {
  const store = conversationStorage.getStore();
  if (!store) return null;
  return store.requestContext;
}

export function thrownToolError(error: unknown): ToolError {
  return toolError(isAppError(error) ? error.code : 'INTERNAL_SERVER');
}

export function traceTool(
  toolName: string,
  event: 'tool_call' | 'tool_result',
  data: Record<string, unknown>,
): void {
  enqueueTrace({
    conversationId: conversationStorage.getStore()?.conversationId,
    agentName: 'general',
    eventType: event,
    label: `${toolName} ${event === 'tool_call' ? 'start' : 'end'}`,
    data,
  });
}
