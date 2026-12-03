import type { UIMessage } from 'ai';

/**
 * The most output tokens one stream may produce, whatever its reservation. It
 * matches the provider-safe ceiling; a model with a lower maximum must lower
 * this constant.
 */
export const OUTPUT_TOKEN_CEILING = 16_000;

/** A stream with a small remaining budget gets a short answer, not a refusal. */
export const OUTPUT_TOKEN_FLOOR = 256;

/**
 * Tokens kept for the system prompt, the tool schemas and the message
 * envelope, before the conversation itself is counted.
 */
export const PROMPT_TOKEN_RESERVE = 8_192;

/** A rough English/code ratio. It bounds the clamp, not the provider's count. */
const CHARS_PER_TOKEN = 4;

/** A non-text part (a file, a tool result) carries no countable text. */
const NON_TEXT_PART_CHARS = 1_000;

/** The text length of the transcript, for the prompt estimate. */
export function conversationChars(messages: readonly UIMessage[]): number {
  let total = 0;
  for (const message of messages) {
    for (const part of message.parts) {
      total += part.type === 'text' ? part.text.length : NON_TEXT_PART_CHARS;
    }
  }
  return total;
}

/**
 * The output allowance for one step: the reservation minus the prompt estimate
 * and the fixed reserve, never below the floor and never above the ceiling.
 * `maxOutputTokens` applies per step, so the stop condition below is the second
 * guard a tool loop needs.
 */
export function outputAllowance(reserved: number, chars: number): number {
  const promptTokens = PROMPT_TOKEN_RESERVE + Math.ceil(chars / CHARS_PER_TOKEN);
  return Math.max(OUTPUT_TOKEN_FLOOR, Math.min(OUTPUT_TOKEN_CEILING, reserved - promptTokens));
}

interface BudgetStep {
  usage: {
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
  };
}

/**
 * A `StopCondition` that ends a tool loop once the completed steps have spent
 * the reservation. A missing count reads as 0, the same rule as the route's
 * token trace.
 */
export function reachedTokenBudget(reserved: number) {
  return ({ steps }: { steps: ReadonlyArray<BudgetStep> }): boolean => {
    const spent = steps.reduce(
      (total, step) => total + (step.usage.inputTokens ?? 0) + (step.usage.outputTokens ?? 0),
      0,
    );
    return spent >= reserved;
  };
}
