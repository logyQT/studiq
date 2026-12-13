import type { RequestContext } from '@studiq/authz';
import type { StudentInsights } from '@studiq/server/models/student-insights.model';
import { StudentInsightsService } from '@studiq/server/services/student-insights.service';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

function createContext(userId: string): RequestContext {
  return {
    traceId: 'test-trace',
    userId,
    accountType: 'student',
    orgRoleId: null,
    activeOrgId: null,
    url: '/api/v1/stats/student/insights',
    method: 'GET',
    groupIds: [],
    permissionScopes: {},
  };
}

function payload(days: number): StudentInsights {
  return {
    days,
    studyTime: {
      totalMs: 60_000,
      activeDays: 1,
      avgMsPerActiveDay: 60_000,
      byDay: [],
      byWeekday: [],
    },
    mastery: [],
    retention: [],
  };
}

describe('StudentInsightsService read cache', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the RPC once for two calls with the same user and window', async () => {
    const mock = mockSupabaseClient();
    const service = new StudentInsightsService(() => Promise.resolve(mock));
    const ctx = createContext('cache-hit-user');
    mock.rpc.mockResolvedValue({ data: payload(30), error: null });

    const first = await service.getInsights(ctx, 30);
    const second = await service.getInsights(ctx, 30);

    expect(first).toEqual({ success: true, data: payload(30) });
    expect(second).toEqual({ success: true, data: payload(30) });
    expect(mock.rpc).toHaveBeenCalledTimes(1);
  });

  it('keys the cache by user, so another caller reads the RPC again', async () => {
    const mock = mockSupabaseClient();
    const service = new StudentInsightsService(() => Promise.resolve(mock));
    mock.rpc.mockResolvedValue({ data: payload(30), error: null });

    await service.getInsights(createContext('cache-user-a'), 30);
    await service.getInsights(createContext('cache-user-b'), 30);

    expect(mock.rpc).toHaveBeenCalledTimes(2);
  });

  it('keys the cache by window, so another window reads the RPC again', async () => {
    const mock = mockSupabaseClient();
    const service = new StudentInsightsService(() => Promise.resolve(mock));
    const ctx = createContext('cache-window-user');
    mock.rpc.mockResolvedValue({ data: payload(7), error: null });

    await service.getInsights(ctx, 7);
    await service.getInsights(ctx, 90);

    expect(mock.rpc).toHaveBeenCalledTimes(2);
  });

  it('reads the RPC again after the 60 s TTL expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'));
    const mock = mockSupabaseClient();
    const service = new StudentInsightsService(() => Promise.resolve(mock));
    const ctx = createContext('cache-expiry-user');
    mock.rpc.mockResolvedValue({ data: payload(30), error: null });

    await service.getInsights(ctx, 30);
    vi.advanceTimersByTime(30_000);
    await service.getInsights(ctx, 30);
    expect(mock.rpc).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(30_001);
    await service.getInsights(ctx, 30);
    expect(mock.rpc).toHaveBeenCalledTimes(2);
  });

  it('does not cache a database error, so the next call retries', async () => {
    const mock = mockSupabaseClient();
    const service = new StudentInsightsService(() => Promise.resolve(mock));
    const ctx = createContext('cache-error-user');
    mock.rpc.mockResolvedValue({ data: null, error: { code: '08006', message: 'connection' } });

    const first = await service.getInsights(ctx, 30);
    const second = await service.getInsights(ctx, 30);

    expect(first).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(second).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(mock.rpc).toHaveBeenCalledTimes(2);
  });
});
