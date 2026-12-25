# Setup funnel

Definitions and queries for the first-run setup funnel (ADR-0016 §4.11).
There is no funnel table and no dashboard: the step events are Loki log records
from `POST /api/v1/setup/events`, and the register and activation legs are
existing Tempo request spans. No query uses an invitation token or any other
credential; `http.url` is redacted by `withRequestInstrumentation` before it
reaches a span or a log.

Replace `<service>` in every query with the deployment's
`OTEL_SERVICE_NAME` (for example `studiq-staging` or `studiq-<branch>`) and
`[24h]` with the window you read.

## Signals

`SetupService.recordEvent` writes one log record per accepted event:

```ts
log('setup event', {
  'user.id': userId,
  'setup.event': input.event,
  'setup.persona': input.persona, // student | educator | manager
  'setup.action': input.action, // join | create | skip
  'setup.reason': input.reason, // invalid-code | expired-code | class-invite | org-full | server | network
});
```

- The log body is `setup event`.
- `setup.persona`, `setup.action` and `setup.reason` are present only when the
  event carries them.
- `user.id` is a field of the log record only. The funnel queries below use it
  only in a per-user breakdown, never as a metric label.
- The OTLP→Loki pipeline stores the attributes as structured metadata with
  underscores: `user_id`, `setup_event`, `setup_persona`, `setup_action`,
  `setup_reason`. They are used only as filters and in `by (...)` parentheses on
  this funnel; never as a high-cardinality metric label.
- The event set and the label values are closed enums in
  `packages/server/src/models/setup.model.ts`. `POST /api/v1/setup/events`
  answers `422` for an unknown event or label, and its schema has no token
  field.

## Events

Every step from ADR-0016 §4.11 is listed. "Emitted by" names the browser
emitter in this tree.

| Event                       | Emitted by                                                                               | Labels                         |
| --------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------ |
| `setup.started`             | `useSetupFlow` once per first-run `/setup` session, after auth and `/setup/state` settle | none                           |
| `setup.persona_selected`    | `useSetupFlow` on a persona card or the institution link                                 | `persona`                      |
| `setup.persona_completed`   | `useSetupFlow` after a successful finalize that typed an untyped caller                  | `persona`                      |
| `setup.action_selected`     | `useSetupFlow` when the action is chosen                                                 | `action`, `persona` when known |
| `setup.join_completed`      | `useSetupFlow` after a successful join finalize                                          | `persona` when known           |
| `setup.create_completed`    | `useSetupFlow` after a successful create finalize                                        | `persona` when known           |
| `setup.completed`           | `useSetupFlow` after a successful finalize (skip counts)                                 | `action`, `persona` when known |
| `setup.join_failed`         | `useSetupFlow` when a join finalize fails                                                | `reason`                       |
| `setup.create_failed`       | `useSetupFlow` when a create finalize fails                                              | `reason`                       |
| `setup.checklist_completed` | `NextStepsChecklist` once per browser scope when every step is done                      | `persona`                      |
| `setup.checklist_dismissed` | `NextStepsChecklist` on dismiss                                                          | `persona`                      |

Each finalize submission emits one outcome event: a successful join emits
`setup.join_completed` and a successful create emits `setup.create_completed`,
both with the written persona; a failed join emits `setup.join_failed` and a
failed create emits `setup.create_failed`, both with the bounded reason. A skip
emits neither a join nor a create event. No event body carries the invitation
token.

Failure reasons are mapped from the shell's classified error kinds:

| `classifySetupError` kind | `setup.reason` |
| ------------------------- | -------------- |
| `invalid-code`            | `invalid-code` |
| `already-used`            | `expired-code` |
| `class-invite`            | `class-invite` |
| `org-full`                | `org-full`     |
| `server` (API error)      | `server`       |
| transport failure         | `network`      |

`setup.started` is the first `/setup` render of a gated first run: its
`shouldEmitSetupStarted` guard requires resolved auth and `/setup/state`, the
`first-run` origin, and no `setup_completed_at` marker. A returning or opt-in
visit emits no `setup.started`.

The checklist events belong to the first-value outcome, not to the setup meter;
they are listed here because they share the endpoint and the log record.

## Loki queries

All setup events, split by every bounded label:

```logql
sum by (setup_event, setup_persona, setup_action, setup_reason) (
  count_over_time({service_name="<service>"} | setup_event=~".+" [24h])
)
```

Count one event:

```logql
sum(count_over_time({service_name="<service>"} | setup_event="setup.started" [24h]))
```

Starts per persona step (the selection counts from the chosen persona):

```logql
sum by (setup_persona) (
  count_over_time({service_name="<service>"} | setup_event="setup.persona_selected" [24h])
)
```

Join and create outcomes, split by event, persona and reason:

```logql
sum by (setup_event, setup_persona, setup_reason) (
  count_over_time({service_name="<service>"} | setup_event=~"setup\\.(join|create)_(completed|failed)" [24h])
)
```

One row per user in the window:

```logql
sum by (user_id) (
  count_over_time({service_name="<service>"} | setup_event="setup.started" [24h])
)
```

### Abandonment

Abandonment is a per-user time comparison, not a single LogQL ratio. Read the
two sets for the window:

```logql
{service_name="<service>"} | setup_event="setup.started"
{service_name="<service>"} | setup_event="setup.completed"
```

A `setup.started` record is abandoned when the same `user_id` has no
`setup.completed` record at or after that start and before
`started_at + 30 minutes`. A completion after the 30-minute window does not
clear the abandonment for that start.

## Tempo queries

The register and activation legs run on public routes with
`withPublicTracing`, so each request has a root span named `GET /api/**` or
`POST /api/**` (`http.url`, `http.method`, `http.status_code`) and the Next.js
server span for the same request (`http.route` is the path, with
`http.status_code`). The queries below use the server span: one per request.
Register success is `202`; callback success and failure are both `307`
redirects, so the callback failure logs below separate the two.

Register requests:

```traceql
{ resource.service.name = "<service>" && span.http.route = "/api/v1/auth/register" && span.http.status_code = 202 }
```

Callback requests:

```traceql
{ resource.service.name = "<service>" && span.http.route = "/api/v1/auth/callback" && span.http.status_code = 307 }
```

Callback verification failures and missing-parameter callbacks (both answer a
`307` redirect to `/login?error=INTERNAL_SERVER`):

```logql
sum(count_over_time({service_name="<service>"} |= "Auth callback verification failed" [24h]))
```

```logql
sum(count_over_time({service_name="<service>"} |= "Auth callback called without token_hash or code" [24h]))
```

Activation successes = callback `307` spans minus those two failure log counts
in the same window. Each failure log carries the `trace_id`, so open the trace
to match a failure to its callback span.

The funnel from register to done is read as:

1. Register requests (Tempo, `span.http.route = "/api/v1/auth/register"` with
   `span.http.status_code = 202`).
2. Activation successes (Tempo callback `307` minus callback failure logs).
3. `setup.started` (Loki).
4. `setup.persona_selected` and `setup.persona_completed` (Loki, by persona).
5. `setup.action_selected` (Loki, by action) and `setup.completed` (Loki).
6. `setup.join_completed` and `setup.create_completed` (Loki, by persona) and
   `setup.join_failed` / `setup.create_failed` (Loki, by reason). `setup.completed`
   carries `action`, so the action split is also available.
7. `setup.checklist_completed` and `setup.checklist_dismissed` (Loki, by
   persona).

## Sign-up intent

A marketing CTA carries a closed key through `/register?intent=<key>` into
`user_metadata.signup_intent` at `/api/v1/auth/register` (#1192,
`packages/server/src/lib/signup-intent.ts`). The vocabulary is
`start-learning`, `start-quiz`, `free-plan`, `premium-plan`,
`university-plan` or `plan:<key>` with `<key>` matching `[a-z0-9_-]{1,40}`. An
unknown key is dropped and never fails registration.

The intent is a **first-run hint only**:

- It is read from `/api/v1/setup/state` as `signupIntent`, and only while
  `profiles.setup_completed_at` is null. A completed, absent or unknown value
  answers null.
- It is never a URL parameter on `/setup` (`?intent=` there means join), never
  an authority, and never a persona write. `user_metadata` is client-writable,
  so nothing may feed it into a permission or an account-type write.
- On the type step, `university-plan` marks the institution link; no card is
  preselected and the link still selects manager and create.
- On the first Done of the run, `start-quiz` sends a written student to
  `/app/study/quiz`; a purchase intent (`premium-plan`, `university-plan`,
  `plan:<key>`) sends the written persona to its upgrade page (`/app/upgrade`,
  `/edu/upgrade`, `/manage/upgrade`). `free-plan` and `start-learning` keep the
  home.
- An invitation token or `?intent=join` suppresses both overrides, and a join
  packet keeps the persona home. A completed returning visit ignores the stored
  key.

The funnel correlates `setup.persona_selected` with the stored intent by the
log record's `user_id`: read
`auth.users.raw_user_meta_data->>'signup_intent'` for that id (in the database,
not as a metric label). The intent is not a setup event field, so
`setup.persona_selected` counts stay unchanged.

## First value

First value is read from existing endpoints the Next steps checklist already
reads, or from existing request spans. No new event, endpoint or table is
added.

- **First deck**: `GET /api/v1/stats/student` returns `data.totalDecks > 0`.
  The same count is the student checklist's `create_deck` step.
- **First material**: `GET /api/v1/stats/student` returns
  `data.totalFlashcards > 0 || data.totalQuestionsCreated > 0`; an educator's
  `GET /api/v1/stats/teacher` returns
  `data.totalQuestions + data.totalFlashcards > 0`. The same fields are the
  checklist's `bring_material` step. For the request that wrote material, the
  existing Tempo spans for `POST /api/v1/flashcards`, `POST /api/v1/flashcards/batch/create`,
  `POST /api/v1/questions` and `POST /api/v1/questions/banks/[id]/import` are
  the same source.
- **First invited teacher**: `GET /api/v1/organization/members` contains a
  member who is not the caller, has `orgRoleName !== "admin"` and
  `entitlementProfile === "all"`; that is the manager checklist's
  `invite_teachers` step. The invitation request itself is the existing Tempo
  span with `span.http.route = "/api/v1/organization/invites"` and
  `span.http.status_code = 201`, or `span.http.route =
"/api/v1/organization/invites/bulk"` with `span.http.status_code = 200`.

## Bounds

- All labels in these queries are closed enums or IDs already on the log record
  or span (`user_id` only as a filter or `by (user_id)` breakdown, never a
  metric label or a dashboard variable).
- No query reads a token, a code, an e-mail address or free text.
- `http.url` is already redacted for `token`, `invite_token`, `token_hash`,
  `code`, `access_token` and `refresh_token`.
