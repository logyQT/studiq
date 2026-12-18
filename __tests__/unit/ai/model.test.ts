import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountType, type RequestContext } from '@studiq/authz';

interface ProviderOptions {
  name: string;
  baseURL: string;
  apiKey?: string;
  includeUsage?: boolean;
  fetch?: unknown;
}

const providerMock = vi.hoisted(() => ({
  create: vi.fn((options: ProviderOptions) => ({
    chatModel: (modelName: string) => ({ clientKey: options.apiKey ?? null, modelName }),
  })),
}));

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: (options: ProviderOptions) => providerMock.create(options),
}));

import { chatModel, modelName, resolveChatModel } from '@studiq/server/ai/model';
import { conversationStorage, type ByokCredential } from '@studiq/server/lib/conversation-context';

const createProviderMock = providerMock.create;

function context(byokEnabled: boolean | undefined): RequestContext {
  const ctx: RequestContext = {
    traceId: 'trace-1',
    userId: 'user-1',
    accountType: AccountType.STUDENT,
    orgRoleId: null,
    activeOrgId: null,
    url: '',
    method: 'POST',
    groupIds: [],
    groupRoles: {},
    permissionScopes: {},
  };
  if (byokEnabled !== undefined) ctx.byokEnabled = byokEnabled;
  return ctx;
}

function runWithKey<T>(
  byok: string | ByokCredential,
  byokEnabled: boolean | undefined,
  run: () => T,
): T {
  const credential = typeof byok === 'string' ? { apiKey: byok } : byok;
  return conversationStorage.run(
    { conversationId: 'c1', requestContext: context(byokEnabled), byok: credential },
    run,
  );
}

describe('resolveChatModel', () => {
  beforeEach(() => {
    createProviderMock.mockClear();
    process.env.APP_ENV = 'staging';
  });

  afterEach(() => {
    process.env.APP_ENV = 'test';
  });

  it('returns the process singleton when the request carries no key', () => {
    expect(resolveChatModel()).toBe(chatModel);
    expect(createProviderMock).not.toHaveBeenCalled();
  });

  it('builds a distinct client with the request key and the singleton settings', () => {
    const model = runWithKey('sk-request-key', true, () => resolveChatModel());

    expect(model).not.toBe(chatModel);
    const options = createProviderMock.mock.calls[0]?.[0];
    expect(typeof options?.name).toBe('string');
    expect(typeof options?.baseURL).toBe('string');
    expect(options?.apiKey).toBe('sk-request-key');
    expect(options?.includeUsage).toBe(true);
    expect(typeof options?.fetch).toBe('function');
  });

  it('never caches a BYOK client: two requests build two clients', () => {
    const first = runWithKey('sk-first', true, () => resolveChatModel());
    const second = runWithKey('sk-second', true, () => resolveChatModel());

    expect(first).not.toBe(second);
    expect(createProviderMock).toHaveBeenCalledTimes(2);
    expect(createProviderMock.mock.calls.map(([options]) => options.apiKey)).toEqual([
      'sk-first',
      'sk-second',
    ]);
  });

  it('keeps the singleton when the account flag is missing or false', () => {
    expect(runWithKey('sk-request-key', undefined, () => resolveChatModel())).toBe(chatModel);
    expect(runWithKey('sk-request-key', false, () => resolveChatModel())).toBe(chatModel);
    expect(createProviderMock).not.toHaveBeenCalled();
  });

  it('keeps the singleton outside staging even when a store carries a key', () => {
    process.env.APP_ENV = 'production';

    expect(runWithKey('sk-request-key', true, () => resolveChatModel())).toBe(chatModel);
    expect(createProviderMock).not.toHaveBeenCalled();
  });

  it('uses the configured model name and endpoint for a BYOK client without overrides', () => {
    const model: unknown = runWithKey('sk-request-key', true, () => resolveChatModel());
    const options = createProviderMock.mock.calls[0]?.[0];

    expect(model).toMatchObject({ modelName });
    expect(options?.baseURL).toBe('https://opencode.ai/inference/go/openai/v1');
  });

  it('uses the request endpoint and model when the credential supplies them', () => {
    const model: unknown = runWithKey(
      {
        apiKey: 'sk-request-key',
        baseUrl: 'https://api.example.com/v1',
        model: 'custom-model',
      },
      true,
      () => resolveChatModel(),
    );
    const options = createProviderMock.mock.calls[0]?.[0];

    expect(options?.baseURL).toBe('https://api.example.com/v1');
    expect(model).toMatchObject({ modelName: 'custom-model' });
  });

  it('falls back to the deployment endpoint for each missing override', () => {
    runWithKey({ apiKey: 'sk-request-key', baseUrl: 'https://api.example.com/v1' }, true, () =>
      resolveChatModel(),
    );
    runWithKey({ apiKey: 'sk-request-key', model: 'custom-model' }, true, () => resolveChatModel());

    expect(createProviderMock.mock.calls[0]?.[0].baseURL).toBe('https://api.example.com/v1');
    expect(createProviderMock.mock.calls[1]?.[0].baseURL).toBe(
      'https://opencode.ai/inference/go/openai/v1',
    );
  });
});
