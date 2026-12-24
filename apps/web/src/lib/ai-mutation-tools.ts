import type { QueryClient } from '@tanstack/react-query';
import { isWriteToolName } from '@studiq/server/agents/tools/write/names';
import { flashcardKeys, questionKeys, topicKeys, usageKeys } from '@/lib/query-keys';
import { isRecord } from '@/lib/unknown-value';

export interface MutationPart {
  type: string;
  toolCallId?: string;
  state?: string;
  output?: unknown;
}

export interface MutationMessage {
  parts?: MutationPart[];
}

/**
 * The tool call IDs of write tools that finished with a non-error output. A
 * pending, rejected, failed or error-coded call is never a success.
 */
export function successfulWriteCallIds(messages: readonly MutationMessage[]): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      if (!part.type.startsWith('tool-')) continue;
      const toolName = part.type.slice(5);
      if (!isWriteToolName(toolName)) continue;
      if (part.state !== 'output-available') continue;
      if (typeof part.toolCallId !== 'string' || part.toolCallId.length === 0) continue;
      if (isRecord(part.output) && part.output.type === 'error') continue;
      ids.push(part.toolCallId);
    }
  }
  return ids;
}

/** Refreshes every affected list and plan counter after a successful write. */
export function invalidateAiMutationQueries(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: flashcardKeys.all });
  void queryClient.invalidateQueries({ queryKey: topicKeys.all });
  void queryClient.invalidateQueries({ queryKey: questionKeys.all });
  void queryClient.invalidateQueries({ queryKey: usageKeys.all });
}
