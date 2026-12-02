/** The `AiChatPage` keys that name a running generation phase. */
export type AiGenerationStatus =
  'status_thinking' | 'status_generating' | 'status_organizing' | 'status_almost_done';

/**
 * The fields of a mapped chat message the phase reads. A transcript message of
 * any other shape adds no phase, so the helper takes the loose shape instead of
 * the full `ChatMessage`.
 */
export interface GenerationStatusMessage {
  role: string;
  toolName?: string;
  status: string;
}

/**
 * The phase line a running turn shows, or `null` when no turn runs. The phase
 * comes from the tool calls the turn has already made: a call the model has not
 * made yet cannot select a phase.
 */
export function aiGenerationStatus(
  messages: readonly GenerationStatusMessage[],
  isStreaming: boolean,
): AiGenerationStatus | null {
  if (!isStreaming) return null;

  // The turn is what follows the last user message; the calls of an earlier
  // turn already ended and must not select the phase of this one.
  const turnStart = messages.findLastIndex((message) => message.role === 'user') + 1;
  const calls = messages
    .slice(turnStart)
    .filter((message) => message.role === 'tool_call' && message.toolName !== undefined);
  const callTo = (toolName: string) => calls.filter((call) => call.toolName === toolName);

  const finish = callTo('finish');
  // A completed `finish` means the turn has ended, even while trailing text still streams.
  if (finish.some((call) => call.status === 'complete')) return null;
  if (finish.some((call) => call.status === 'running')) return 'status_almost_done';

  const writing = callTo('generate_flashcards');
  if (writing.some((call) => call.status === 'running')) return 'status_generating';
  if (writing.some((call) => call.status === 'complete')) return 'status_organizing';

  return 'status_thinking';
}
