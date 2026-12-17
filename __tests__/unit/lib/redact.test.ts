import { describe, expect, it } from 'vitest';
import { providerStatus, redactSecrets } from '@studiq/server/lib/redact';

function wrapped(props: Record<string, unknown>) {
  return Object.assign(new Error('provider failed'), props);
}

describe('redactSecrets', () => {
  it('redacts an sk- key and a bearer header value', () => {
    expect(redactSecrets('bad key sk-live-secret-123')).toBe('bad key sk-[redacted]');
    // Four characters after `sk-` is the shortest form the pattern must catch.
    expect(redactSecrets('bad key sk-abcd')).toBe('bad key sk-[redacted]');
    expect(redactSecrets('Authorization: Bearer abc.def')).toBe('Authorization: Bearer [redacted]');
    // A digit anywhere in the token, not only at its start.
    expect(redactSecrets('Authorization: Bearer abc123')).toBe('Authorization: Bearer [redacted]');
  });

  it('leaves text without a secret alone', () => {
    expect(redactSecrets('rate limited')).toBe('rate limited');
  });
});

describe('providerStatus', () => {
  it('reads a numeric status from the error itself', () => {
    expect(providerStatus(wrapped({ statusCode: 401 }))).toBe(401);
    expect(providerStatus(wrapped({ status: 403 }))).toBe(403);
  });

  it('falls back to a wrapped lastError and cause', () => {
    expect(providerStatus(wrapped({ lastError: wrapped({ statusCode: 401 }) }))).toBe(401);
    expect(providerStatus(wrapped({ cause: wrapped({ status: 429 }) }))).toBe(429);
  });

  it('ignores a non-numeric status', () => {
    expect(providerStatus(wrapped({ statusCode: '401' }))).toBeUndefined();
    expect(providerStatus(new Error('plain'))).toBeUndefined();
    expect(providerStatus(undefined)).toBeUndefined();
  });
});
