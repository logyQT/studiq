import { describe, expect, it } from 'vitest';
import { parseAiChatError } from '@/lib/ai-chat-error';

/** The transport wraps the raw API body in the error message. */
function transportError(body: unknown): Error {
  return new Error(JSON.stringify(body));
}

describe('parseAiChatError', () => {
  it('reads the code and the refusal detail', () => {
    expect(
      parseAiChatError(
        transportError({
          success: false,
          error: 'USAGE_LIMIT_EXCEEDED',
          detail: { scope: 'pool', window: 'week' },
        }),
      ),
    ).toEqual({ code: 'USAGE_LIMIT_EXCEEDED', scope: 'pool', window: 'week' });
  });

  it('keeps the code but drops an unknown window and scope', () => {
    expect(
      parseAiChatError(
        transportError({
          error: 'USAGE_LIMIT_EXCEEDED',
          detail: { scope: 'everyone', window: 'fortnight' },
        }),
      ),
    ).toEqual({ code: 'USAGE_LIMIT_EXCEEDED', scope: null, window: null });
  });

  it('answers null for a body without a detail, a non-string code or plain text', () => {
    expect(parseAiChatError(transportError({ error: 'RATE_LIMITED' }))).toEqual({
      code: 'RATE_LIMITED',
      scope: null,
      window: null,
    });
    expect(parseAiChatError(transportError({ error: 429 }))).toBeNull();
    expect(parseAiChatError(new Error('read ECONNRESET'))).toBeNull();
    expect(parseAiChatError(undefined)).toBeNull();
  });
});
