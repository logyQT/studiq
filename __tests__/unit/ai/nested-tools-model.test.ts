import { beforeEach, describe, expect, it, vi } from 'vitest';

const sentinelModel = { kind: 'request-model' };
const resolveChatModelMock = vi.fn(() => sentinelModel);

vi.mock('@studiq/server/ai/model', () => ({
  resolveChatModel: () => resolveChatModelMock(),
}));

const generateTextMock = vi.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({
  text: 'generated material',
  finishReason: 'stop',
  usage: { inputTokens: 10, outputTokens: 20 },
});

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: (...args: unknown[]) => generateTextMock(...args),
  };
});

vi.mock('@studiq/server/lib/trace-queue', () => ({ enqueueTrace: vi.fn() }));

import { evaluateQualityTool } from '@studiq/server/agents/tools/generic/evaluate-quality.tool';
import { fetchMaterialTool } from '@studiq/server/agents/tools/generic/fetch-material.tool';

/**
 * The nested calls a chat turn makes must use the turn's model — the BYOK key
 * lives in the request store, and the resolver is the only reader of it. A tool
 * that kept the process singleton would spend the server's own key instead.
 */
describe('nested AI tools', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs fetch_material on the request model', async () => {
    await fetchMaterialTool.execute(
      { topic: 'photosynthesis' },
      { toolCallId: 'call-1', messages: [], context: {} },
    );

    expect(resolveChatModelMock).toHaveBeenCalled();
    expect(generateTextMock.mock.calls[0]?.[0]).toMatchObject({ model: sentinelModel });
  });

  it('runs evaluate_quality on the request model', async () => {
    await evaluateQualityTool.execute(
      { question: 'What is 2 + 2?', userAnswer: 'four' },
      { toolCallId: 'call-2', messages: [], context: {} },
    );

    expect(resolveChatModelMock).toHaveBeenCalled();
    expect(generateTextMock.mock.calls[0]?.[0]).toMatchObject({ model: sentinelModel });
  });
});
