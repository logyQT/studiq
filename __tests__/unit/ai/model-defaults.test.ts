import { afterEach, describe, expect, it, vi } from 'vitest';

const providerMock = vi.hoisted(() => ({
  create: vi.fn((_options: unknown) => ({ chatModel: (modelName: string) => ({ modelName }) })),
}));

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: (options: unknown) => providerMock.create(options),
}));

describe('LLM defaults', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('falls back to the configured model, provider and base URL when LLM_* is unset', async () => {
    vi.resetModules();
    vi.stubEnv('LLM_MODEL_NAME', '');
    vi.stubEnv('LLM_PROVIDER', '');
    vi.stubEnv('LLM_BASE_URL', '');

    const model = await import('@studiq/server/ai/model');

    expect(model.modelName).toBe('mimo-v2.6-flash');
    expect(providerMock.create.mock.calls.at(-1)?.[0]).toMatchObject({
      name: 'opencode-go',
      baseURL: 'https://opencode.ai/inference/go/openai/v1',
    });
  });
});
