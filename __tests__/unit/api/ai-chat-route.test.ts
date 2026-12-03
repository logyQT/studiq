import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AppError } from '@studiq/server/lib/errors';
import { isRecord, readNumber, readString } from '@studiq/server/lib/record';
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
  AI_TOKENS_LIMIT_KEY: 'max_ai_tokens_per_day',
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

let capturedOnFinish: ((result: unknown) => Promise<void> | void) | undefined;
let capturedOnStepFinish: ((step: unknown) => void) | undefined;
let capturedStoreAtCallTime: unknown;
let capturedStreamOptions: unknown;
let capturedStreamConfig:
  | {
      maxOutputTokens?: number;
      stopWhen?: Array<(options: { steps: unknown[] }) => boolean>;
      timeout?: unknown;
      abortSignal?: unknown;
    }
  | undefined;
/** The next stream's `usage` promise. A never-settling default keeps a test isolated. */
let usagePromise: Promise<{ inputTokens?: number; outputTokens?: number }> = new Promise(() => {});
interface CapturedCallbacks {
  onFinish?: (result: unknown) => Promise<void> | void;
  onStepFinish?: (step: unknown) => void;
}

const streamTextMock = vi.fn((config: CapturedCallbacks) => {
  capturedOnFinish = config.onFinish;
  capturedOnStepFinish = config.onStepFinish;
  capturedStoreAtCallTime = conversationStorage.getStore();
  capturedStreamConfig = config;
  return {
    usage: usagePromise,
    toUIMessageStreamResponse: (options?: unknown) => {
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
      const record = isRecord(error) ? error : {};
      const status = readNumber(record, 'statusCode') ?? 500;
      const code = readString(record, 'code') ?? 'INTERNAL_SERVER';
      return new Response(JSON.stringify({ success: false, error: code }), { status });
    }
  },
}));

import { providerName } from '@studiq/server/ai/model';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { POST } from '@/app/(backend)/api/v1/ai/chat/route';

function jsonRequest(body: unknown) {
  return new NextRequest('http://localhost/api/v1/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/v1/ai/chat — token budget enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedOnFinish = undefined;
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
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(capturedStoreAtCallTime).toEqual({
      conversationId: '1',
      requestContext: mockCtx,
    });
    expect(conversationStorage.getStore()).toBeUndefined();
  });

  it('blocks with 429 before calling the model when usage is at the limit', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 0, plan: 'free', resetsAt: '' });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('blocks when usage has already reached a positive limit', async () => {
    getUsageMock.mockResolvedValue({ current: 200000, limit: 200000, plan: 'pro', resetsAt: '' });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('allows the request through when usage is below the limit', async () => {
    getUsageMock.mockResolvedValue({ current: 100, limit: 200000, plan: 'pro', resetsAt: '' });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
  });

  it('blocks when the seat pool is at its daily limit and the member is under their own', async () => {
    // The #1650 rotation: the member's row is empty (a newly assigned seat), but
    // the licence already spent its allowance on the member before them.
    getUsageMock.mockResolvedValue({
      current: 0,
      limit: 100000,
      plan: 'hub',
      resetsAt: '',
      pool: { poolId: 'pool-1', used: 100000, dailyLimit: 100000 },
    });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('allows a member whose seat pool is under its daily limit', async () => {
    getUsageMock.mockResolvedValue({
      current: 0,
      limit: 100000,
      plan: 'hub',
      resetsAt: '',
      pool: { poolId: 'pool-1', used: 60_000, dailyLimit: 100000 },
    });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
  });

  it('never blocks on an unlimited seat pool (-1)', async () => {
    getUsageMock.mockResolvedValue({
      current: 0,
      limit: 100000,
      plan: 'campus',
      resetsAt: '',
      pool: { poolId: 'pool-1', used: 9_999_999, dailyLimit: -1 },
    });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
  });

  it('never sends the model reasoning to the client', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(capturedStreamOptions).toEqual({ sendReasoning: false });
  });

  it('never checks usage against the model for unlimited plans (-1)', async () => {
    getUsageMock.mockResolvedValue({ current: 999999, limit: -1, plan: 'free', resetsAt: '' });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledOnce();
  });

  it('settles the reservation once when the stream finishes', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });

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
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });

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
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    await expect(
      capturedOnFinish!({ steps: [], finishReason: 'stop', text: 'ok' }),
    ).resolves.toBeUndefined();
    expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 0, 0]]);
  });

  it('swallows a failing settle so the finished stream is not broken', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });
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
    getUsageMock.mockResolvedValue({
      current: 10,
      limit: 200000,
      plan: 'hub',
      resetsAt: '',
      pool: { poolId: 'pool-1', used: 60_000, dailyLimit: 100_000 },
    });

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(200);
    expect(reserveAiBudgetMock.mock.calls).toEqual([[mockCtx, 200000]]);
  });

  it('answers 429 and never calls the model when nothing can be reserved', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });
    reserveAiBudgetMock.mockResolvedValue(null);

    const res = await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    expect(res.status).toBe(429);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('clamps the output and adds the budget stop condition for a hold', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });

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

  it('skips the reserve and the clamp when both bounds are unlimited', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: -1, plan: 'campus', resetsAt: '' });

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

  it('releases the hold with zero when the usage promise rejects (abort or disconnect)', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });
    usagePromise = Promise.reject(new Error('aborted'));

    await POST(
      jsonRequest({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    );

    await vi.waitFor(() => {
      expect(settleAiBudgetMock.mock.calls).toEqual([['user-1', 'res-1', 0, 0]]);
    });
    expect(trackTokenUsageMock).not.toHaveBeenCalled();
  });

  it('settles the counts once when the usage promise resolves', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });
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

  it('settles zero and rethrows when the stream throws before it starts', async () => {
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });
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
    capturedStreamConfig = undefined;
    usagePromise = new Promise(() => {});
    mockCtx = { userId: 'user-1', accountType: 'student', activeOrgId: null };
    requireEntitlementMock.mockResolvedValue(undefined);
    rateLimitCheckMock.mockReturnValue({ allowed: true });
    getUsageMock.mockResolvedValue({ current: 0, limit: 200000, plan: 'pro', resetsAt: '' });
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
