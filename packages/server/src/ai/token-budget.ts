import type { ModelMessage, UIMessage } from 'ai';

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
 * The most characters one tool result may add to the next prompt. A 512 KB page
 * read by `webfetch` is about 131 000 tokens, far above a request's whole hold.
 */
export const TOOL_OUTPUT_MAX_CHARS = 16_384;

/** The tokens a capped tool result can add: 4 096 at four characters per token. */
export const TOOL_OUTPUT_TOKEN_RESERVE = Math.ceil(TOOL_OUTPUT_MAX_CHARS / 4);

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

interface CharCount {
  ascii: number;
  nonAscii: number;
}

/** The one character rule every estimate shares. */
function countText(text: string, count: CharCount): void {
  for (const character of text) {
    if (character.codePointAt(0)! < 0x80) count.ascii += 1;
    else count.nonAscii += 1;
  }
}

function countTokens(count: CharCount): number {
  return Math.ceil(count.ascii / ASCII_CHARS_PER_TOKEN) + count.nonAscii;
}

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
  const count: CharCount = { ascii: 0, nonAscii: 0 };
  let envelopeTokens = 0;
  for (const message of messages) {
    for (const part of message.parts) {
      const content = part.type === 'text' ? part.text : JSON.stringify(part);
      if (part.type !== 'text') envelopeTokens += NON_TEXT_PART_ENVELOPE_TOKENS;
      countText(content, count);
    }
  }
  return PROMPT_TOKEN_RESERVE + countTokens(count) + envelopeTokens;
}

/**
 * The same ASCII/non-ASCII rule over the next step's model messages. The route
 * re-estimates before every step because a tool result produced during the
 * stream becomes the next prompt (#1712 R6-B2).
 */
export function estimateModelPromptTokens(messages: readonly ModelMessage[]): number {
  const count: CharCount = { ascii: 0, nonAscii: 0 };
  for (const message of messages) {
    const content =
      typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
    countText(content, count);
  }
  return PROMPT_TOKEN_RESERVE + countTokens(count);
}

/**
 * A part whose content the estimate cannot bound: a file the provider fetches
 * from a URL, or a provider-side file the estimate never sees. The route refuses
 * it before the estimate (#1712 R6-B1).
 */
export function hasUnboundedFilePart(messages: readonly UIMessage[]): boolean {
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== 'file' && part.type !== 'reasoning-file') continue;
      if (part.type === 'file' && part.providerReference !== undefined) return true;
      if (!part.url.toLowerCase().startsWith('data:')) return true;
    }
  }
  return false;
}

function truncationMarker(omitted: number): string {
  return `\n\n[truncated: ${omitted} characters omitted]`;
}

/**
 * Truncate a tool result to the cap and say how much was dropped. The marker
 * counts inside the cap, so the returned string never exceeds
 * `TOOL_OUTPUT_MAX_CHARS`. The marker length depends on the omitted count, so
 * the kept length is solved to a fixed point first.
 */
export function capToolOutput(text: string): { text: string; truncated: boolean } {
  if (text.length <= TOOL_OUTPUT_MAX_CHARS) return { text, truncated: false };
  let kept = TOOL_OUTPUT_MAX_CHARS;
  for (;;) {
    const next = TOOL_OUTPUT_MAX_CHARS - truncationMarker(text.length - kept).length;
    if (next === kept) break;
    kept = next;
  }
  const omitted = text.length - kept;
  return { text: text.slice(0, kept) + truncationMarker(omitted), truncated: true };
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

/** What this step may output: the hold minus what is spent and re-sent. */
export function stepOutputAllowance(reserved: number, spent: number, nextPrompt: number): number {
  return Math.max(
    OUTPUT_TOKEN_FLOOR,
    Math.min(OUTPUT_TOKEN_CEILING, reserved - spent - nextPrompt),
  );
}

/**
 * Whether a follow-up call still fits after this step at its full allowance,
 * including the largest tool result the cap allows.
 */
export function shouldRunTools(
  reserved: number,
  spent: number,
  nextPrompt: number,
  allowance: number,
): boolean {
  return (
    spent + nextPrompt + allowance + TOOL_OUTPUT_TOKEN_RESERVE + OUTPUT_TOKEN_FLOOR <= reserved
  );
}

interface BudgetStep {
  usage: {
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
  };
  toolResults?: ReadonlyArray<unknown>;
}

function spentTokens(steps: ReadonlyArray<BudgetStep>): number {
  return steps.reduce(
    (total, step) => total + (step.usage.inputTokens ?? 0) + (step.usage.outputTokens ?? 0),
    0,
  );
}

function estimateToolResultTokens(toolResults: ReadonlyArray<unknown>): number {
  const count: CharCount = { ascii: 0, nonAscii: 0 };
  countText(JSON.stringify(toolResults), count);
  return countTokens(count);
}

/**
 * A `StopCondition` that ends a tool loop before a call the hold cannot pay
 * for. It projects the next call from the last step, because `steps` carries no
 * message list: the last prompt, the last output and the tool result are the
 * content the provider bills again (#1712 R6-B2).
 */
export function exceedsReservation(reserved: number) {
  return ({ steps }: { steps: ReadonlyArray<BudgetStep> }): boolean => {
    const spent = spentTokens(steps);
    const last = steps[steps.length - 1];
    const lastInput = last?.usage.inputTokens ?? 0;
    const lastOutput = last?.usage.outputTokens ?? 0;
    const growth = estimateToolResultTokens(last?.toolResults ?? []);
    return spent + lastInput + lastOutput + growth + OUTPUT_TOKEN_FLOOR > reserved;
  };
}
