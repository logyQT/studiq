import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { normalizeHttpSpanName } from '@/lib/span-names';

/**
 * The SDK span implements `updateName`, but the `Span` type is the API
 * interface, which does not declare it — hence the optional method.
 */
interface SpanNameSource {
  readonly name: string;
  updateName?(name: string): unknown;
}

/** Renames instrumentation spans from the full request URL to the route. */
export class HttpSpanNameProcessor implements SpanProcessor {
  onStart(span: SpanNameSource): void {
    const name = normalizeHttpSpanName(span.name);
    if (name !== span.name) span.updateName?.(name);
  }

  onEnd(_span: ReadableSpan): void {}

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
