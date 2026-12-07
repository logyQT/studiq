# ADR-0018: One canonical telemetry setup

**Status:** Accepted (2026-12-05).
**Date:** 2026-12-05
**Related:** [ADR-0011](0011-env-cli.md) (the env tool that exports the local
contract), [observability-debugging.md](../observability-debugging.md),
[deployment.md](../deployment.md#observability)

---

## Context

`apps/web/src/instrumentation.ts` used to start `NodeSDK` directly with a batch
trace exporter, a batch log processor and a periodic metric reader. That design
fits a long-lived Node process. Staging runs on Vercel serverless, where it loses
telemetry:

- the instance freezes after the response, so a batch processor never runs its
  timer and the buffered traces and logs are lost;
- the metric reader keeps counters in one instance, so a set of instances
  reports separate and wrong totals;
- the code that decides what to export must not fork into a "local" path and a
  "cloud" path, because then staging is never tested by local runs.

The operator wants one setup for development, staging and production. Only
configuration may change: the OTLP endpoint, the authorisation header and the
service name.

## Decision

1. **One registration path.** `apps/web/src/lib/telemetry.ts` owns registration.
   `apps/web/src/instrumentation.ts` calls `registerTelemetry()` after the mail
   and payment boot checks. No other module starts an OTel provider.
2. **The destination is configuration.** Traces, logs and metrics read
   `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS`. The code never
   branches on the destination. `OTEL_SERVICE_NAME` names the service, and
   `APP_ENV` becomes `deployment.environment.name`.
3. **Traces use `@vercel/otel`.** `registerOTel()` reads the same environment
   variables, exports OTLP/HTTP, and flushes the root span through `waitUntil` on
   Vercel. A long-lived server keeps the batch timer.
4. **Logs keep the app's own provider.** `telemetry.ts` registers a
   `LoggerProvider` with a `BatchLogRecordProcessor`, wrapped by
   `FlushWithinInvocationLogProcessor`. The wrapper calls `inner.onEmit` and then
   calls `waitUntil(forceFlush)` when a Vercel request context exists. It does
   not move logs into `registerOTel({ logRecordProcessors })`: `log.ts` emits
   through the `@opentelemetry/api` registry, and that move needs proof that the
   records reach the provider `@vercel/otel` bundles.
5. **No app metrics on serverless.** When `VERCEL_ENV` is set, the code
   registers no meter provider. A cold start resets a per-instance counter, so
   the value is not a total. A long-lived server keeps the periodic reader at
   15 s. Do not enable the reader on Vercel to "complete" the setup.
6. **Instrumentation follows the runtime.** On Vercel the platform instruments
   inbound HTTP, so the app keeps only fetch spans. Locally the full Node
   auto-instrumentation set keeps DB and HTTP client spans.
7. **`VERCEL_ENV` is ambient.** `scripts/check-env-inventory.ts` allows it for
   `telemetry.ts` only. Vercel sets it in every function; it is the platform's
   execution environment, not app configuration.

## Consequences

- A local production server and staging run the same code. Only env values
  differ, so a local trace is evidence for the staging path.
- Staging keeps traces and logs. App metrics do not arrive from Vercel; platform
  metrics and synthetic checks are a later slice.
- `@vercel/otel` owns the trace exporter, so the protocol follows its default
  (`http/protobuf`). `OTEL_EXPORTER_OTLP_PROTOCOL` still overrides it.
- `@vercel/otel` always sets `cloud.provider=vercel`, including on the local
  server. It is a known cosmetic attribute from the wrapper, not a statement
  that the local run is on Vercel. Do not replace it with a fake value.
- The managed backend needs a secret. `OTEL_EXPORTER_OTLP_HEADERS` is marked
  sensitive and optional in `.env.schema`; the value lives in the host's secret
  store.
- The log flush costs one serialised flush chain per invocation: the first
  record starts a flush, and each later record waits for the previous flush and
  starts another. A request that logs many records pays for that chain. This is
  the price of not losing records after the response.

## Rollback

Revert the PR. `instrumentation.ts` then starts `NodeSDK` again, and the removed
`@opentelemetry/sdk-node` and trace exporter dependencies return with it. Local
telemetry keeps working; staging returns to the lost-batch behaviour this ADR
records.
