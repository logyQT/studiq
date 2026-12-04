import { assertSafeExternalUrl } from '@studiq/server/agents/tools/generic/url-guard';

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 512 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** The most bytes the SDK's asset download may fetch for one prompt part. */
export const DOWNLOAD_MAX_BYTES = 1_048_576;

/**
 * A `fetch` for the SDK's asset download: every URL goes through the SSRF guard
 * before the request. It is the defence-in-depth path behind the route's
 * refusal of a remote file part (#1712 R6-B1).
 */
export const guardedDownloadFetch: typeof fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    await assertSafeExternalUrl(url);
    return fetch(input, init);
  },
  { preconnect: fetch.preconnect },
);

export type SafeFetchResult =
  | { ok: true; content: string; truncated: boolean }
  | { ok: false; status: number; statusText: string };

/**
 * Follows the redirects itself so every hop goes through `assertSafeExternalUrl`: a plain `fetch`
 * validates only the first URL and then follows a `Location` to a private address unchecked.
 */
async function fetchValidated(rawUrl: string, signal: AbortSignal): Promise<Response> {
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafeExternalUrl(current);
    const res = await fetch(current, { redirect: 'manual', signal });
    const location = res.headers.get('location');
    if (!REDIRECT_STATUSES.has(res.status) || !location) return res;
    await res.body?.cancel();
    current = new URL(location, current).toString();
  }
  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);
}

/** The text of the body, cut at `MAX_BYTES` so a huge page cannot be buffered whole. */
async function readCapped(res: Response): Promise<{ content: string; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { content: '', truncated: false };
  const decoder = new TextDecoder();
  let content = '';
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { content: content + decoder.decode(), truncated: false };
    received += value.byteLength;
    if (received > MAX_BYTES) {
      await reader.cancel();
      const kept = value.subarray(0, value.byteLength - (received - MAX_BYTES));
      return { content: content + decoder.decode(kept), truncated: true };
    }
    content += decoder.decode(value, { stream: true });
  }
}

/**
 * GET a URL a user supplied, for the tools that read the web: every redirect hop is checked against
 * the SSRF guard (at most five), the whole exchange including the body is bounded to ten seconds,
 * and the body is cut at 512 KB. Throws on a blocked target, too many redirects, a timeout or a
 * network error; a non-2xx answer is a result, not a throw.
 */
export async function safeFetchText(url: string): Promise<SafeFetchResult> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetchValidated(url, signal);
  if (!res.ok) {
    await res.body?.cancel();
    return { ok: false, status: res.status, statusText: res.statusText };
  }
  return { ok: true, ...(await readCapped(res)) };
}
