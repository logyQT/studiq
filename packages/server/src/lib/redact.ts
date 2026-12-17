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

function numericStatus(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const statusCode: unknown = Reflect.get(value, 'statusCode');
  if (typeof statusCode === 'number') return statusCode;
  const status: unknown = Reflect.get(value, 'status');
  return typeof status === 'number' ? status : undefined;
}

/**
 * A provider's HTTP status, when the error carries one — directly, or on the
 * wrapper a retry/transport layer puts around it (`lastError`, `cause`).
 */
export function providerStatus(error: unknown): number | undefined {
  const direct = numericStatus(error);
  if (direct !== undefined) return direct;
  if (typeof error !== 'object' || error === null) return undefined;
  const lastError = numericStatus(Reflect.get(error, 'lastError'));
  if (lastError !== undefined) return lastError;
  return numericStatus(Reflect.get(error, 'cause'));
}
