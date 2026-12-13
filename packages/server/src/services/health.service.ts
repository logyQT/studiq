import { wrapService } from '@studiq/server/lib/observability';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createTtlCache } from '@studiq/server/lib/ttl-cache';
import type {
  AppStatus,
  HealthStatusResponse,
  ServiceStatus,
} from '@studiq/server/models/health.model';
import type {
  SupabaseClient,
  SupabaseClient as UntypedSupabaseClient,
} from '@supabase/supabase-js';
import { resolveAppEnv } from '../lib/app-env';
import type { Database } from '../types/database';

type HealthStatus = HealthStatusResponse;

const PROBE_TTL_MS = 30_000;

export class HealthService {
  private TIMEOUT_MS = 3000;

  /**
   * Per instance: the warm `healthService` singleton is the cache every request
   * shares, and a test that constructs its own service starts empty.
   */
  private supabaseStatus = createTtlCache<boolean>({ ttlMs: PROBE_TTL_MS, maxEntries: 1 });

  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async checkHealth(): Promise<HealthStatus> {
    const start = Date.now();

    const [supabase] = await Promise.all([this.withTimeout(this.checkSupabase(), this.TIMEOUT_MS)]);

    const services = {
      supabase: supabase ? 'up' : ('down' as ServiceStatus),
    };

    const status = this.calculateStatus(services);

    return {
      status,
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: resolveAppEnv(),
      services,
      responseTime: Date.now() - start,
    };
  }

  /**
   * The boolean is cached, never the timeout wrapper: a probe that outlives
   * `TIMEOUT_MS` still records its own answer when it lands, a cached "down"
   * expires after `PROBE_TTL_MS`, and a hung probe leaves the next call free to
   * start a new one instead of joining it.
   */
  private async checkSupabase(): Promise<boolean> {
    const cached = this.supabaseStatus.get('supabase');
    if (cached !== undefined) return cached;

    const up = await this.probeSupabase();
    this.supabaseStatus.set('supabase', up);
    return up;
  }

  private async probeSupabase(): Promise<boolean> {
    try {
      const supabase = await this.clientFactory();

      // Deliberately probes a table that does not exist: PGRST205 proves the
      // database answered. The generated `Database` type only knows real tables,
      // so this one query goes through the untyped client.
      const untyped: UntypedSupabaseClient = supabase;
      const { error } = await untyped.from('_health_check_').select('*').limit(1);

      if (error) {
        return error.code === 'PGRST205';
      }

      return true;
    } catch {
      return false;
    }
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));

    return Promise.race([promise, timeout]);
  }

  private calculateStatus(services: Record<string, ServiceStatus>): AppStatus {
    const values = Object.values(services);

    if (values.every((s) => s === 'up')) return 'healthy';
    if (values.every((s) => s === 'down')) return 'unhealthy';
    return 'degraded';
  }
}
export const healthService = wrapService(new HealthService(createClient), 'health.service');
