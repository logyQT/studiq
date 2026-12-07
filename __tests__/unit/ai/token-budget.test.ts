import {
  capToolOutput,
  estimateModelPromptTokens,
  estimatePlainTextTokens,
  estimatePromptTokens,
  exceedsReservation,
  hasUnboundedFilePart,
  NESTED_OUTPUT_CEILING,
  nestedOutputCap,
  OUTPUT_TOKEN_CEILING,
  OUTPUT_TOKEN_FLOOR,
  outputAllowance,
  PROMPT_TOKEN_RESERVE,
  promptFits,
  remainingHold,
  REQUEST_TOKEN_CAP,
  shouldRunTools,
  stepOutputAllowance,
  TOOL_OUTPUT_MAX_CHARS,
} from '@studiq/server/ai/token-budget';
import type { ModelMessage, UIMessage } from 'ai';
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

  it('pins the tool output cap at one eighth of the request cap', () => {
    expect(TOOL_OUTPUT_MAX_CHARS).toBe(16_384);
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

describe('hasUnboundedFilePart', () => {
  it('is true for a file part the provider fetches from a remote URL', () => {
    const messages = [
      message([{ type: 'file', mediaType: 'image/png', url: 'https://evil.example.test/a.png' }]),
    ];

    expect(hasUnboundedFilePart(messages)).toBe(true);
  });

  it('is true for a remote reasoning-file part', () => {
    const messages = [
      message([{ type: 'reasoning-file', mediaType: 'image/png', url: 'http://10.0.0.1/a.png' }]),
    ];

    expect(hasUnboundedFilePart(messages)).toBe(true);
  });

  it('is true for a part the estimate never sees (providerReference)', () => {
    const messages = [
      message([
        {
          type: 'file',
          mediaType: 'application/pdf',
          url: 'data:application/pdf;base64,AAAA',
          providerReference: { openai: 'file-1' },
        },
      ]),
    ];

    expect(hasUnboundedFilePart(messages)).toBe(true);
  });

  it('is true for a reasoning-file part that carries a provider reference (R3-F1)', () => {
    // The validated message drops this field: the SDK types it on `file` only.
    // The raw request part keeps it, and that is what the rule reads.
    const raw = [
      {
        id: 'u',
        role: 'user',
        parts: [
          { type: 'text', text: 'Say OK.' },
          {
            type: 'reasoning-file',
            mediaType: 'text/plain',
            url: 'data:text/plain;base64,aGVsbG8=',
            providerReference: { 'opencode-go': 'file-1' },
          },
        ],
      },
    ];

    expect(hasUnboundedFilePart(raw)).toBe(true);
  });

  it('is false for a data: file part, a text part and a tool part', () => {
    expect(
      hasUnboundedFilePart([
        message([
          { type: 'file', mediaType: 'text/plain', url: 'data:text/plain;base64,aGVsbG8=' },
        ]),
      ]),
    ).toBe(false);
    expect(
      hasUnboundedFilePart([message([{ type: 'text', text: 'https://evil.example.test/a.png' }])]),
    ).toBe(false);
    expect(hasUnboundedFilePart([message([toolPart(12)])])).toBe(false);
  });
});

describe('estimateModelPromptTokens', () => {
  it('answers the fixed reserve for an empty prompt', () => {
    expect(estimateModelPromptTokens([])).toBe(PROMPT_TOKEN_RESERVE);
  });

  it('counts string content with the same ASCII rule', () => {
    const messages: ModelMessage[] = [{ role: 'user', content: 'a'.repeat(400) }];

    expect(estimateModelPromptTokens(messages)).toBe(PROMPT_TOKEN_RESERVE + 100);
  });

  it('counts non-ASCII string content as one token per character', () => {
    const messages: ModelMessage[] = [{ role: 'user', content: 'ąćęłńóśźż' }];

    expect(estimateModelPromptTokens(messages)).toBe(PROMPT_TOKEN_RESERVE + 9);
  });

  it('counts a capped tool result the model receives as content parts (R7-B2)', () => {
    // The next prompt after a tool call carries the result as an array, not a
    // string. A 16 384-character result must cost its content, not the envelope.
    const messages: ModelMessage[] = [
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'webfetch',
            input: { url: 'https://example.test' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call-1',
            toolName: 'webfetch',
            output: { type: 'text', value: 'a'.repeat(TOOL_OUTPUT_MAX_CHARS) },
          },
        ],
      },
    ];

    const estimated = estimateModelPromptTokens(messages);
    const resultTokens = TOOL_OUTPUT_MAX_CHARS / 4;

    expect(estimated).toBeGreaterThan(PROMPT_TOKEN_RESERVE + resultTokens);
    expect(estimated).toBeLessThan(PROMPT_TOKEN_RESERVE + resultTokens + 100);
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

describe('stepOutputAllowance', () => {
  it('answers the ceiling on the first step of a full hold', () => {
    expect(stepOutputAllowance(REQUEST_TOKEN_CAP, 0, PROMPT_TOKEN_RESERVE)).toBe(
      OUTPUT_TOKEN_CEILING,
    );
  });

  it('subtracts the spend and the re-sent prompt from the hold', () => {
    // 32 768 − 8 692 − 12 788, the second step of the design's table.
    expect(stepOutputAllowance(REQUEST_TOKEN_CAP, 8_692, 12_788)).toBe(11_288);
  });

  it('never lets spent plus prompt plus allowance pass the hold', () => {
    const table: Array<[number, number, number]> = [
      [REQUEST_TOKEN_CAP, 0, PROMPT_TOKEN_RESERVE],
      [REQUEST_TOKEN_CAP, 8_692, 12_788],
      [REQUEST_TOKEN_CAP, 8_692, 20_000],
      [10_000, 4_000, 5_000],
    ];
    for (const [reserved, spent, nextPrompt] of table) {
      const allowance = stepOutputAllowance(reserved, spent, nextPrompt);
      expect(spent + nextPrompt + allowance).toBeLessThanOrEqual(reserved);
    }
  });
});

describe('shouldRunTools', () => {
  it('allows one tool round trip on the first step of a full hold', () => {
    const allowance = stepOutputAllowance(REQUEST_TOKEN_CAP, 0, PROMPT_TOKEN_RESERVE);

    expect(shouldRunTools(REQUEST_TOKEN_CAP, 0, PROMPT_TOKEN_RESERVE, allowance)).toBe(true);
  });

  it('withholds the tools when the next prompt and the capped result no longer fit', () => {
    const allowance = stepOutputAllowance(REQUEST_TOKEN_CAP, 8_692, 12_788);

    expect(shouldRunTools(REQUEST_TOKEN_CAP, 8_692, 12_788, allowance)).toBe(false);
  });

  it('withholds the tools when the hold cannot pay for a result and an answer', () => {
    const allowance = stepOutputAllowance(10_000, 0, PROMPT_TOKEN_RESERVE);

    expect(shouldRunTools(10_000, 0, PROMPT_TOKEN_RESERVE, allowance)).toBe(false);
  });
});

describe('nested call arithmetic', () => {
  it('pins the nested output ceiling at one tool result', () => {
    expect(NESTED_OUTPUT_CEILING).toBe(4_096);
  });

  it('estimates plain text with no prompt reserve', () => {
    expect(estimatePlainTextTokens('a'.repeat(400))).toBe(100);
    expect(estimatePlainTextTokens('ąćęłńóśźż')).toBe(9);
    expect(estimatePlainTextTokens('ab', 'cd')).toBe(1);
  });

  it('subtracts the spend, the running prompt and the nested holds from the hold', () => {
    expect(remainingHold(REQUEST_TOKEN_CAP, 8_692, 12_788, 4_346, 4_346)).toBe(2_596);
  });

  it('caps a nested call at the remaining hold, not at the ceiling', () => {
    const table: Array<[number, number, number]> = [
      [24_575, 250, 4_096],
      [20_229, 250, 4_096],
      [2_845, 250, 2_595],
      [10_000, 8_192, 1_808],
    ];

    for (const [remaining, prompt, expected] of table) {
      const cap = nestedOutputCap(remaining, prompt);
      expect(cap).toBe(expected);
      // Never more than the remainder, and never more than the ceiling.
      expect(cap).toBeLessThanOrEqual(remaining - prompt);
      expect(cap).toBeLessThanOrEqual(NESTED_OUTPUT_CEILING);
    }
  });

  it('refuses a nested call at the floor boundary', () => {
    // One token below the prompt plus the floor: no useful answer fits.
    expect(nestedOutputCap(8_192 + OUTPUT_TOKEN_FLOOR - 1, 8_192)).toBeNull();
    expect(nestedOutputCap(8_192 + OUTPUT_TOKEN_FLOOR, 8_192)).toBe(OUTPUT_TOKEN_FLOOR);
  });
});

function budgetStep(inputTokens: number | undefined, outputTokens: number | undefined) {
  return { usage: { inputTokens, outputTokens } };
}

describe('exceedsReservation', () => {
  it('is false below the reservation', () => {
    expect(exceedsReservation(REQUEST_TOKEN_CAP)({ steps: [budgetStep(2_000, 2_000)] })).toBe(
      false,
    );
  });

  it('is true when the next call with a large tool result passes the hold', () => {
    const steps = [
      {
        usage: { inputTokens: 10_000, outputTokens: 10_000 },
        toolResults: [{ output: 'a'.repeat(32_768) }],
      },
    ];

    expect(exceedsReservation(REQUEST_TOKEN_CAP)({ steps })).toBe(true);
  });

  it('is false when the same spend carries a small tool result', () => {
    const steps = [
      {
        usage: { inputTokens: 4_296, outputTokens: 4_296 },
        toolResults: [{ output: 'a'.repeat(40) }],
      },
    ];

    expect(exceedsReservation(REQUEST_TOKEN_CAP)({ steps })).toBe(false);
  });

  it('reads an undefined count as zero', () => {
    expect(
      exceedsReservation(REQUEST_TOKEN_CAP)({
        steps: [budgetStep(undefined, 0), budgetStep(undefined, 0)],
      }),
    ).toBe(false);
  });

  it('is false with no completed step', () => {
    expect(exceedsReservation(REQUEST_TOKEN_CAP)({ steps: [] })).toBe(false);
  });

  it('counts the nested spend the steps array never sees (R3-F2)', () => {
    const steps = [{ usage: { inputTokens: 4_296, outputTokens: 4_296 } }];
    // 4 296 spent, 4 296 re-sent and the floor stay below the hold; the 16 000
    // nested tokens push it over.
    expect(exceedsReservation(REQUEST_TOKEN_CAP)({ steps })).toBe(false);
    expect(exceedsReservation(REQUEST_TOKEN_CAP, () => 16_000)({ steps })).toBe(true);
  });
});

describe('capToolOutput', () => {
  it('returns a short tool result unchanged', () => {
    expect(capToolOutput('small')).toEqual({ text: 'small', truncated: false });
  });

  it('cuts a long tool result to the cap and names the omitted characters', () => {
    const result = capToolOutput('a'.repeat(512 * 1024));

    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_CHARS);
    expect(result.text).toContain('characters omitted');
  });

  it('keeps a tool result of exactly the cap whole', () => {
    const result = capToolOutput('a'.repeat(TOOL_OUTPUT_MAX_CHARS));

    expect(result).toEqual({ text: 'a'.repeat(TOOL_OUTPUT_MAX_CHARS), truncated: false });
  });

  it('keeps a suffix the model must read and still respects the cap', () => {
    const suffix = '\n\n[truncated: the request token budget ended this text early]';
    const result = capToolOutput('a'.repeat(512 * 1024), suffix);

    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_CHARS);
    expect(result.text.endsWith(suffix)).toBe(true);
  });
});
