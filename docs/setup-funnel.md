# First-run setup funnel

How to read, from the logs and traces that exist today, how far a new account gets
(ADR-0016 §4.11). There is no dashboard and no table for this.

In the queries, `studiq-staging` is the `service.name`. A local checkout uses
`service_name=~"studiq-.*"`.

## The log record

The browser reports each step to `POST /api/v1/setup/events`, and the server writes one
record with the body `setup event`. Its attributes are `user.id`, `setup.event` and, where
they apply, `setup.persona`, `setup.action` and `setup.reason`. Loki shows the dots as
underscores.

## Steps

| Step                     | Read                                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Registration             | Tempo: `{ resource.service.name = "studiq-staging" && span.http.url =~ ".*/api/v1/auth/register" && span.http.status_code < 300 }` |
| Activation               | Tempo: `{ resource.service.name = "studiq-staging" && span.http.url =~ ".*/api/v1/auth/callback.*" }`                              |
| Setup opened             | Loki: `{ service_name = "studiq-staging" } \|= "setup event" \| setup_event="setup.started"`                                       |
| Persona picked           | the same, with `setup_event="setup.persona_selected"`                                                                              |
| Persona written          | the same, with `setup_event="setup.persona_completed"`                                                                             |
| Action picked            | the same, with `setup_event="setup.action_selected"`                                                                               |
| Setup done               | the same, with `setup_event="setup.completed"`                                                                                     |
| Checklist done or closed | the same, with `setup_event=~"setup.checklist_(completed\|dismissed)"`                                                             |

To count people per step over a day, split by persona:

```logql
count by (setup_event, setup_persona) (
  sum by (user_id, setup_event, setup_persona) (
    count_over_time({ service_name = "studiq-staging" } |= "setup event" | setup_event != "" [1d])
  )
)
```

`setup.join_completed`, `setup.create_completed`, `setup.join_failed` and
`setup.create_failed` are accepted by the API, but the app does not send them. A failed
join or create shows as a failed `POST /api/v1/setup/finalize` request.

## Abandonment

A setup is abandoned when a user has `setup.started` and no `setup.completed` in the next
30 minutes. LogQL cannot join the two, so compare the two user lists, each with its own
time range (the second one ends 30 minutes later):

```logql
sum by (user_id) (count_over_time({ service_name = "studiq-staging" } |= "setup event" | setup_event="setup.started" [1h]))
```

```logql
sum by (user_id) (count_over_time({ service_name = "studiq-staging" } |= "setup event" | setup_event="setup.completed" [90m]))
```

## First value

The request span of a signed-in call carries `user.id`, `http.method`, `http.url` and
`http.status_code`. The first matching span of a user is the moment.

| Value                   | Tempo                                                                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| First deck              | `{ span.user.id = "<id>" && span.http.method = "POST" && span.http.url =~ ".*/api/v1/flashcards/decks" && span.http.status_code < 300 }` |
| First material (a card) | the same, with `span.http.url =~ ".*/api/v1/flashcards"`                                                                                 |
| First invitation        | the same, with `span.http.url =~ ".*/api/v1/organization/invites.*"`                                                                     |

## Limits

- The steps come from the browser. A blocked request or a closed tab loses one.
- The labels are a closed set. No record holds free text, an email or an invitation token.
- An invitation span does not say the invited role, so "first invited teacher" is read as
  the first invitation.
- Imports and generated content use other routes and do not count as first material here.
- Traces and logs are kept only as long as the backend keeps them.
