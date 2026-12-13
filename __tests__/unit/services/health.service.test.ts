import { HealthService } from '@studiq/server/services/health.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

describe('HealthService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: HealthService;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
    service = new HealthService(() => Promise.resolve(mock));
  });

  function answerProbe(error: { code: string } | null) {
    mock.from.mockReturnValue({
      select: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue({ error }),
      }),
    });
  }

  describe('checkHealth', () => {
    it('returns healthy when supabase is up', async () => {
      mock.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue({ error: { code: 'PGRST205' } }),
        }),
      });

      const result = await service.checkHealth();

      expect(result.status).toBe('healthy');
      expect(result.services.supabase).toBe('up');
    });

    it('returns unhealthy when supabase is down', async () => {
      mock.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue({ error: { code: 'OTHER_ERROR' } }),
        }),
      });

      const result = await service.checkHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.services.supabase).toBe('down');
    });

    it('returns healthy when supabase query succeeds', async () => {
      mock.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue({ error: null }),
        }),
      });

      const result = await service.checkHealth();

      expect(result.status).toBe('healthy');
      expect(result.services.supabase).toBe('up');
    });

    it('includes timestamp and uptime', async () => {
      mock.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue({ error: { code: 'PGRST205' } }),
        }),
      });

      const result = await service.checkHealth();

      expect(result.timestamp).toBeDefined();
      expect(result.uptime).toBeDefined();
      expect(result.environment).toBeDefined();
      expect(result.responseTime).toBeDefined();
    });
  });

  describe('probe cache', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('probes the database once for two calls inside the 30 s window', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'));
      const clientFactory = vi.fn().mockResolvedValue(mock);
      const cached = new HealthService(clientFactory);
      answerProbe({ code: 'PGRST205' });

      const first = await cached.checkHealth();
      vi.advanceTimersByTime(10_000);
      const second = await cached.checkHealth();

      expect(clientFactory).toHaveBeenCalledTimes(1);
      expect(first.status).toBe('healthy');
      expect(second.status).toBe('healthy');
      expect(second.timestamp).not.toBe(first.timestamp);
    });

    it('probes again after 30 s, so a cached "down" cannot hide a recovery', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'));
      const clientFactory = vi.fn().mockResolvedValue(mock);
      const cached = new HealthService(clientFactory);

      answerProbe({ code: 'OTHER_ERROR' });
      expect((await cached.checkHealth()).status).toBe('unhealthy');

      answerProbe({ code: 'PGRST205' });
      vi.advanceTimersByTime(30_001);
      expect((await cached.checkHealth()).status).toBe('healthy');

      expect(clientFactory).toHaveBeenCalledTimes(2);
    });
  });
});
