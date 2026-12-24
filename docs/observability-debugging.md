# Agent-Driven Live Debugging (Tempo + Loki + Prometheus)

This is the operational loop for going from "something failed in the browser"
to "here is the exact Postgres error and the log lines around it" without
guessing. It is driven end-to-end by the OpenCode agent through the
[`grafana/mcp-grafana`](https://github.com/grafana/mcp-grafana) MCP server.

**Tempo is the only trace backend.** Jaeger is gone; all trace queries use
Tempo / TraceQL.

## Start the stack (once per machine)

The observability stack is **machine-wide**, owned by the **primary checkout** —
not per checkout or worktree. On this VM the primary is `/workspaces/studiq`;
find it with `git worktree list` (first entry). Start it from there, never from a
worktree:

```bash
cd /workspaces/studiq
docker compose up -d
```

The Compose project name is fixed (`studiq-observability`) and the host ports are
fixed, so starting it from a worktree conflicts with or mutates the same stack.
Check health and get the exact start command with `bun run env:doctor`.

If `env:doctor` reports a stack that answers but serves nothing (every probe
answers `503`, so the label is `down` while the 7000-range host ports are still
held), an older observability Compose project is probably holding those ports.
A `partial (n/5)` label is not this case: right after `docker compose up -d` the
canonical stack answers `503` on Tempo and Loki for a few seconds while it
boots. Identify the foreign project with `docker compose ls`; if the name is
ambiguous, inspect the container publishing the port
(`docker ps --filter publish=7001`) and read its
`com.docker.compose.project` / `...project.working_dir` labels. Stop that
project **from its own directory**, before starting the canonical stack from the
primary checkout. `compose down` keeps named volumes unless you pass `-v`; do
not pass `-v` unless you mean to delete its data.

If the owning directory no longer exists, stop only the container holding the
port (`docker ps --filter publish=7001` → `docker stop <container>`), then start
the canonical stack. Never use an unscoped `docker rm` or `pkill`.

The primary checkout must contain `name: studiq-observability` in its
`docker-compose.yml`; if `env:doctor` says it predates the fixed project name,
update that checkout first.

| UI         | URL                                                   |
| ---------- | ----------------------------------------------------- |
| Grafana    | http://localhost:7001 (`admin` / `admin`, local-only) |
| Prometheus | http://localhost:7090                                 |
| Tempo API  | http://localhost:7200                                 |
| Loki       | http://localhost:7100                                 |
| OTLP       | http://localhost:7318                                 |

The Next.js app sends OTLP (traces + metrics + logs) to the collector on
`http://localhost:7318`. `env:ensure` sets that endpoint and a per-checkout
`OTEL_SERVICE_NAME` (`studiq-<branch>`) so one collector can tell worktrees apart;
an explicit value in `.env.local` wins. Make sure `OTEL_SDK_DISABLED` is **not**
`true` when you want telemetry. See the
[plan doc](./plans/archive/prometheus-metrics-monitoring.md).

## Staging and production

Staging and production send the same OTLP to Grafana Cloud (EU region). No
local stack takes part: the two application variables point at the Grafana Cloud
OTLP gateway, and `APP_ENV` sets the environment label.

| Signal                        | Staging label                                                    |
| ----------------------------- | ---------------------------------------------------------------- |
| `service.name`                | `studiq-staging` (set `OTEL_SERVICE_NAME` in the Vercel project) |
| `deployment.environment.name` | `staging` (from `APP_ENV=staging`)                               |

The trace resource carries `cloud.provider=vercel` on every runtime, including
the local server. `@vercel/otel` sets it; it is a known cosmetic attribute from
the wrapper, not a statement that the local run is on Vercel.

The Vercel project needs `OTEL_EXPORTER_OTLP_ENDPOINT`,
`OTEL_EXPORTER_OTLP_HEADERS` (the instance token, base64-encoded) and
`OTEL_SERVICE_NAME`. Keep the token in the host secret store. Never paste it into
a document or a shell log.

Query a deployed request that runs through `withAuth`. An unauthenticated
`GET /api/v1/flashcards` is a good probe: it returns `401`, carries the header
and emits a WARN log.

1. Read the `x-trace-id` response header. `withAuth` and `withPublicTracing`
   attach it; a route that uses neither, such as `/api/v1/health`, returns no
   header and emits no log.
2. In Grafana Cloud, open **Explore → Tempo** and run
   `{ resource.service.name = "studiq-staging" && resource."deployment.environment.name" = "staging" }`.
   Open the trace that matches the request.
3. Open **Explore → Loki** and run `{ service_name = "studiq-staging" } | trace_id = "<trace id>"`.
   The OTLP receiver stores `trace_id` as structured metadata, so the filter
   finds the matching log line without a full scan.

A serverless instance flushes the trace and the log batch inside each request.
If a request is missing, check these in order:

- The response header is present. Without it, the request failed before
  `withAuth` started a span (for example at the proxy or the platform).
- Grafana Cloud answers `401` on ingest. The authorisation header is wrong or
  missing.
- Traces arrive with no log line. The log batch did not flush: check that the
  runtime sets `VERCEL_ENV` and that the instance did not time out.
- No `studiq_*` app metric arrives. This is expected: a serverless runtime
  registers no meter provider, because per-instance counters reset on a cold
  start. Platform metrics and synthetic checks follow in a later slice.

## The Grafana MCP is ready to use

The MCP server is declared in [`opencode.jsonc`](../opencode.jsonc). Its
service-account token is **not** copied into a shell variable or an OpenCode
setting: `bun run env:observability` mints a Viewer token into

```text
~/.config/studiq/observability/grafana-mcp-token   (mode 0600)
```

and the config reads it with `{file:...}`. `env:ensure` runs the same
idempotent step, so a fresh checkout needs no per-worktree setup. There is no
rotation or TTL: a token that fails validation is replaced on the next
`env:ensure` / `env:observability ensure`, and the credential it supersedes is
revoked (`revokedTokenId`; a revoke that fails is reported as `revokeError`
while the new token stays valid).

```bash
bun run env:observability                 # read-only: URL, auth state, token age, mcp binary
bun run env:observability ensure          # mint only when missing or stale
bun run env:observability ensure --force  # re-mint a token that still validates
bun run env:doctor                        # includes the same auth line in JSON and text
```

The read-only `status` never mints: when `auth` says `no token` / `stale
token`, the remediation it prints is `bun run env:observability ensure`.

After a re-mint, restart the OpenCode service so the MCP process re-reads the file
(a config reload does not respawn an already-running MCP server):

```bash
opencode service restart
```

A session started after the mint needs neither step.

`GRAFANA_URL` defaults to `http://localhost:7001` and is what
`env:observability` / `env:doctor` reach; the agent MCP target is the URL in
`opencode.jsonc`. The token file is machine-wide, so pointing `GRAFANA_URL` at a
different Grafana also needs `opencode.jsonc` changed (the MCP keeps calling
`localhost:7001`) and a re-mint with
`bun run env:observability ensure --force` — otherwise the MCP gets 401 while
the CLI looks healthy. `ensure` also refuses to overwrite the shared token when
it was minted for a different URL unless you pass `--force`.

The admin credential used **only** for minting comes from
`GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD`. The default is `admin` / `admin`
and it is **local-only**: the stack publishes on `127.0.0.1` and it is only a
fresh `grafana_data` volume's first-boot password. `env:observability` reads the
names from the process environment, and `docker compose` interpolates the same
names from the shell that runs it. To override, run the start command **from the
primary checkout** (never a worktree) with the value exported, or point compose
at the repo's one values file:

```bash
cd /workspaces/studiq                                # the primary checkout (see above)
GRAFANA_ADMIN_PASSWORD='<pw>' docker compose up -d   # compose process environment
docker compose --env-file .env.local up -d           # .env.local, the only values file
```

Never create a root `.env` for this: `bun run lint` rejects that file, and root
`.env.local` is the only hand-edited values file. An existing `grafana_data`
volume keeps its first-boot password; reset it with
`docker compose exec grafana grafana cli admin reset-admin-password <pw>`.

The `mcp-grafana` binary must be on the OpenCode server's PATH.

The MCP starts with `--disable-admin --disable-write`: the debugging loop below
is read-only, and a Viewer token is enough for it.

> `GRAFANA_API_KEY` still works but is deprecated in favour of
> `GRAFANA_SERVICE_ACCOUNT_TOKEN`.

If you prefer Docker (no binary install; `--network host` is required so the
container reaches the host's Grafana):

```jsonc
"command": [
  "docker", "run", "-i", "--rm", "--network", "host",
  "-e", "GRAFANA_URL=http://localhost:7001",
  "-e", "GRAFANA_SERVICE_ACCOUNT_TOKEN",
  "grafana/mcp-grafana", "-t", "stdio"
]
```

with the token supplied by the same file, e.g.
`-e GRAFANA_SERVICE_ACCOUNT_TOKEN="$(cat ~/.config/studiq/observability/grafana-mcp-token)"`.

## If the stack or MCP is down

Do **not** substitute a local correlation id for a trace id, and do not file a
server-side root cause you could not observe. Run:

```bash
bun run env:doctor          # health, primary path, exact start command
bun run env:observability   # MCP auth state and token path
```

- **You own the primary checkout:** start the stack there
  (`cd <primary> && docker compose up -d`), wait for health, then run
  `bun run env:observability ensure`.
- **You do not own it** (a worktree/agent session): stop, report `BLOCKED/env`
  with both outputs, and ask the coordinator/operator to start it. Never start
  or stop a stack you do not own.
- An authenticated response with no `x-trace-id`, or empty Tempo/Loki while the
  app answers, is an environment fault, not a product bug. Do not invent an id
  to fill the gap.
- **Traces in Tempo but Loki empty:** check that the app posts `/v1/logs` to the
  collector, and that `packages/server/src/lib/log.ts` imports `logs` from
  `@opentelemetry/api` (the registry `telemetry.ts` registers), not `@opentelemetry/api-logs`.

## The loop

### 1. Reproduce in the browser

Drive the failing flow with the browser tools. The failing API call is in the
network log.

### 2. Read `x-trace-id` from the failed response

Every response from `withAuth` or `withPublicTracing` carries the header:

```
x-trace-id: 4f1c9c2a9f7d4a0e8b3c1d2e3f4a5b6c
```

Read it with `browser.network.get` on the failed request's response headers.
This value **is** the Tempo trace id — no lookups, no clock skew.

### 3. Query the trace in Tempo (via Grafana MCP)

Use the Grafana MCP Tempo tool (e.g. `grafana_query_tempo` / search by trace
id). You get the full span tree for that request:

- `METHOD /api/**` (root, from `withAuth`) — `http.status_code`, `duration.ms`
- `controller.*` / `service.*` spans (from `wrapService`) — `duration.ms`, `error.code`
- `db.error.*` attributes on the failing span — the raw Postgres
  `db.error.code` / `db.error.message` **before** it was collapsed into a
  generic `ERROR_BAD_REQUEST`

> This is the payoff for the span annotations in `supabase-errors.ts`: a QA 400
> from #142/#143 shows the underlying `23502` constraint message on the span
> instead of a bare `BAD_REQUEST`.

### 4. Pull the correlated Loki logs

From the trace, jump to its logs (Grafana's Tempo→Loki `tracesToLogsV2` uses
`trace_id`). Through the MCP, query Loki for
`{service_name="studiq-<branch>"} | trace_id="<id>"` (or use the derived field
`TraceID`; `service_name=~"studiq-.*"` searches every checkout). You get the
`log()` / `warn()` / `error()` records emitted while the span was active —
including a WARN/ERROR line for **every 4xx/5xx response** (`API error 400 BAD_REQUEST`,
with `http.method`, `http.url`, `error.code`), so a failed request is visible in
Loki even when the failure is a handled `ServiceResult` rather than a thrown error.

### 5. Read Prometheus metrics for the window

Check the aggregate impact via the MCP (or the Grafana dashboard; its
**Service** variable filters every panel by `service_name`, so pick your
`studiq-<branch>`):

- `studiq_http_server_request_total{http_status_code=~"5.."}` — error rate
- `histogram_quantile(0.95, sum by (le) (rate(studiq_http_server_duration_milliseconds_bucket[5m])))` — p95 latency
- `sum(studiq_http_server_active_requests)` — in-flight requests
- `studiq_controller_method_duration_milliseconds_bucket` — slowest controller
- `studiq_v8js_memory_heap_used_bytes` / `studiq_nodejs_eventloop_delay_p99_milliseconds` — runtime

### 6. Fix and verify

Make the change, replay the flow, and confirm the dashboard recovers and the
span no longer carries a `db.error.*` annotation.

## Cardinality guardrails

Metric labels must stay bounded. **Never** use `user_id` or `trace_id` as a
metric label. Allowed: `http.method`, `http.route`, `http.status_code`,
`service.name`, `code.function`, `account_type`. `trace_id` belongs on spans
and logs only.

## Setup funnel

The first-run setup funnel definitions and its Loki/Tempo queries live in
[`docs/setup-funnel.md`](./setup-funnel.md).
