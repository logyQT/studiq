import { beforeEach, describe, expect, it, vi } from 'vitest';

// Public IP by default; a test that needs another resolution overrides it for one lookup.
const dnsLookupMock = vi
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
vi.mock('node:dns/promises', () => ({
  lookup: (...args: unknown[]) => dnsLookupMock(...args),
}));

import {
  guardedDownloadFetch,
  safeFetchText,
} from '@studiq/server/agents/tools/generic/safe-fetch';

const fetchMock = vi.fn<typeof fetch>();

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

describe('safeFetchText', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('returns the text and asks for manual redirects with a timeout signal', async () => {
    fetchMock.mockResolvedValue(new Response('hello'));
    await expect(safeFetchText('https://example.com/a')).resolves.toEqual({
      ok: true,
      content: 'hello',
      truncated: false,
    });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.redirect).toBe('manual');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('follows a redirect to another public URL, resolving a relative Location', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect('/moved'))
      .mockResolvedValueOnce(new Response('final'));
    await expect(safeFetchText('https://example.com/a')).resolves.toMatchObject({
      ok: true,
      content: 'final',
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://example.com/a',
      'https://example.com/moved',
    ]);
  });

  it('blocks a redirect that lands on a private address and never requests it', async () => {
    fetchMock.mockResolvedValueOnce(redirect('http://169.254.169.254/latest/meta-data/'));
    await expect(safeFetchText('https://example.com/a')).rejects.toThrow(
      'private/internal address',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks a redirect to an IPv4-mapped IPv6 private address and never requests it', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect('http://[::ffff:169.254.169.254]/latest/meta-data/'))
      .mockResolvedValue(new Response('leaked'));
    await expect(safeFetchText('https://example.com/a')).rejects.toThrow(
      'private/internal address',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks a redirect to a hostname that resolves to a private address', async () => {
    fetchMock.mockResolvedValueOnce(redirect('https://rebind.example.com/'));
    dnsLookupMock
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }])
      .mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }]);
    await expect(safeFetchText('https://example.com/a')).rejects.toThrow(
      'private/internal address',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after five redirects', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(redirect('/again')));
    await expect(safeFetchText('https://example.com/a')).rejects.toThrow('Too many redirects');
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('answers a non-2xx status as a result, not a throw', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404, statusText: 'Not Found' }));
    await expect(safeFetchText('https://example.com/a')).resolves.toEqual({
      ok: false,
      status: 404,
      statusText: 'Not Found',
    });
  });

  it('cuts a body over 512 KB at the cap instead of reading it whole', async () => {
    fetchMock.mockResolvedValue(new Response('a'.repeat(600 * 1024)));
    const result = await safeFetchText('https://example.com/big');
    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(result.ok && result.content).toHaveLength(512 * 1024);
  });

  it('keeps a body of exactly the cap whole', async () => {
    fetchMock.mockResolvedValue(new Response('a'.repeat(512 * 1024)));
    const result = await safeFetchText('https://example.com/edge');
    expect(result).toMatchObject({ ok: true, truncated: false });
    expect(result.ok && result.content).toHaveLength(512 * 1024);
  });

  it('does not split a multibyte character that straddles chunks', async () => {
    const bytes = new TextEncoder().encode('zażółć');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 3));
        controller.enqueue(bytes.subarray(3));
        controller.close();
      },
    });
    fetchMock.mockResolvedValue(new Response(stream));
    await expect(safeFetchText('https://example.com/pl')).resolves.toMatchObject({
      content: 'zażółć',
    });
  });
});

describe('guardedDownloadFetch', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('blocks a private address before the request (R6-B1)', async () => {
    await expect(guardedDownloadFetch('http://10.0.0.1/x')).rejects.toThrow(
      'private/internal address',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
