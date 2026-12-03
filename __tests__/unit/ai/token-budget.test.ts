import {
  conversationChars,
  OUTPUT_TOKEN_CEILING,
  OUTPUT_TOKEN_FLOOR,
  outputAllowance,
  PROMPT_TOKEN_RESERVE,
  reachedTokenBudget,
} from '@studiq/server/ai/token-budget';
import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';

function message(parts: UIMessage['parts'], id = 'm1'): UIMessage {
  return { id, role: 'user', parts };
}

describe('conversationChars', () => {
  it('counts the text of every text part', () => {
    const messages = [
      message([{ type: 'text', text: 'abcd' }]),
      message([{ type: 'text', text: 'efghij' }], 'm2'),
    ];

    expect(conversationChars(messages)).toBe(10);
  });

  it('charges a fixed cost for a non-text part', () => {
    const messages = [
      message([
        { type: 'text', text: 'abc' },
        { type: 'file', mediaType: 'text/plain', url: 'https://example.test/a.txt' },
      ]),
    ];

    expect(conversationChars(messages)).toBe(1_003);
  });

  it('answers zero for an empty transcript', () => {
    expect(conversationChars([])).toBe(0);
  });
});

describe('outputAllowance', () => {
  it('stops at the ceiling when the hold leaves room for more', () => {
    expect(outputAllowance(32_768, 4_000)).toBe(OUTPUT_TOKEN_CEILING);
  });

  it('shrinks with the reservation', () => {
    // 8192 + ceil(4000 / 4) = 9192 prompt tokens; 10 000 − 9192 = 808.
    expect(outputAllowance(10_000, 4_000)).toBe(808);
  });

  it('stops at the floor when the prompt estimate leaves nothing', () => {
    expect(outputAllowance(1_000, 40_000)).toBe(OUTPUT_TOKEN_FLOOR);
  });

  it('keeps the prompt reserve out of the answer', () => {
    expect(outputAllowance(PROMPT_TOKEN_RESERVE + OUTPUT_TOKEN_FLOOR, 0)).toBe(OUTPUT_TOKEN_FLOOR);
  });
});

function budgetStep(inputTokens: number | undefined, outputTokens: number | undefined) {
  return { usage: { inputTokens, outputTokens } };
}

describe('reachedTokenBudget', () => {
  it('is false below the reservation', () => {
    expect(reachedTokenBudget(100)({ steps: [budgetStep(40, 40)] })).toBe(false);
  });

  it('is true at the reservation exactly', () => {
    expect(reachedTokenBudget(100)({ steps: [budgetStep(40, 40), budgetStep(10, 10)] })).toBe(true);
  });

  it('is true above the reservation', () => {
    expect(reachedTokenBudget(100)({ steps: [budgetStep(90, 90)] })).toBe(true);
  });

  it('reads an undefined count as zero', () => {
    expect(reachedTokenBudget(100)({ steps: [budgetStep(undefined, 99)] })).toBe(false);
    expect(reachedTokenBudget(100)({ steps: [budgetStep(undefined, 100)] })).toBe(true);
  });

  it('is false with no completed step', () => {
    expect(reachedTokenBudget(100)({ steps: [] })).toBe(false);
  });
});
