import { logs, metrics, type Context } from '@opentelemetry/api';
import type { LogRecordProcessor, ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import { markLogsPipelineActive } from '@studiq/server/lib/log';
import { HttpSpanNameProcessor } from '@/lib/http-span-name-processor';

/**
 * One telemetry setup for every environment. The destination is configuration
 * (`OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_HEADERS`), never a code
 * path: a local checkout points at the machine-wide collector, staging and
 * production point at the managed backend.
 *
 * Serverless needs two accommodations a long-lived Node process does not:
 * - traces flush per request through `@vercel/otel`, because a frozen instance
 *   never runs the batch processor's timer;
 * - app metrics are skipped, because counters reset on every cold start.
 */

const VERCEL_REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function activeWaitUntil(): ((promise: Promise<unknown>) => void) | undefined {
  const holder: unknown = Reflect.get(globalThis, VERCEL_REQUEST_CONTEXT);
  if (!isObject(holder)) return undefined;

  const get = holder.get;
  if (typeof get !== 'function') return undefined;

  const context: unknown = get.call(holder);
  if (!isObject(context)) return undefined;

  const waitUntil = context.waitUntil;
  if (typeof waitUntil !== 'function') return undefined;

  return (promise: Promise<unknown>) => {
    waitUntil.call(context, promise);
  };
}

/**
 * Wraps a batch log processor and flushes it inside the active serverless
 * invocation. Without the flush, records emitted after the response is sent
 * are still in the batch when the instance freezes and are lost.
 *
 * Outside Vercel there is no request context, so the batch timer exports on
 * its own schedule.
 */
export class FlushWithinInvocationLogProcessor implements LogRecordProcessor {
  private pendingFlush: Promise<void> = Promise.resolve();

  constructor(private readonly inner: LogRecordProcessor) {}

  onEmit(record: ReadWriteLogRecord, context?: Context): void {
    this.inner.onEmit(record, context);
    const waitUntil = activeWaitUntil();
    if (!waitUntil) return;

    // A batch processor returns at once when a flush is already running. Chain
    // each flush on the previous one, so a record emitted during an export gets
    // its own flush instead of waiting for a timer a frozen instance never runs.
    const flush = this.pendingFlush.then(() => this.inner.forceFlush());
    this.pendingFlush = flush.then(
      () => undefined,
      () => undefined,
    );
    waitUntil(flush);
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
}

export async function registerTelemetry(options: { serverless?: boolean } = {}): Promise<void> {
  if (process.env.OTEL_SDK_DISABLED === 'true') return;

  const { registerOTel } = await import('@vercel/otel');
  const { defaultResource, resourceFromAttributes } = await import('@opentelemetry/resources');
  const { ATTR_DEPLOYMENT_ENVIRONMENT_NAME, ATTR_SERVICE_NAME } =
    await import('@opentelemetry/semantic-conventions');
  const { resolveAppEnv } = await import('@studiq/server/lib/app-env');
  const { OTLPLogExporter } = await import('@opentelemetry/exporter-logs-otlp-http');
  const { BatchLogRecordProcessor, LoggerProvider } = await import('@opentelemetry/sdk-logs');

  const serverless = options.serverless ?? Boolean(process.env.VERCEL_ENV);
  const serviceName = process.env.OTEL_SERVICE_NAME ?? 'studiq';
  const environment = resolveAppEnv();
  const resource = defaultResource().merge(
    resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: environment,
    }),
  );

  const { getNodeAutoInstrumentations } = await import('@opentelemetry/auto-instrumentations-node');

  registerOTel({
    serviceName,
    // VERCEL_ENV names the deployment type (production/preview), which is not
    // the app posture: staging deploys as "production". The app posture wins.
    attributes: { [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: environment },
    // On Vercel the platform instruments inbound HTTP; only fetch spans add
    // information. Locally the full Node set keeps DB and HTTP clients traced.
    instrumentations: serverless ? ['fetch'] : getNodeAutoInstrumentations(),
    // "auto" keeps the default exporter: a custom list replaces it.
    spanProcessors: ['auto', new HttpSpanNameProcessor()],
  });

  const logProvider = new LoggerProvider({
    resource,
    processors: [
      new FlushWithinInvocationLogProcessor(
        new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() }),
      ),
    ],
  });
  logs.setGlobalLoggerProvider(logProvider);

  if (!serverless) {
    const { MeterProvider, PeriodicExportingMetricReader } =
      await import('@opentelemetry/sdk-metrics');
    const { OTLPMetricExporter } = await import('@opentelemetry/exporter-metrics-otlp-http');
    metrics.setGlobalMeterProvider(
      new MeterProvider({
        resource,
        readers: [
          new PeriodicExportingMetricReader({
            exporter: new OTLPMetricExporter(),
            exportIntervalMillis: 15_000,
          }),
        ],
      }),
    );
  }

  markLogsPipelineActive();
}
