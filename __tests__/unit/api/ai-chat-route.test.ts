import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AccountType, type RequestContext } from '@studiq/authz';
import { AppError } from '@studiq/server/lib/errors';
import { WRITE_TOOL_NAMES } from '@studiq/server/agents/tools/write/names';
import { handleApiError } from '@studiq/server/lib/http-utils';
import { isRecord } from '@/lib/unknown-value';
import { json } from '#test/helpers/json';

const requireEntitlementMock = vi.fn<(...args: unknown[]) => Promise<void>>();
vi.mock('@studiq/server/lib/entitlements', () => ({
  requireEntitlement: (...args: unknown[]) => requireEntitlementMock(...args),
}));

const getUsageMock = vi.fn<(...args: unknown[]) => unknown>();
const trackTokenUsageMock = vi
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue(undefined);
const reserveAiBudgetMock = vi
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue({ reservationId: 'res-1', reserved: 32_768 });
const settleAiBudgetMock = vi
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue({ inputTotal: 0, outputTotal: 0, reserved: 32_768, overrun: 0 });
vi.mock('@studiq/server/services/limits', () => ({
  AI_TOKENS_LIMIT_KEY: 'max_ai_tokens_per_month',
  limitsResolver: {
    getUsage: (...args: unknown[]) => getUsageMock(...args),
    reserveAiBudget: (...args: unknown[]) => reserveAiBudgetMock(...args),
    settleAiBudget: (...args: unknown[]) => settleAiBudgetMock(...args),
    trackTokenUsage: (...args: unknown[]) => trackTokenUsageMock(...args),
  },
}));

const rateLimitCheckMock = vi
  .fn<(...args: unknown[]) => unknown>()
  .mockReturnValue({ allowed: true });
vi.mock('@studiq/server/lib/rate-limiter', () => ({
  createRateLimiter: () => ({ check: (...args: unknown[]) => rateLimitCheckMock(...args) }),
}));

const generateTextMock = vi.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({
  text: 'generated material',
  finishReason: 'stop',
  usage: { inputTokens: 10, outputTokens: 20 },
});

let capturedOnFinish: ((result: unknown) => Promise<void> | void) | undefined;
let capturedOnStepFinish: ((step: unknown) => void) | undefined;
let capturedOnChunk: ((event: { chunk: unknown }) => void) | undefined;
let capturedOnStepStart: ((event: { stepNumber: number; messages: unknown[] }) => void) | undefined;
let capturedStoreAtCallTime: unknown;
let capturedStreamOptions: { onError?: (error: unknown) => string } | undefined;
let capturedStreamConfig:
  | {
      model?: unknown;
      maxOutputTokens?: number;
      stopWhen?: Array<(options: { steps: unknown[] }) => boolean>;
      prepareStep?: (options: {
        stepNumber: number;
        messages: unknown[];
        steps: unknown[];
      }) => Record<string, unknown> | undefined;
      timeout?: unknown;
      abortSignal?: unknown;
      providerOptions?: Record<string, unknown>;
      tools?: Record<string, unknown>;
      activeTools?: string[];
      experimental_download?: (request: {
        url: URL;
        abortSignal?: AbortSignal;
      }) => Promise<unknown>;
    }
  | undefined;
/** The next stream's `usage` promise. A never-settling default keeps a test isolated. */
let usagePromise: Promise<{ inputTokens?: number; outputTokens?: number }> = new Promise(() => {});
interface CapturedCallbacks {
  onFinish?: (result: unknown) => Promise<void> | void;
  onStepFinish?: (step: unknown) => void;
  onChunk?: (event: { chunk: unknown }) => void;
  experimental_onStepStart?: (event: { stepNumber: number; messages: unknown[] }) => void;
}

const streamTextMock = vi.fn((config: CapturedCallbacks) => {
  capturedOnFinish = config.onFinish;
  capturedOnStepFinish = config.onStepFinish;
  capturedOnChunk = config.onChunk;
  capturedOnStepStart = config.experimental_onStepStart;
  capturedStoreAtCallTime = conversationStorage.getStore();
  capturedStreamConfig = config;
  return {
    usage: usagePromise,
    toUIMessageStreamResponse: (options?: { onError?: (error: unknown) => string }) => {
      capturedStreamOptions = options;
      return new Response('stream', { status: 200 });
    },
  };
});
vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    streamText: (config: CapturedCallbacks) => streamTextMock(config),
    convertToModelMessages: vi.fn().mockResolvedValue([]),
    generateText: (...args: unknown[]) => generateTextMock(...args),
  };
});

vi.mock('@studiq/server/lib/trace-queue', () => ({ enqueueTrace: vi.fn() }));

const warnMock = vi.fn<(message: string, attributes?: Record<string, unknown>) => void>();
vi.mock('@studiq/server/lib/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/log')>()),
  warn: (message: string, attributes?: Record<string, unknown>) => warnMock(message, attributes),
}));

let mockCtx: Record<string, unknown>;
vi.mock('@studiq/server/lib/with-auth', () => ({
  withAuth: async (
    _req: unknown,
    handler: (ctx: unknown) => Promise<Response>,
    _options?: unknown,
  ) => {
    try {
      return await handler(mockCtx);
    } catch (error) {
      // The real wrapper answers an `AppError` through `handleApiError`, so the
      // status and the `x-error-code` header are part of this harness.
      return handleApiError(error);
    }
  },
}));

import { providerName, chatModel } from '@studiq/server/ai/model';
import {
  aiBindingWindow,
  aiWindowLimit,
  type AiUsageWindow,
  type AiUsageWindows,
  type AiWindowKind,
} from '@studiq/server/lib/limit-windows';
import type { UsageInfo } from '@studiq/server/services/limits';
import { NESTED_OUTPUT_CEILING, REQUEST_TOKEN_CAP } from '@studiq/server/ai/token-budget';
import {
  fetchMaterialTool,
  NESTED_SKIPPED_NOTE,
} from '@studiq/server/agents/tools/generic/fetch-material.tool';
import { conversationStorage, type RequestBudget } from '@studiq/server/lib/conversation-context';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { POST } from '@/app/(backend)/api/v1/ai/chat/route';

function jsonRequest(body: unknown) {
  return new NextRequest('http://localhost/api/v1/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** What the provider client throws: an `Error` that carries the HTTP status. */
function providerError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

type WindowSpec = { used?: number; limit?: number };

function usageWindows(
  monthLimit: number,
  spec: { session?: WindowSpec; week?: WindowSpec; month?: WindowSpec },
): AiUsageWindows {
  const windowFor = (kind: AiWindowKind): AiUsageWindow => ({
    kind,
    used: spec[kind]?.used ?? 0,
    limit: spec[kind]?.limit ?? aiWindowLimit(monthLimit, kind),
    resetsAt: null,
  });
  return { session: windowFor('session'), week: windowFor('week'), month: windowFor('month') };
}

/**
 * The caller's windows as `/api/v1/ai/usage` answers them (#1721). `month` is
 * the monthly cap; the session and week shares derive from it unless a case
 * overrides one to make that window the spent one.
 */
function usageInfo(spec: {
  plan?: string;
  month: number;
  used?: number;
  session?: WindowSpec;
  week?: WindowSpec;
  pool?: { month: number; used?: number; session?: WindowSpec; week?: WindowSpec } | null;
}): UsageInfo {
  const member = usageWindows(spec.month, {
    session: spec.session,
    week: spec.week,
    month: { used: spec.used ?? 0 },
  });
  const pool = spec.pool
    ? {
        poolId: 'pool-1',
        ...usageWindows(spec.pool.month, {
          session: spec.pool.session,
          week: spec.pool.week,
          month: { used: spec.pool.used ?? 0 },
        }),
      }
    : null;

  return {
    plan: spec.plan ?? 'pro',
    limitKey: 'max_ai_tokens_per_month',
    binding: aiBindingWindow({ member, pool }),
    member,
    pool,
  };
}

/** A tool result the client sends back: the model receives it as prompt content. */
function toolResultPart(charCount: number) {
  return {
    type: 'tool-fetch_material',
    toolCallId: 'call_1',
    state: 'output-available',
    input: {},
    output: 'a'.repeat(charCount),
  };
}

/** The budget object the route exposed to the tools for the current request. */
function capturedBudget(): RequestBudget {
  const store = capturedStoreAtCallTime;
  if (!isRecord(store) || !isRequestBudget(store.budget)) {
    throw new Error('the route exposed no request budget');
  }
  return store.budget;
}

function isRequestBudget(value: unknown): value is RequestBudget {
  return (
    isRecord(value) &&
    (typeof value.reserved === 'number' || value.reserved === null) &&
    typeof value.stepPrompt === 'number' &&
    typeof value.spent === 'number' &&
    isRecord(value.nested) &&
    typeof value.nested.input === 'number' &&
    typeof value.nested.output === 'number' &&
    typeof value.committed === 'number'
  );
}

/** A request context for the store `fetch_material` reads; only the budget matters here. */
const requestContext: RequestContext = {
  traceId: 'test',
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

/** Runs `fetch_material` inside the route's captured store, as a tool step does. */
async function runFetchMaterial(count: number) {
  const budget = capturedBudget();
  return conversationStorage.run({ conversationId: '1', requestContext, budget }, async () => {
    const results: Array<{ content: string }> = [];
    for (let index = 0; index < count; index += 1) {
      results.push(
        await fetchMaterialTool.execute(
          { topic: `topic ${index}` },
          { toolCallId: `call-${index}`, messages: [], context: {} },
        ),
      );
    }
    return results;
  });
}

/** A provider that spends the whole output cap it was given. */
function generateAtCap() {
  generateTextMock.mockImplementation((options: unknown) => {
    const maxOutputTokens =
      isRecord(options) && typeof options.maxOutputTokens === 'number'
        ? options.maxOutputTokens
        : 0;
    return Promise.resolve({
      text: 'generated material',
      finishReason: 'stop',
      usage: { inputTokens: 1_600, outputTokens: maxOutputTokens },
    });
  });
}

describe('POST /api/v1/ai/chat — token budget enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedOnFinish = undefined;
    capturedOnChunk = undefined;
    capturedOnStepStart = undefined;
    capturedStoreAtCallTime = undefined;
    capturedStreamOptions = undefined;
    capturedStreamConfig = undefined;
    usagePromise = new Promise(() => {});
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null };
    requireEntitlementMock.mockResolvedValue(undefined);
    rateLimitCheckMock.mockReturnValue({ allowed: true });
    reserveAiBudgetMock.mockResolvedValue({ reservationId: 'res-1', reserved: 32_768 });
    settleAiBudgetMock.mockResolvedValue({
      inputTotal: 0,
      outputTotal: 0,
      reserved: 32_768,
      overrun: 0,
    });
    generateTextMock.mockReset().mockResolvedValue({
      text: 'generated material',
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 20 },
    });
  });

  it('refuses with 403 before rate limiting, body parsing or usage when the ai.chat entitlement is missing', async () => {
    requireEntitlementMock.mockRejectedValue(new AppError('FORBIDDEN'));

    // An invalid body: the entitlement gate answers 403, not the handler's 400.
    const res = await POST(jsonRequest({}));

    expect(res.status).toBe(403);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('FORBIDDEN');
    expect(requireEntitlementMock).toHaveBeenCalledWith(mockCtx, 'ai.chat');
    expect(rateLimitCheckMock).not.toHaveBeenCalled();
    expect(getUsageMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('answers 403 for an unparseable body, so the handler never reads it', async () => {
    requireEntitlementMock.mockRejectedValue(new AppError('FORBIDDEN'));

    const res = await POST(
      new NextRequest('http://localhost/api/v1/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'not json',
      }),
    );

    expect(res.status).toBe(403);
    expect(requireEntitlementMock).toHaveBeenCalledWith(mockCtx, 'ai.chat');
    expect(rateLimitCheckMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('blocks with 429 before checking usage or calling the model when rate limited', async () => {
    rateLimitCheckMock.mockReturnValue({ allowed: false, retryAfterMs: 5000 });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string; retryAfterMs?: number }>(res);
    expect(body.error).toBe('RATE_LIMITED');
    expect(body.retryAfterMs).toBe(5000);
    expect(getUsageMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('exposes the RequestContext to tool executions via conversationStorage', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(capturedStoreAtCallTime).toMatchObject({
      conversationId: '1',
      requestContext: mockCtx,
      budget: { reserved: 32_768 },
    });
    expect(conversationStorage.getStore()).toBeUndefined();
  });

  it('blocks with 429 before calling the model when usage is at the limit', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'free', month: 0, used: 0 }));

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('blocks when usage has already reached a positive limit', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 200000 }));

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('refuses a spent 5-hour member window and names it in the detail', async () => {
    // The month has headroom; the fixed 5-hour block is what ran out (#1721 F2).
    getUsageMock.mockResolvedValue(
      usageInfo({ month: 200000, used: 1_000, session: { used: 10_000 } }),
    );

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string; detail?: unknown }>(res);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(body.detail).toEqual({ scope: 'member', window: 'session' });
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('refuses a spent pool week and names the pool scope', async () => {
    // Two members rotated through one licence: the pool's shared week is spent
    // while this member's own windows are empty (#1721 F4).
    getUsageMock.mockResolvedValue(
      usageInfo({
        month: 200000,
        pool: { month: 3_000_000, week: { used: 900_000 } },
      }),
    );

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string; detail?: unknown }>(res);
    expect(body.detail).toEqual({ scope: 'pool', window: 'week' });
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('re-reads usage when the reserve answers zero rows and names the spent window', async () => {
    // The gate saw headroom; a concurrent stream spent the 5-hour block before
    // the hold. The refusal must name that window, not the generic copy.
    getUsageMock
      .mockResolvedValueOnce(usageInfo({ month: 200000 }))
      .mockResolvedValueOnce(usageInfo({ month: 200000, session: { used: 10_000 } }));
    reserveAiBudgetMock.mockResolvedValueOnce(null);

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string; detail?: unknown }>(res);
    expect(body.detail).toEqual({ scope: 'member', window: 'session' });
    expect(getUsageMock).toHaveBeenCalledTimes(2);
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('sends no detail when the reserve refuses on the open-hold cap', async () => {
    // Three holds in flight: no window is spent, so the copy stays generic.
    getUsageMock.mockResolvedValue(usageInfo({ month: 200000 }));
    reserveAiBudgetMock.mockResolvedValueOnce(null);

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string; detail?: unknown }>(res);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(body.detail).toBeUndefined();
  });

  it('allows the request through when usage is below the limit', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 100 }));

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
  });

  it('blocks when the seat pool has spent its monthly window and the member is under their own', async () => {
    // The #1650 rotation: the member's row is empty (a newly assigned seat), but
    // the licence already spent its allowance on the member before them.
    getUsageMock.mockResolvedValue(
      usageInfo({ plan: 'hub', month: 100000, used: 0, pool: { month: 100000, used: 100000 } }),
    );

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('allows a member whose seat pool is under its monthly window', async () => {
    getUsageMock.mockResolvedValue(
      usageInfo({ plan: 'hub', month: 100000, used: 0, pool: { month: 100000, used: 60_000 } }),
    );

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
  });

  it('never blocks on an unlimited seat pool (-1)', async () => {
    getUsageMock.mockResolvedValue(
      usageInfo({ plan: 'campus', month: 100000, used: 0, pool: { month: -1, used: 9_999_999 } }),
    );

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
  });

  it('never sends the model reasoning to the client', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(capturedStreamOptions).toEqual({ sendReasoning: false });
  });

  it('never checks usage against the model for unlimited plans (-1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'free', month: -1, used: 999999 }));

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
  });

  it('settles the reservation once when the stream finishes', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(capturedOnFinish).toBeDefined();
    await capturedOnFinish!({
      steps: [],
      totalUsage: { inputTokens: 42, outputTokens: 17, totalTokens: 59 },
      finishReason: 'stop',
      text: 'ok',
    });

    // `onFinish` is awaited by the SDK before the stream closes, so the write
    // must already be committed when it settles (#379).
    expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 42, 17]]);
    // A reservation is settled, not charged a second time.
    expect(trackTokenUsageMock).not.toHaveBeenCalled();
  });

  it('captures the authenticated user for the settle, not the context it is read from', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    // The settle runs after the request context is gone (a detached usage
    // promise, a client disconnect). It must name the actor it was built with:
    // reading `ctx.userId` inside the closure would settle the wrong member.
    mockCtx.userId = 'user-2';
    await capturedOnFinish!({
      steps: [],
      totalUsage: { inputTokens: 3, outputTokens: 4 },
      finishReason: 'stop',
    });

    expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 3, 4]]);
  });

  it('does not throw when totalUsage is missing from the finish result', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    await expect(
      capturedOnFinish!({ steps: [], finishReason: 'stop', text: 'ok' }),
    ).resolves.toBeUndefined();
    expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 0, 0]]);
  });

  it('swallows a failing settle so the finished stream is not broken', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    settleAiBudgetMock.mockRejectedValueOnce(new Error('db down'));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    await expect(
      capturedOnFinish!({
        steps: [],
        totalUsage: { inputTokens: 1, outputTokens: 2 },
        finishReason: 'stop',
      }),
    ).resolves.toBeUndefined();
    expect(settleAiBudgetMock).toHaveBeenCalledOnce();
  });

  it('reserves before a bounded stream with the resolved member limit', async () => {
    getUsageMock.mockResolvedValue(
      usageInfo({ plan: 'hub', month: 200000, used: 10, pool: { month: 100_000, used: 60_000 } }),
    );

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    // The estimate is the fixed reserve plus one token for the two ASCII characters.
    expect(reserveAiBudgetMock.mock.calls).toEqual([[mockCtx, 200000, 8_193]]);
  });

  it('refuses an oversized prompt with 422 before the reserve and the model', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const res = await POST(
      jsonRequest({
        messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'a'.repeat(300_051) }] }],
      }),
    );

    expect(res.status).toBe(422);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('AI_REQUEST_TOO_LARGE');
    expect(res.headers.get('x-error-code')).toBe('AI_REQUEST_TOO_LARGE');
    // No hold and no model call: the refusal writes no ledger row.
    expect(reserveAiBudgetMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('refuses a 400 000-character tool part with 422, no hold and no model (R2-F1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const res = await POST(
      jsonRequest({
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            parts: [toolResultPart(400_000)],
          },
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Reply OK.' }] },
        ],
      }),
    );

    // The same characters as user text are refused; a tool part cannot be a
    // cheaper way to send them.
    expect(res.status).toBe(422);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('AI_REQUEST_TOO_LARGE');
    expect(reserveAiBudgetMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('refuses a 200 000-character tool part with 422 (R2-F1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const res = await POST(
      jsonRequest({
        messages: [
          { id: 'a1', role: 'assistant', parts: [toolResultPart(200_000)] },
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Reply OK.' }] },
        ],
      }),
    );

    expect(res.status).toBe(422);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('AI_REQUEST_TOO_LARGE');
    expect(reserveAiBudgetMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('accepts a normal tool part and a small data: file part (R2-F1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const res = await POST(
      jsonRequest({
        messages: [
          { id: 'a1', role: 'assistant', parts: [toolResultPart(400)] },
          {
            id: 'u1',
            role: 'user',
            parts: [
              { type: 'text', text: 'Summarize this.' },
              { type: 'file', mediaType: 'text/plain', url: 'data:text/plain;base64,aGVsbG8=' },
            ],
          },
        ],
      }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
    // The estimate carries the tool content plus the envelope, so it is above
    // the bare prompt reserve and the hold still fits the cap.
    const estimate = reserveAiBudgetMock.mock.calls[0]?.[2];
    expect(estimate).toBeGreaterThan(8_192);
    expect(estimate).toBeLessThan(REQUEST_TOKEN_CAP);
  });

  it('refuses a remote file part with 422 before the estimate, the hold and the model (R6-B1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const res = await POST(
      jsonRequest({
        messages: [
          {
            id: 'u1',
            role: 'user',
            parts: [
              { type: 'text', text: 'Describe this.' },
              { type: 'file', mediaType: 'image/png', url: 'https://evil.example.test/huge.png' },
            ],
          },
        ],
      }),
    );

    expect(res.status).toBe(422);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('AI_REQUEST_TOO_LARGE');
    expect(res.headers.get('x-error-code')).toBe('AI_REQUEST_TOO_LARGE');
    // The provider would fetch the URL inside `streamText`: no hold and no model.
    expect(getUsageMock).not.toHaveBeenCalled();
    expect(reserveAiBudgetMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('refuses a private-address file part with 422 and fetches nothing (R6-B1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const res = await POST(
      jsonRequest({
        messages: [
          {
            id: 'u1',
            role: 'user',
            parts: [
              { type: 'text', text: 'Describe this.' },
              {
                type: 'reasoning-file',
                mediaType: 'image/png',
                url: 'http://169.254.169.254/latest/meta-data/',
              },
            ],
          },
        ],
      }),
    );

    expect(res.status).toBe(422);
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('refuses a reasoning-file part with a provider reference with 422 (R3-F1)', async () => {
    // The attack body: the validated message drops the field, so the rule must
    // read the raw request part.
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const res = await POST(
      jsonRequest({
        messages: [
          {
            id: 'u',
            role: 'user',
            parts: [
              { type: 'text', text: 'Say OK.' },
              {
                type: 'reasoning-file',
                mediaType: 'text/plain',
                url: 'data:text/plain;base64,aGVsbG8=',
                providerReference: { 'opencode-go': 'file-1' },
              },
            ],
          },
        ],
      }),
    );

    expect(res.status).toBe(422);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('AI_REQUEST_TOO_LARGE');
    expect(res.headers.get('x-error-code')).toBe('AI_REQUEST_TOO_LARGE');
    expect(getUsageMock).not.toHaveBeenCalled();
    expect(reserveAiBudgetMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('passes the guarded download to streamText (R6-B1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    const download = capturedStreamConfig?.experimental_download;
    expect(download).toEqual(expect.any(Function));
    // The passed download runs the SSRF guard before any request: a private
    // address rejects instead of reaching the network.
    await expect(
      download!({ url: new URL('http://10.0.0.1/x'), abortSignal: new AbortController().signal }),
    ).rejects.toThrow();
  });

  it('clamps the output from the hold and the prompt estimate it reserved with', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    reserveAiBudgetMock.mockResolvedValue({ reservationId: 'res-1', reserved: 10_000 });

    await POST(
      jsonRequest({
        messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'a'.repeat(4_000) }] }],
      }),
    );

    // 8 192 + ceil(4 000 / 4) = 9 192 prompt tokens; 10 000 − 9 192 = 808.
    expect(reserveAiBudgetMock.mock.calls).toEqual([[mockCtx, 200_000, 9_192]]);
    expect(capturedStreamConfig?.maxOutputTokens).toBe(808);
  });

  it('settles five nested calls once, inside the hold (R3-F2)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    generateAtCap();

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );
    const prepareStep = capturedStreamConfig?.prepareStep;
    if (!prepareStep) throw new Error('the route passed no prepareStep');
    prepareStep({ stepNumber: 0, messages: [{ role: 'user', content: 'hi' }], steps: [] });

    const results = await runFetchMaterial(5);
    expect(generateTextMock).toHaveBeenCalledTimes(5);
    expect(results.every((result) => result.content === 'generated material')).toBe(true);
    const caps = generateTextMock.mock.calls.map(([options]) =>
      isRecord(options) && typeof options.maxOutputTokens === 'number'
        ? options.maxOutputTokens
        : 0,
    );
    expect(caps.at(-1)).toBeLessThanOrEqual(NESTED_OUTPUT_CEILING);

    const budget = capturedBudget();
    expect(budget.nested.input).toBe(8_000);
    expect(trackTokenUsageMock).not.toHaveBeenCalled();

    await capturedOnFinish!({
      steps: [],
      totalUsage: { inputTokens: 1_000, outputTokens: 500 },
      finishReason: 'stop',
    });

    expect(settleAiBudgetMock).toHaveBeenCalledOnce();
    const call = settleAiBudgetMock.mock.calls[0];
    expect(call?.[0]).toBe('user-1');
    expect(call?.[1]).toBe('res-1');
    expect(call?.[2]).toBe(1_000 + budget.nested.input);
    expect(call?.[3]).toBe(500 + budget.nested.output);
    expect(Number(call?.[2]) + Number(call?.[3])).toBeLessThanOrEqual(REQUEST_TOKEN_CAP);
  });

  it('skips a nested call the hold cannot pay for (R3-F2)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    reserveAiBudgetMock.mockResolvedValue({ reservationId: 'res-1', reserved: 12_000 });
    generateAtCap();

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );
    const prepareStep = capturedStreamConfig?.prepareStep;
    if (!prepareStep) throw new Error('the route passed no prepareStep');
    prepareStep({ stepNumber: 0, messages: [{ role: 'user', content: 'hi' }], steps: [] });

    const results = await runFetchMaterial(5);

    // The first call takes what is left; calls 2–5 return the note, no model.
    expect(generateTextMock).toHaveBeenCalledOnce();
    expect(results[0]?.content).toBe('generated material');
    expect(results.slice(1).every((result) => result.content === NESTED_SKIPPED_NOTE)).toBe(true);
  });

  it('counts the nested spend in the step guard and the stop condition (R3-F2)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    generateAtCap();

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );
    const prepareStep = capturedStreamConfig?.prepareStep;
    if (!prepareStep) throw new Error('the route passed no prepareStep');
    const budgetCondition = capturedStreamConfig?.stopWhen?.[0];
    if (!budgetCondition) throw new Error('the route passed no budget stop condition');

    prepareStep({ stepNumber: 0, messages: [{ role: 'user', content: 'hi' }], steps: [] });
    const stepMessages = [{ role: 'user', content: 'a'.repeat(60_000) }];
    const steps = [{ usage: { inputTokens: 1_000, outputTokens: 500 } }];
    const allowanceBefore = prepareStep({
      stepNumber: 1,
      messages: stepMessages,
      steps,
    })?.maxOutputTokens;
    // 10 500 spent, 10 500 re-sent and the floor stay below the hold.
    const guardSteps = [{ usage: { inputTokens: 10_500, outputTokens: 4_000 } }];
    expect(budgetCondition({ steps: guardSteps })).toBe(false);

    await runFetchMaterial(1);

    const allowanceAfter = prepareStep({
      stepNumber: 1,
      messages: stepMessages,
      steps,
    })?.maxOutputTokens;
    expect(allowanceAfter).toBeLessThan(Number(allowanceBefore));
    expect(budgetCondition({ steps: guardSteps })).toBe(true);
  });

  it('charges the nested spend with the outer usage when no hold caps the request (R3-F2)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'campus', month: -1, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );
    await runFetchMaterial(1);

    await capturedOnFinish!({
      steps: [],
      totalUsage: { inputTokens: 3, outputTokens: 4 },
      finishReason: 'stop',
    });

    const budget = capturedBudget();
    expect(trackTokenUsageMock).toHaveBeenCalledExactlyOnceWith(
      mockCtx,
      3 + budget.nested.input,
      4 + budget.nested.output,
    );
    expect(settleAiBudgetMock).not.toHaveBeenCalled();
  });

  it('answers 429 and never calls the model when nothing can be reserved', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    reserveAiBudgetMock.mockResolvedValue(null);

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('answers 422 when the reserve refuses a prompt above the remaining budget (#1712 F3)', async () => {
    // The prompt fits the 32 768 cap, so the route's pre-check passes. The
    // licence has 5 000 left, below the 8 193 estimate plus the 256 floor, so
    // the reserve itself refuses and the answer is "too large", not "spent".
    getUsageMock.mockResolvedValue(
      usageInfo({ plan: 'hub', month: 100_000, used: 0, pool: { month: 100_000, used: 95_000 } }),
    );
    reserveAiBudgetMock.mockRejectedValue(new AppError('AI_REQUEST_TOO_LARGE'));

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(422);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('AI_REQUEST_TOO_LARGE');
    expect(res.headers.get('x-error-code')).toBe('AI_REQUEST_TOO_LARGE');
    expect(reserveAiBudgetMock).toHaveBeenCalledWith(mockCtx, 100_000, 8_193);
    // The refusal writes no hold and calls no model.
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(settleAiBudgetMock).not.toHaveBeenCalled();
  });

  it('clamps the output and adds the budget stop condition for a hold', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const req = jsonRequest({
      messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    });
    await POST(req);

    // A 32 768 hold minus the 8 192 reserve and the 1-token prompt is above the
    // 16 000 ceiling.
    expect(capturedStreamConfig?.maxOutputTokens).toBe(16_000);
    expect(capturedStreamConfig?.timeout).toEqual({ totalMs: 600_000 });
    expect(capturedStreamConfig?.abortSignal).toBe(req.signal);

    const stopWhen = capturedStreamConfig?.stopWhen ?? [];
    expect(stopWhen).toHaveLength(4);
    const budgetCondition = stopWhen.find(
      (condition) =>
        !condition({ steps: [] }) &&
        condition({
          steps: [{ usage: { inputTokens: 32_768, outputTokens: 0, toolCalls: [] } }],
        }),
    );
    expect(budgetCondition).toBeDefined();
  });

  it('re-estimates the next step, caps its output and withholds the tools (R6-B2)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    const prepareStep = capturedStreamConfig?.prepareStep;
    if (!prepareStep) throw new Error('the route passed no prepareStep');

    // Step 1 of the design's table: 8 692 spent, a 12 788-token re-sent prompt.
    const withheld = prepareStep({
      stepNumber: 1,
      messages: [{ role: 'user', content: 'a'.repeat(18_384) }],
      steps: [{ usage: { inputTokens: 4_000, outputTokens: 4_692 } }],
    });
    expect(withheld?.maxOutputTokens).toBe(11_288);
    expect(withheld?.activeTools).toEqual([]);
    expect(String(withheld?.instructions)).toContain('No more tools can run');

    // The first step of the same hold still allows a tool round trip.
    const first = prepareStep({
      stepNumber: 0,
      messages: [{ role: 'user', content: 'hi' }],
      steps: [],
    });
    expect(first?.maxOutputTokens).toBe(16_000);
    expect(first?.activeTools).toBeUndefined();
  });

  it('ends the loop before a step whose tool result the hold cannot pay for (R6-B2)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    const budgetCondition = capturedStreamConfig?.stopWhen?.[0];
    if (!budgetCondition) throw new Error('the route passed no budget stop condition');

    expect(
      budgetCondition({
        steps: [
          {
            usage: { inputTokens: 10_000, outputTokens: 10_000 },
            toolResults: [{ output: 'a'.repeat(32_768) }],
          },
        ],
      }),
    ).toBe(true);
    expect(
      budgetCondition({
        steps: [
          {
            usage: { inputTokens: 4_296, outputTokens: 4_296 },
            toolResults: [{ output: 'a'.repeat(40) }],
          },
        ],
      }),
    ).toBe(false);
    // The stop is observable: one warn line names the hold it could not pay.
    expect(
      warnMock.mock.calls.filter(([message]) => message.includes('loop stopped')),
    ).toHaveLength(1);
  });

  it('leaves the 30-step cap as the binding bound on a hold the loop cannot spend (R7-B1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    const stopWhen = capturedStreamConfig?.stopWhen ?? [];
    const step = { usage: { inputTokens: 50, outputTokens: 10 }, toolResults: [{ output: 'ok' }] };
    const at = (count: number) => ({ steps: Array.from({ length: count }, () => step) });

    // A full 32 768 hold pays for 30 small steps, so the budget backstop does
    // not fire and must not be what ends the loop.
    expect(stopWhen[0]!({ steps: at(30).steps })).toBe(false);
    expect(stopWhen.some((condition) => condition(at(29)))).toBe(false);
    // The step-count condition is the only one that returns true, at exactly 30.
    expect(stopWhen.filter((condition) => condition(at(30)))).toHaveLength(1);
  });

  it('finishes with the tools withheld as a normal stream and settles once (R6-B2)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    await capturedOnFinish!({
      steps: [{ usage: { inputTokens: 9_000, outputTokens: 1_000 } }],
      totalUsage: { inputTokens: 9_000, outputTokens: 1_000 },
      finishReason: 'stop',
      text: 'closing answer',
    });

    expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 9_000, 1_000]]);
  });

  it('skips the reserve and the clamp when both bounds are unlimited', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'campus', month: -1, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(reserveAiBudgetMock).not.toHaveBeenCalled();
    expect(capturedStreamConfig?.maxOutputTokens).toBeUndefined();
    expect(capturedStreamConfig?.stopWhen).toHaveLength(3);

    // With no hold the plain charge stays the only writer.
    expect(capturedOnFinish).toBeDefined();
    await capturedOnFinish!({
      steps: [],
      totalUsage: { inputTokens: 3, outputTokens: 4 },
      finishReason: 'stop',
    });
    expect(trackTokenUsageMock.mock.calls).toEqual([[mockCtx, 3, 4]]);
  });

  it('charges the whole hold when the stream aborts after delivering output (#1712 F1)', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    let rejectUsage!: (error: unknown) => void;
    usagePromise = new Promise((_resolve, reject) => {
      rejectUsage = reject;
    });

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    if (!capturedOnStepStart || !capturedOnChunk) {
      throw new Error('the route passed no step-start or chunk callback');
    }
    // The provider was reached and one delta arrived, then the client aborted:
    // this is the shape the SDK reports as a rejected `usage` with no `onFinish`.
    capturedOnStepStart({ stepNumber: 0, messages: [] });
    capturedOnChunk({ chunk: { type: 'text-delta', text: 'List 400 cities' } });
    rejectUsage(new Error('aborted'));

    await vi.waitFor(() => {
      // The whole 32 768-token hold, split as the prompt estimate (8 192 + 1)
      // and the rest. Reasoning tokens are billed without reaching the client,
      // so a character estimate would under-charge.
      expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 8_193, 24_575]]);
    });
    expect(trackTokenUsageMock).not.toHaveBeenCalled();
  });

  it('releases the hold with zero when the abort lands before the provider is reached', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    let rejectUsage!: (error: unknown) => void;
    usagePromise = new Promise((_resolve, reject) => {
      rejectUsage = reject;
    });
    const req = jsonRequest({
      messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    });
    Object.defineProperty(req, 'signal', { value: { aborted: true } });

    await POST(req);

    // No step ever started, so the provider was never billed for this request.
    rejectUsage(new Error('aborted'));

    await vi.waitFor(() => {
      expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 0, 0]]);
    });
  });

  it('charges the hold when the provider faults after a step with no delivered output', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    let rejectUsage!: (error: unknown) => void;
    usagePromise = new Promise((_resolve, reject) => {
      rejectUsage = reject;
    });

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    // The step started, so the provider was called and billed. No delta and no
    // abort, and the provider then fails: the stream reached the provider and
    // did not finish normally, so it owes its hold (#1712 F1).
    if (!capturedOnStepStart) throw new Error('the route passed no step-start callback');
    capturedOnStepStart({ stepNumber: 0, messages: [] });
    rejectUsage(new Error('provider fault'));

    await vi.waitFor(() => {
      expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 8_193, 24_575]]);
    });
  });

  it('charges the hold when the signal aborted after a finished step reported usage', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    let resolveUsage!: (value: { inputTokens: number; outputTokens: number }) => void;
    usagePromise = new Promise((resolve) => {
      resolveUsage = resolve;
    });
    const req = jsonRequest({
      messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    });
    Object.defineProperty(req, 'signal', { value: { aborted: true } });

    await POST(req);

    // One step finished with counts, then the aborted request resolved `usage`.
    // `onFinish` never runs on an abort, so this path owes the hold.
    if (!capturedOnStepStart) throw new Error('the route passed no step-start callback');
    capturedOnStepStart({ stepNumber: 0, messages: [] });
    resolveUsage({ inputTokens: 5, outputTokens: 7 });

    await vi.waitFor(() => {
      expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 8_193, 24_575]]);
    });
  });

  it('settles the counts once when the usage promise resolves', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    usagePromise = Promise.resolve({ inputTokens: 5, outputTokens: 7 });

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    await vi.waitFor(() => {
      expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 5, 7]]);
    });

    // A later `onFinish` with the same hold must not charge a second time.
    await capturedOnFinish!({
      steps: [],
      totalUsage: { inputTokens: 5, outputTokens: 7 },
      finishReason: 'stop',
    });
    expect(settleAiBudgetMock).toHaveBeenCalledOnce();
  });

  it('charges the hold when a delivered stream finishes with no reported usage', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    // A normal finish with no counts after text reached the client is a
    // provider fault: the answer was delivered, so it is never free (#1712 F1).
    if (!capturedOnStepStart || !capturedOnChunk) {
      throw new Error('the route passed no step-start or chunk callback');
    }
    capturedOnStepStart({ stepNumber: 0, messages: [] });
    capturedOnChunk({ chunk: { type: 'text-delta', text: 'List 400 cities' } });
    await capturedOnFinish!({
      steps: [],
      finishReason: 'stop',
      text: 'List 400 cities',
    });

    expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 8_193, 24_575]]);
  });

  it('charges the hold when usage resolves with no counts after delivered output', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    let resolveUsage!: (value: { inputTokens?: number; outputTokens?: number }) => void;
    usagePromise = new Promise((resolve) => {
      resolveUsage = resolve;
    });

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    // The exit `onFinish` does not cover: no counts reported, but output was
    // delivered, so the usage handler must fail closed like `onFinish` does.
    if (!capturedOnStepStart || !capturedOnChunk) {
      throw new Error('the route passed no step-start or chunk callback');
    }
    capturedOnStepStart({ stepNumber: 0, messages: [] });
    capturedOnChunk({ chunk: { type: 'text-delta', text: 'partial answer' } });
    resolveUsage({});

    await vi.waitFor(() => {
      expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 8_193, 24_575]]);
    });
  });

  it('settles zero and rethrows when the stream throws before it starts', async () => {
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    streamTextMock.mockImplementationOnce(() => {
      throw new Error('no model');
    });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(500);
    expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 0, 0]]);
  });
});

describe('POST /api/v1/ai/chat — a step without token usage (#1213)', () => {
  const MESSAGE = 'POST /api/v1/ai/chat: a model step reported no token usage';
  const CONTENT = 'private-conversation-text';

  beforeEach(() => {
    vi.clearAllMocks();
    capturedOnStepFinish = undefined;
    capturedOnChunk = undefined;
    capturedOnStepStart = undefined;
    capturedStreamConfig = undefined;
    usagePromise = new Promise(() => {});
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null };
    requireEntitlementMock.mockResolvedValue(undefined);
    rateLimitCheckMock.mockReturnValue({ allowed: true });
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    reserveAiBudgetMock.mockResolvedValue({ reservationId: 'res-1', reserved: 32_768 });
    settleAiBudgetMock.mockResolvedValue({
      inputTotal: 0,
      outputTotal: 0,
      reserved: 32_768,
      overrun: 0,
    });
  });

  /** One finished step that carries conversation text everywhere a step can hold it. */
  async function finishStep(usage: Record<string, number | undefined>, messageId = 'chat-1') {
    await POST(
      jsonRequest({
        messages: [{ id: messageId, role: 'user', parts: [{ type: 'text', text: CONTENT }] }],
      }),
    );
    if (!capturedOnStepFinish) throw new Error('the route passed no onStepFinish');
    capturedOnStepFinish({
      stepNumber: 2,
      finishReason: 'tool-calls',
      usage,
      text: CONTENT,
      reasoningText: CONTENT,
      toolCalls: [{ toolName: 'ask_user', input: { question: CONTENT } }],
    });
  }

  it('warns when a step reports neither token count', async () => {
    await finishStep({ inputTokens: undefined, outputTokens: undefined });

    expect(warnMock.mock.calls).toEqual([
      [
        MESSAGE,
        {
          conversationId: 'chat-1',
          provider: providerName,
          stepNumber: 2,
          finishReason: 'tool-calls',
        },
      ],
    ]);
  });

  it.each([
    { inputTokens: 12, outputTokens: undefined },
    { inputTokens: undefined, outputTokens: 7 },
  ])('warns when one token count is missing: %o', async (usage) => {
    await finishStep(usage);

    expect(warnMock).toHaveBeenCalledOnce();
  });

  it('does not warn when a step reports both counts', async () => {
    await finishStep({ inputTokens: 12, outputTokens: 7 });

    expect(warnMock).not.toHaveBeenCalled();
  });

  it('does not warn when the provider reports zero tokens', async () => {
    await finishStep({ inputTokens: 0, outputTokens: 0 });

    expect(warnMock).not.toHaveBeenCalled();
  });

  it('keeps conversation text out of the warning, also through the client message id', async () => {
    await finishStep({}, `${CONTENT} with spaces\nand a new line`);

    expect(warnMock).toHaveBeenCalledOnce();
    expect(JSON.stringify(warnMock.mock.calls)).not.toContain(CONTENT);
    expect(warnMock.mock.calls[0]?.[1]?.conversationId).toMatch(/^studiq-[0-9a-f]{8}$/);
  });
});

describe('POST /api/v1/ai/chat — staging BYOK', () => {
  const KEY = 'sk-byok-secret-value';
  const MESSAGE = 'chat message';
  const messages = [{ id: 'chat-1', role: 'user', parts: [{ type: 'text', text: MESSAGE }] }];

  function byokRequest(
    byokExtra: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ) {
    return jsonRequest({ messages, byok: { apiKey: KEY, ...byokExtra }, ...extra });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    capturedOnFinish = undefined;
    capturedOnStepFinish = undefined;
    capturedOnChunk = undefined;
    capturedOnStepStart = undefined;
    capturedStoreAtCallTime = undefined;
    capturedStreamOptions = undefined;
    capturedStreamConfig = undefined;
    usagePromise = new Promise(() => {});
    process.env.APP_ENV = 'staging';
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null, byokEnabled: true };
    requireEntitlementMock.mockResolvedValue(undefined);
    rateLimitCheckMock.mockReturnValue({ allowed: true });
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
    reserveAiBudgetMock.mockResolvedValue({ reservationId: 'res-1', reserved: 32_768 });
  });

  afterEach(() => {
    process.env.APP_ENV = 'test';
  });

  it('runs on the caller key without the entitlement, usage read, reservation or ledger write', async () => {
    const res = await POST(byokRequest());

    expect(res.status).toBe(200);
    expect(requireEntitlementMock).not.toHaveBeenCalled();
    expect(getUsageMock).not.toHaveBeenCalled();
    expect(reserveAiBudgetMock).not.toHaveBeenCalled();
    expect(settleAiBudgetMock).not.toHaveBeenCalled();

    expect(capturedStoreAtCallTime).toMatchObject({
      conversationId: 'chat-1',
      byok: { apiKey: KEY },
      budget: { reserved: null },
    });
    // The model is built from the key, not the process singleton.
    expect(capturedStreamConfig?.model).toBeDefined();
    expect(capturedStreamConfig?.model).not.toBe(chatModel);
  });

  it('writes no usage ledger row for a finished BYOK turn', async () => {
    await POST(byokRequest());
    if (!capturedOnFinish) throw new Error('the route passed no onFinish');

    await capturedOnFinish({
      totalUsage: { inputTokens: 5, outputTokens: 6, totalTokens: 11 },
      steps: [],
      text: '',
      finishReason: 'stop',
    });

    expect(trackTokenUsageMock).not.toHaveBeenCalled();
    expect(settleAiBudgetMock).not.toHaveBeenCalled();
  });

  it('ignores the key for an account without the flag and runs the paid path', async () => {
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null };

    await POST(byokRequest());

    expect(requireEntitlementMock).toHaveBeenCalledWith(mockCtx, 'ai.chat');
    expect(getUsageMock).toHaveBeenCalled();
    expect(capturedStoreAtCallTime).toMatchObject({ budget: { reserved: 32_768 } });
    expect(capturedStoreAtCallTime).not.toHaveProperty('byok');
    expect(capturedStreamConfig?.model).toBe(chatModel);
  });

  it('answers 403 for an unflagged staging account with a key and no entitlement', async () => {
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null };
    requireEntitlementMock.mockRejectedValue(new AppError('FORBIDDEN'));

    const res = await POST(byokRequest());

    expect(res.status).toBe(403);
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(getUsageMock).not.toHaveBeenCalled();
  });

  it('ignores the key outside staging and keeps the paid path', async () => {
    process.env.APP_ENV = 'production';
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null, byokEnabled: true };

    await POST(byokRequest());

    expect(requireEntitlementMock).toHaveBeenCalledWith(mockCtx, 'ai.chat');
    expect(getUsageMock).toHaveBeenCalled();
    expect(capturedStreamConfig?.model).toBe(chatModel);
  });

  it('falls back to the paid path when the key is malformed', async () => {
    await POST(jsonRequest({ messages, byok: { apiKey: 'bad\nkey' } }));

    expect(requireEntitlementMock).toHaveBeenCalledWith(mockCtx, 'ai.chat');
    expect(getUsageMock).toHaveBeenCalled();
    expect(capturedStoreAtCallTime).not.toHaveProperty('byok');
  });

  it('answers a rejected key with its own code, without the key in the response or traces', async () => {
    await POST(byokRequest());

    const text = capturedStreamOptions?.onError?.(providerError(401, `bad key ${KEY}`));

    expect(text).toBeDefined();
    expect(JSON.parse(text ?? '{}')).toEqual({ success: false, error: 'AI_KEY_REJECTED' });
    expect(text).not.toContain(KEY);
    expect(JSON.stringify(vi.mocked(enqueueTrace).mock.calls)).not.toContain(KEY);
  });

  it('keeps a non-auth provider fault generic', async () => {
    await POST(byokRequest());

    const text = capturedStreamOptions?.onError?.(providerError(500, 'upstream boom'));

    expect(JSON.parse(text ?? '{}')).toEqual({ success: false, error: 'INTERNAL_SERVER' });
  });

  it('redacts the request key even when the provider echoes it without a known prefix', async () => {
    const plainKey = 'provider-key-abc-123';
    await POST(jsonRequest({ messages, byok: { apiKey: plainKey } }));

    expect(typeof capturedStreamOptions?.onError).toBe('function');
    capturedStreamOptions?.onError?.(providerError(401, `bad ${plainKey}`));

    expect(JSON.stringify(vi.mocked(enqueueTrace).mock.calls)).not.toContain(plainKey);
  });

  it('traces the turn as BYOK with the provider and model, never the key', async () => {
    await POST(byokRequest());

    const start = vi
      .mocked(enqueueTrace)
      .mock.calls.find(([event]) => event.label === 'streamText start')?.[0];

    expect(start?.data).toMatchObject({ byok: true, provider: providerName });
    expect(JSON.stringify(vi.mocked(enqueueTrace).mock.calls)).not.toContain(KEY);
    expect(JSON.stringify(warnMock.mock.calls)).not.toContain(KEY);
  });

  it('labels a fault with a provider status as a provider error', async () => {
    await POST(byokRequest());

    capturedStreamOptions?.onError?.(providerError(401, 'rejected'));

    const trace = vi
      .mocked(enqueueTrace)
      .mock.calls.find(([event]) => event.label === 'provider error')?.[0];
    expect(trace?.data).toMatchObject({ byok: true, provider: providerName, status: 401 });
  });

  it('labels a statusless stream fault as a stream error', async () => {
    await POST(byokRequest());

    capturedStreamOptions?.onError?.(new Error('socket closed'));

    const trace = vi
      .mocked(enqueueTrace)
      .mock.calls.find(([event]) => event.label === 'stream error')?.[0];
    expect(trace?.data).toMatchObject({ byok: true, provider: providerName, status: undefined });
    expect(
      vi.mocked(enqueueTrace).mock.calls.some(([event]) => event.label === 'provider error'),
    ).toBe(false);
  });

  it('uses a caller-supplied endpoint, model and reasoning effort for the request', async () => {
    await POST(
      byokRequest({
        baseUrl: 'https://8.8.8.8/v1/chat/completions/',
        model: 'openai/gpt-4o-mini',
        reasoningEffort: 'high',
      }),
    );

    expect(capturedStoreAtCallTime).toMatchObject({
      byok: {
        apiKey: KEY,
        baseUrl: 'https://8.8.8.8/v1',
        model: 'openai/gpt-4o-mini',
        reasoningEffort: 'high',
      },
    });
    expect(capturedStreamConfig?.model).not.toBe(chatModel);
    expect(capturedStreamConfig?.model).toMatchObject({ modelId: 'openai/gpt-4o-mini' });
    expect(capturedStreamConfig?.providerOptions).toEqual({
      [providerName]: { reasoningEffort: 'high' },
    });
    expect(requireEntitlementMock).not.toHaveBeenCalled();
    expect(getUsageMock).not.toHaveBeenCalled();
  });

  it('sends no reasoning effort when the caller leaves it blank', async () => {
    await POST(byokRequest({ reasoningEffort: '  ' }));

    expect(capturedStreamConfig?.providerOptions).toBeUndefined();
  });

  it('traces the caller-supplied model name, never the key', async () => {
    await POST(byokRequest({ model: 'custom-model' }));

    const start = vi
      .mocked(enqueueTrace)
      .mock.calls.find(([event]) => event.label === 'streamText start')?.[0];

    expect(start?.data).toMatchObject({
      byok: true,
      provider: providerName,
      model: 'custom-model',
    });
    expect(JSON.stringify(vi.mocked(enqueueTrace).mock.calls)).not.toContain(KEY);
  });

  it.each([
    ['an http endpoint', { baseUrl: 'http://8.8.8.8/v1' }],
    ['a loopback endpoint', { baseUrl: 'https://127.0.0.1/v1' }],
    ['a private endpoint', { baseUrl: 'https://10.0.0.1/v1' }],
    ['a metadata endpoint', { baseUrl: 'https://169.254.169.254/latest' }],
    ['an endpoint with credentials', { baseUrl: 'https://user:pass@8.8.8.8/v1' }],
    ['an endpoint with a query', { baseUrl: 'https://8.8.8.8/v1?x=1' }],
    ['an endpoint with a fragment', { baseUrl: 'https://8.8.8.8/v1#frag' }],
    ['a malformed endpoint', { baseUrl: 'not a url' }],
    ['an endpoint with a control character', { baseUrl: 'https://8.8.8.8/v1\u0001' }],
    ['a non-string endpoint', { baseUrl: 42 }],
    ['a model with a space', { model: 'bad model' }],
    ['a model with a control character', { model: 'bad\nmodel' }],
    ['a non-string model', { model: 42 }],
    ['an unknown reasoning effort', { reasoningEffort: 'extreme' }],
    ['a non-string reasoning effort', { reasoningEffort: 42 }],
  ])('ignores %s and runs the paid path', async (_label, fields) => {
    await POST(byokRequest(fields));

    expect(requireEntitlementMock).toHaveBeenCalledWith(mockCtx, 'ai.chat');
    expect(getUsageMock).toHaveBeenCalled();
    expect(capturedStoreAtCallTime).not.toHaveProperty('byok');
    expect(capturedStreamConfig?.model).toBe(chatModel);
  });
});

describe('POST /api/v1/ai/chat — Agent Q read tools (#1998)', () => {
  const READ_TOOLS = [
    'list_decks',
    'get_deck',
    'list_topics',
    'list_flashcards',
    'get_flashcard',
    'list_question_banks',
    'list_questions',
    'get_question',
    'reveal_question',
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    capturedStreamConfig = undefined;
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null };
    requireEntitlementMock.mockResolvedValue(undefined);
    rateLimitCheckMock.mockReturnValue({ allowed: true });
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
  });

  it('registers all nine read tools on the chat tool set', async () => {
    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    const toolNames = Object.keys(capturedStreamConfig?.tools ?? {});
    for (const name of READ_TOOLS) expect(toolNames).toContain(name);
    expect(capturedStreamConfig?.activeTools).toBeUndefined();
  });

  it('excludes every read tool from a tutor session', async () => {
    await POST(
      jsonRequest({
        messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: '/tutor osmosis' }] }],
      }),
    );

    expect(capturedStreamConfig?.activeTools).toEqual(['ask_user', 'evaluate_quality']);
    for (const name of READ_TOOLS) {
      expect(capturedStreamConfig?.activeTools).not.toContain(name);
    }
  });
});

describe('POST /api/v1/ai/chat — Agent Q write tools (#1999)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedStreamConfig = undefined;
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null };
    requireEntitlementMock.mockResolvedValue(undefined);
    rateLimitCheckMock.mockReturnValue({ allowed: true });
    getUsageMock.mockResolvedValue(usageInfo({ plan: 'pro', month: 200000, used: 0 }));
  });

  it('registers all sixteen write tools with needsApproval true', async () => {
    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(WRITE_TOOL_NAMES).toHaveLength(16);
    for (const name of WRITE_TOOL_NAMES) {
      const tool = capturedStreamConfig?.tools?.[name];
      expect(isRecord(tool) && tool.needsApproval === true, name).toBe(true);
    }
  });

  it('excludes every write tool from a tutor session', async () => {
    await POST(
      jsonRequest({
        messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: '/tutor osmosis' }] }],
      }),
    );

    expect(capturedStreamConfig?.activeTools).toEqual(['ask_user', 'evaluate_quality']);
    for (const name of WRITE_TOOL_NAMES) {
      expect(capturedStreamConfig?.activeTools).not.toContain(name);
    }
  });

  it('traces only IDs, counts, operation and presence flags for topic writes', async () => {
    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );
    if (!capturedOnStepFinish) throw new Error('the route passed no onStepFinish');
    vi.mocked(enqueueTrace).mockClear();

    const topicName = 'SECRET TOPIC NAME';
    const front = 'SECRET FRONT CONTENT';
    const back = 'SECRET BACK CONTENT';
    capturedOnStepFinish({
      stepNumber: 1,
      finishReason: 'tool-calls',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      toolCalls: [
        { toolName: 'create_topic', input: { name: topicName } },
        {
          toolName: 'update_flashcard_topics',
          input: {
            flashcardIds: ['card-1', 'card-2'],
            topicIds: ['topic-1', 'topic-2'],
            operation: 'add',
          },
        },
        {
          toolName: 'update_flashcard',
          input: { flashcardId: 'card-1', front, topicIds: ['topic-1'] },
        },
        {
          toolName: 'add_flashcards',
          input: {
            deckId: 'deck-1',
            cards: [{ front, back }],
            topicIds: ['topic-1', 'topic-2', 'topic-3'],
          },
        },
      ],
    });

    const traced = JSON.stringify(vi.mocked(enqueueTrace).mock.calls);
    expect(traced).not.toContain(topicName);
    expect(traced).not.toContain(front);
    expect(traced).not.toContain(back);
    const inputs = vi
      .mocked(enqueueTrace)
      .mock.calls.filter(([event]) => event.eventType === 'tool_call')
      .map(([event]) => JSON.parse(String(event.data.toolInput)) as unknown);
    expect(inputs).toEqual([
      { hasName: true },
      { count: 2, topicCount: 2, operation: 'add', hasTopicIds: true },
      { flashcardId: 'card-1', hasFront: true, hasTopicIds: true },
      { deckId: 'deck-1', count: 1, hasTopicIds: true },
    ]);
  });

  it('redacts card text, deck names and deck descriptions from the step trace tool input', async () => {
    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );
    if (!capturedOnStepFinish) throw new Error('the route passed no onStepFinish');
    vi.mocked(enqueueTrace).mockClear();

    const front = 'SECRET FRONT CONTENT';
    const back = 'SECRET BACK CONTENT';
    const description = 'SECRET DECK DESCRIPTION';
    const name = 'SECRET DECK NAME';
    capturedOnStepFinish({
      stepNumber: 1,
      finishReason: 'tool-calls',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      toolCalls: [
        { toolName: 'add_flashcards', input: { deckId: 'deck-1', cards: [{ front, back }] } },
        { toolName: 'update_flashcard', input: { flashcardId: 'card-1', front, back } },
        { toolName: 'update_deck', input: { deckId: 'deck-1', name, description } },
        { toolName: 'create_deck', input: { name, description } },
      ],
    });

    const traced = JSON.stringify(vi.mocked(enqueueTrace).mock.calls);
    expect(traced).not.toContain(front);
    expect(traced).not.toContain(back);
    expect(traced).not.toContain(description);
    expect(traced).not.toContain(name);
    const inputs = vi
      .mocked(enqueueTrace)
      .mock.calls.filter(([event]) => event.eventType === 'tool_call')
      .map(([event]) => JSON.parse(String(event.data.toolInput)) as unknown);
    expect(inputs).toEqual([
      { deckId: 'deck-1', count: 1 },
      { flashcardId: 'card-1', hasFront: true, hasBack: true },
      { deckId: 'deck-1', hasName: true, hasDescription: true },
      { hasName: true, hasDescription: true },
    ]);
  });

  it('redacts question text, answers and explanations from the step trace tool input', async () => {
    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );
    if (!capturedOnStepFinish) throw new Error('the route passed no onStepFinish');
    vi.mocked(enqueueTrace).mockClear();

    const questionContent = 'SECRET QUESTION CONTENT';
    const answerText = 'SECRET ANSWER TEXT';
    const explanation = 'SECRET EXPLANATION TEXT';
    const modelAnswer = 'SECRET MODEL ANSWER TEXT';
    const name = 'SECRET BANK NAME';
    const description = 'SECRET BANK DESCRIPTION';
    capturedOnStepFinish({
      stepNumber: 1,
      finishReason: 'tool-calls',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      toolCalls: [
        { toolName: 'create_question_bank', input: { name, description } },
        { toolName: 'update_question_bank', input: { bankId: 'bank-1', name, description } },
        { toolName: 'delete_question_bank', input: { bankId: 'bank-1' } },
        {
          toolName: 'add_questions',
          input: {
            bankId: 'bank-1',
            questions: [
              { type: 'open', content: questionContent, modelAnswer, answers: [] },
              { type: 'open', content: questionContent, modelAnswer, answers: [] },
            ],
          },
        },
        {
          toolName: 'update_question',
          input: {
            questionId: 'question-1',
            type: 'open',
            content: questionContent,
            answers: [{ content: answerText, isCorrect: true }],
            explanation,
            modelAnswer,
          },
        },
        { toolName: 'move_question', input: { questionId: 'question-1', targetBankId: 'bank-2' } },
        { toolName: 'delete_questions', input: { questionIds: ['question-1', 'question-2'] } },
      ],
    });

    const traced = JSON.stringify(vi.mocked(enqueueTrace).mock.calls);
    expect(traced).not.toContain(questionContent);
    expect(traced).not.toContain(answerText);
    expect(traced).not.toContain(explanation);
    expect(traced).not.toContain(modelAnswer);
    expect(traced).not.toContain(name);
    expect(traced).not.toContain(description);
    const inputs = vi
      .mocked(enqueueTrace)
      .mock.calls.filter(([event]) => event.eventType === 'tool_call')
      .map(([event]) => JSON.parse(String(event.data.toolInput)) as unknown);
    expect(inputs).toEqual([
      { hasName: true, hasDescription: true },
      { bankId: 'bank-1', hasName: true, hasDescription: true },
      { bankId: 'bank-1' },
      { bankId: 'bank-1', count: 2 },
      {
        questionId: 'question-1',
        answerCount: 1,
        hasType: true,
        hasContent: true,
        hasAnswers: true,
        hasExplanation: true,
        hasModelAnswer: true,
      },
      { questionId: 'question-1', targetBankId: 'bank-2' },
      { count: 2 },
    ]);
  });
});
