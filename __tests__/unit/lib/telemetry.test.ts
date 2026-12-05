import { logs, SeverityNumber } from '@opentelemetry/api';
import {
  LoggerProvider,
  type LogRecordProcessor,
  type ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs';
import { FlushWithinInvocationLogProcessor } from '@/lib/telemetry';
import { afterEach, describe, expect, it, vi } from 'vitest';

const VERCEL_REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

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

function emit(body: string): void {
  logs.getLogger('telemetry-test').emit({ body, severityNumber: SeverityNumber.INFO });
}

function installRequestContext(): ReturnType<typeof vi.fn<(promise: Promise<unknown>) => void>> {
  const waitUntil = vi.fn((_promise: Promise<unknown>) => {});
  Reflect.set(globalThis, VERCEL_REQUEST_CONTEXT, { get: () => ({ waitUntil }) });
  return waitUntil;
}

function installProvider(inner: RecordingProcessor): void {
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

  it('leaves the batch timer in charge outside serverless', () => {
    const inner = new RecordingProcessor();
    installProvider(inner);

    emit('question.saved');

    expect(inner.bodies).toEqual(['question.saved']);
    expect(inner.flush).not.toHaveBeenCalled();
  });
});
