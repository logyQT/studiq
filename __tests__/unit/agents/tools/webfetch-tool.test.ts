import { beforeEach, describe, expect, it, vi } from 'vitest';

// A public address by default: these tests only care about what the tool does
// with the URL, not about DNS.
const lookupMock = vi
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
vi.mock('node:dns/promises', () => ({
  lookup: (...args: unknown[]) => lookupMock(...args),
}));

const enqueueTraceMock = vi.fn();
vi.mock('@studiq/server/lib/trace-queue', () => ({
  enqueueTrace: (...args: unknown[]) => {
    enqueueTraceMock(...args);
  },
}));

import { webfetchTool } from '@studiq/server/agents/tools/generic/webfetch.tool';
import { TOOL_OUTPUT_MAX_CHARS } from '@studiq/server/ai/token-budget';

const fetchMock = vi.fn<typeof fetch>();
const options = { toolCallId: 'test-tool-call', messages: [], context: {} };
const CREDENTIALED = 'http://user:s3cret@example.com/a';

describe('webfetchTool credentials', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    enqueueTraceMock.mockReset();
  });

  it('keeps a pasted password out of the trace row and the tool result', async () => {
    fetchMock.mockResolvedValue(new Response('content'));
    const result = await webfetchTool.execute({ url: CREDENTIALED }, options);
    expect(result.url).toBe('http://example.com/a');
    expect(JSON.stringify(result)).not.toContain('s3cret');
    expect(enqueueTraceMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: { url: 'http://example.com/a' } }),
    );
  });

  it('keeps a pasted password that contains @ out of the trace row and the tool result', async () => {
    fetchMock.mockResolvedValue(new Response('content'));
    const result = await webfetchTool.execute(
      { url: 'http://user:p@ssw0rd@example.com/a' },
      options,
    );
    expect(result.url).toBe('http://example.com/a');
    expect(JSON.stringify(result)).not.toContain('ssw0rd');
    expect(enqueueTraceMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: { url: 'http://example.com/a' } }),
    );
  });

  it('keeps a pasted password out of the error text', async () => {
    fetchMock.mockRejectedValue(
      new Error(
        `Request cannot be constructed from a URL that includes credentials: ${CREDENTIALED}`,
      ),
    );
    const result = await webfetchTool.execute({ url: CREDENTIALED }, options);
    expect(result.error).toContain('Fetch failed');
    expect(result.error).toContain('http://example.com/a');
    expect(result.error).not.toContain('s3cret');
  });

  it('cuts a 512 KB body to the tool output cap (R6-B2)', async () => {
    fetchMock.mockResolvedValue(new Response('a'.repeat(512 * 1024)));
    const result = await webfetchTool.execute({ url: 'https://example.com/big' }, options);
    expect(String(result.content).length).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_CHARS);
    expect(result.truncated).toBe(true);
  });
});
