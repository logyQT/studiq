/**
 * Provider error text can quote the request, including the bearer token. Any
 * text that reaches a log or a trace passes through here first: an `sk-…` key
 * and a `Bearer …` header value become a placeholder, so a BYOK key cannot leak
 * through an error message.
 */
const SK_KEY = /\bsk-[A-Za-z0-9_-]{4,}/g;
const BEARER_VALUE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

export function redactSecrets(text: string): string {
  return text.replace(BEARER_VALUE, 'Bearer [redacted]').replace(SK_KEY, 'sk-[redacted]');
}

/** A provider's HTTP status, when the error carries one. */
export function providerStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const status: unknown = Reflect.get(error, 'statusCode');
  if (typeof status === 'number') return status;
  const fallback: unknown = Reflect.get(error, 'status');
  return typeof fallback === 'number' ? fallback : undefined;
}
