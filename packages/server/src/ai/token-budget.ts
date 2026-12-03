import type { UIMessage } from 'ai';

/**
 * The most tokens one request may hold, prompt and answer together. Without it
 * one stream could hold the whole pool day and starve the other seats.
 */
export const REQUEST_TOKEN_CAP = 32_768;

/**
 * The most output tokens one stream may produce, whatever its reservation. It
 * matches the provider-safe ceiling; a model with a lower maximum must lower
 * this constant.
 */
export const OUTPUT_TOKEN_CEILING = 16_000;

/**
 * The smallest answer the clamp can produce. A hold must pay for the prompt
 * plus this floor; one that cannot is refused, never shrunk to a 256-token
 * answer.
 */
export const OUTPUT_TOKEN_FLOOR = 256;

/**
 * Tokens kept for the system prompt, the tool schemas and the message
 * envelope, before the conversation itself is counted.
 */
export const PROMPT_TOKEN_RESERVE = 8_192;

/**
 * A conservative per-script ratio for ASCII text. Latin text costs about four
 * characters per token; non-Latin text (Polish diacritics, CJK, emoji) costs
 * about one token per character, so the estimate never assumes the cheap ratio
 * outside ASCII.
 */
const ASCII_CHARS_PER_TOKEN = 4;

/**
 * The structure of a non-text part: its type, ids, tool name and JSON keys. The
 * content itself is serialized and counted with the text rule, so a large tool
 * result costs what it contains, not a flat fee (R2-F1).
 */
const NON_TEXT_PART_ENVELOPE_TOKENS = 32;

/**
 * The request's prompt estimate: the fixed reserve plus four ASCII characters
 * per token and one token for every non-ASCII character. A text part is counted
 * as its text; any other part is counted as its serialized JSON, so a tool
 * input or output and a file part reach the model inside the bound. It is
 * deliberately an upper bound, not the provider's count: the reservation buys
 * provider output, so an under-estimate here is spend the ledger never sees
 * (#1712 F3, R2-F1).
 */
export function estimatePromptTokens(messages: readonly UIMessage[]): number {
  let asciiChars = 0;
  let nonAsciiChars = 0;
  let envelopeTokens = 0;
  for (const message of messages) {
    for (const part of message.parts) {
      const content = part.type === 'text' ? part.text : JSON.stringify(part);
      if (part.type !== 'text') envelopeTokens += NON_TEXT_PART_ENVELOPE_TOKENS;
      for (const character of content) {
        if (character.codePointAt(0)! < 0x80) asciiChars += 1;
        else nonAsciiChars += 1;
      }
    }
  }
  return (
    PROMPT_TOKEN_RESERVE +
    Math.ceil(asciiChars / ASCII_CHARS_PER_TOKEN) +
    nonAsciiChars +
    envelopeTokens
  );
}

/**
 * Whether a hold can cover the prompt and the smallest useful answer. The
 * reserve refuses a hold below this, so `outputAllowance` never derives an
 * allowance from a hold that does not pay for the prompt.
 */
export function promptFits(reserved: number, promptTokens: number): boolean {
  return promptTokens + OUTPUT_TOKEN_FLOOR <= reserved;
}

/**
 * The output allowance for one step: the reservation minus the prompt estimate,
 * never below the floor and never above the ceiling. `maxOutputTokens` applies
 * per step, so the stop condition below is the second guard a tool loop needs.
 */
export function outputAllowance(reserved: number, promptTokens: number): number {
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
