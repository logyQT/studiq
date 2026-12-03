import {
  estimatePromptTokens,
  OUTPUT_TOKEN_CEILING,
  OUTPUT_TOKEN_FLOOR,
  outputAllowance,
  PROMPT_TOKEN_RESERVE,
  promptFits,
  reachedTokenBudget,
  REQUEST_TOKEN_CAP,
} from '@studiq/server/ai/token-budget';
import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';

function message(parts: UIMessage['parts'], id = 'm1'): UIMessage {
  return { id, role: 'user', parts };
}

/** The shape the abuse test sent: a tool result the model receives as content. */
function toolPart(charCount: number): UIMessage['parts'][number] {
  return {
    type: 'tool-fetch_material',
    toolCallId: 'call-1',
    state: 'output-available',
    input: {},
    output: 'a'.repeat(charCount),
  };
}

describe('constants', () => {
  it('pins the request cap and the output floor the SQL refuses on', () => {
    expect(REQUEST_TOKEN_CAP).toBe(32_768);
    expect(OUTPUT_TOKEN_FLOOR).toBe(256);
  });
});

describe('estimatePromptTokens', () => {
  it('answers the fixed reserve for an empty transcript', () => {
    expect(estimatePromptTokens([])).toBe(PROMPT_TOKEN_RESERVE);
  });

  it('counts ASCII text at four characters per token', () => {
    expect(estimatePromptTokens([message([{ type: 'text', text: 'a'.repeat(100) }])])).toBe(
      PROMPT_TOKEN_RESERVE + 25,
    );
  });

  it('counts every non-ASCII character as one token', () => {
    // Nine Polish letters: no ASCII text to divide, one token each.
    expect(estimatePromptTokens([message([{ type: 'text', text: 'ąćęłńóśźż' }])])).toBe(
      PROMPT_TOKEN_RESERVE + 9,
    );
    // Mixed: four ASCII characters are one token and the letter is one more.
    expect(estimatePromptTokens([message([{ type: 'text', text: 'abcdą' }])])).toBe(
      PROMPT_TOKEN_RESERVE + 2,
    );
  });

  it('rounds the ASCII total up once, not per part', () => {
    const messages = [
      message([{ type: 'text', text: 'ab' }]),
      message([{ type: 'text', text: 'cd' }], 'm2'),
    ];

    // 4 ASCII characters are one token; per-part rounding would answer 2.
    expect(estimatePromptTokens(messages)).toBe(PROMPT_TOKEN_RESERVE + 1);
  });

  it('counts a tool part as its serialized content, not a flat fee', () => {
    // Twelve characters of output: a flat 1 000-token part would hide its size.
    expect(estimatePromptTokens([message([toolPart(12)])])).toBeLessThan(
      PROMPT_TOKEN_RESERVE + 100,
    );
  });

  it('keeps a small file part inside the cap', () => {
    const messages = [
      message([
        { type: 'text', text: 'abc' },
        { type: 'file', mediaType: 'text/plain', url: 'https://example.test/a.txt' },
      ]),
    ];

    expect(promptFits(REQUEST_TOKEN_CAP, estimatePromptTokens(messages))).toBe(true);
  });

  it('estimates a 400 000-character tool part above the request cap', () => {
    const promptTokens = estimatePromptTokens([message([toolPart(400_000)])]);

    expect(promptTokens).toBeGreaterThan(REQUEST_TOKEN_CAP);
    expect(promptFits(REQUEST_TOKEN_CAP, promptTokens)).toBe(false);
  });

  it('estimates a 200 000-character tool part above the request cap', () => {
    const promptTokens = estimatePromptTokens([message([toolPart(200_000)])]);

    expect(promptTokens).toBeGreaterThan(REQUEST_TOKEN_CAP);
    expect(promptFits(REQUEST_TOKEN_CAP, promptTokens)).toBe(false);
  });

  it('estimates the 300 051-character prompt above the request cap', () => {
    const promptTokens = estimatePromptTokens([
      message([{ type: 'text', text: 'a'.repeat(300_051) }]),
    ]);

    expect(promptTokens).toBe(83_205);
    expect(promptFits(REQUEST_TOKEN_CAP, promptTokens)).toBe(false);
  });
});

describe('promptFits', () => {
  it('accepts a prompt that leaves room for the output floor', () => {
    expect(promptFits(REQUEST_TOKEN_CAP, REQUEST_TOKEN_CAP - OUTPUT_TOKEN_FLOOR)).toBe(true);
  });

  it('refuses a prompt one token past the floor boundary', () => {
    expect(promptFits(REQUEST_TOKEN_CAP, REQUEST_TOKEN_CAP - OUTPUT_TOKEN_FLOOR + 1)).toBe(false);
  });
});

describe('outputAllowance', () => {
  it('stops at the ceiling when the hold leaves room for more', () => {
    expect(outputAllowance(REQUEST_TOKEN_CAP, PROMPT_TOKEN_RESERVE)).toBe(OUTPUT_TOKEN_CEILING);
  });

  it('shrinks with the reservation', () => {
    // 10 000 − 8 192 = 1 808.
    expect(outputAllowance(10_000, 8_192)).toBe(1_808);
  });

  it('answers the floor when the hold pays only for the prompt and the floor', () => {
    expect(outputAllowance(PROMPT_TOKEN_RESERVE + OUTPUT_TOKEN_FLOOR, PROMPT_TOKEN_RESERVE)).toBe(
      OUTPUT_TOKEN_FLOOR,
    );
  });

  it('never answers below the floor', () => {
    expect(outputAllowance(1_000, 40_000)).toBe(OUTPUT_TOKEN_FLOOR);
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
