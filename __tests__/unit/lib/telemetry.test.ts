import { logs, metrics, SeverityNumber } from '@opentelemetry/api';
import {
  BatchLogRecordProcessor,
  InMemoryLogRecordExporter,
  LoggerProvider,
  type LogRecordProcessor,
  type ReadableLogRecord,
  type ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs';
import { FlushWithinInvocationLogProcessor, registerTelemetry } from '@/lib/telemetry';
import { HttpSpanNameProcessor } from '@/lib/http-span-name-processor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VERCEL_REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

const metricSdk = vi.hoisted(() => ({
  constructed: vi.fn(),
}));

type RegisterOtelOptions = { spanProcessors?: unknown[] };

const otelSdk = vi.hoisted(() => ({
  registerOTel: vi.fn<(options: RegisterOtelOptions) => void>(),
}));

vi.mock('@vercel/otel', () => ({ registerOTel: otelSdk.registerOTel }));

vi.mock('@opentelemetry/auto-instrumentations-node', () => ({
  getNodeAutoInstrumentations: vi.fn(() => []),
}));

vi.mock('@opentelemetry/sdk-metrics', () => ({
  MeterProvider: class {
    constructor(options: unknown) {
      metricSdk.constructed(options);
    }

    async shutdown(): Promise<void> {}
  },
  PeriodicExportingMetricReader: class {
    constructor(readonly options: unknown) {}
  },
}));

vi.mock('@opentelemetry/exporter-metrics-otlp-http', () => ({
  OTLPMetricExporter: class {
    async shutdown(): Promise<void> {}
  },
}));

class RecordingProcessor implements LogRecordProcessor {
  readonly bodies: unknown[] = [];
  readonly flush = vi.fn().mockResolvedValue(undefined);
  readonly shutdown = vi.fn().mockResolvedValue(undefined);

  onEmit(record: ReadWriteLogRecord): void {
    this.bodies.push(record.body);
  }

  async forceFlush(): Promise<void> {
    await this.flush();
  }
}

class SlowInMemoryLogRecordExporter extends InMemoryLogRecordExporter {
  export(
    records: ReadableLogRecord[],
    callback: Parameters<InMemoryLogRecordExporter['export']>[1],
  ): void {
    setTimeout(() => {
      super.export(records, callback);
    }, 60);
  }
}

function emit(body: string): void {
  logs.getLogger('telemetry-test').emit({ body, severityNumber: SeverityNumber.INFO });
}

function installRequestContext(): ReturnType<typeof vi.fn<(promise: Promise<unknown>) => void>> {
  const waitUntil = vi.fn((_promise: Promise<unknown>) => {});
  Reflect.set(globalThis, VERCEL_REQUEST_CONTEXT, { get: () => ({ waitUntil }) });
  return waitUntil;
}

function installProvider(inner: LogRecordProcessor): void {
  logs.setGlobalLoggerProvider(
    new LoggerProvider({ processors: [new FlushWithinInvocationLogProcessor(inner)] }),
  );
}

afterEach(() => {
  logs.disable();
  Reflect.deleteProperty(globalThis, VERCEL_REQUEST_CONTEXT);
});

describe('FlushWithinInvocationLogProcessor', () => {
  it('flushes the batch inside the active serverless invocation', async () => {
    const inner = new RecordingProcessor();
    installProvider(inner);
    const waitUntil = installRequestContext();

    emit('question.saved');

    expect(inner.bodies).toEqual(['question.saved']);
    expect(waitUntil).toHaveBeenCalledTimes(1);

    const flush = waitUntil.mock.calls[0]?.[0];
    expect(flush).toBeInstanceOf(Promise);
    await flush;

    expect(inner.flush).toHaveBeenCalledTimes(1);
  });

  it('flushes every record emitted while a flush is in flight', async () => {
    const exporter = new SlowInMemoryLogRecordExporter();
    const provider = new LoggerProvider({
      processors: [
        new FlushWithinInvocationLogProcessor(new BatchLogRecordProcessor({ exporter })),
      ],
    });
    logs.setGlobalLoggerProvider(provider);
    const waitUntil = installRequestContext();

    emit('record.one');
    emit('record.two');
    emit('record.three');

    await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));

    expect(exporter.getFinishedLogRecords().map((record) => record.body)).toEqual([
      'record.one',
      'record.two',
      'record.three',
    ]);
    await provider.shutdown();
  });

  it('leaves the batch timer in charge outside serverless', () => {
    const inner = new RecordingProcessor();
    installProvider(inner);

    emit('question.saved');

    expect(inner.bodies).toEqual(['question.saved']);
    expect(inner.flush).not.toHaveBeenCalled();
  });
});

describe('registerTelemetry', () => {
  beforeEach(() => {
    vi.stubEnv('OTEL_SDK_DISABLED', 'false');
    vi.stubEnv('VERCEL_ENV', '');
    metricSdk.constructed.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    logs.disable();
  });

  it('registers the span-name processor alongside the default processors', async () => {
    const setLoggerProvider = vi.spyOn(logs, 'setGlobalLoggerProvider').mockReturnValue(true);
    otelSdk.registerOTel.mockClear();

    await registerTelemetry({ serverless: true });

    const options = otelSdk.registerOTel.mock.calls[0]?.[0];
    expect(options?.spanProcessors).toEqual(
      expect.arrayContaining([expect.any(HttpSpanNameProcessor)]),
    );
    expect(options?.spanProcessors).toEqual(expect.arrayContaining(['auto']));

    setLoggerProvider.mockRestore();
  });

  it('registers the meter provider only for the local runtime', async () => {
    const setMeterProvider = vi.spyOn(metrics, 'setGlobalMeterProvider');
    const setLoggerProvider = vi.spyOn(logs, 'setGlobalLoggerProvider').mockReturnValue(true);

    await registerTelemetry({ serverless: false });
    expect(setMeterProvider).toHaveBeenCalledTimes(1);
    expect(metricSdk.constructed).toHaveBeenCalledTimes(1);

    await registerTelemetry({ serverless: true });
    expect(setMeterProvider).toHaveBeenCalledTimes(1);
    expect(metricSdk.constructed).toHaveBeenCalledTimes(1);

    setMeterProvider.mockRestore();
    setLoggerProvider.mockRestore();
  });

  it('reads the serverless runtime from VERCEL_ENV when no argument is given', async () => {
    const setMeterProvider = vi.spyOn(metrics, 'setGlobalMeterProvider');
    const setLoggerProvider = vi.spyOn(logs, 'setGlobalLoggerProvider').mockReturnValue(true);

    try {
      vi.stubEnv('VERCEL_ENV', 'production');
      await registerTelemetry();
      expect(setMeterProvider).not.toHaveBeenCalled();
      expect(metricSdk.constructed).not.toHaveBeenCalled();

      vi.stubEnv('VERCEL_ENV', undefined);
      await registerTelemetry();
      expect(setMeterProvider).toHaveBeenCalledTimes(1);
      expect(metricSdk.constructed).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      setMeterProvider.mockRestore();
      setLoggerProvider.mockRestore();
    }
  });
});
