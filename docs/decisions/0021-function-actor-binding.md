# ADR-0021: Database functions bind the actor to `auth.uid()`

## Status

Accepted (2026-12-12). Tooling + policy; this ADR adds no migration. The `private`
schema it names comes from `20261219220000_practice_read_scope_and_cards_page.sql`.

## Context

`public` and `graphql_public` are the exposed schemas. Any function in one of
them that `authenticated` can execute is reachable over `/rest/v1/rpc`, whether
or not the app calls it. A `SECURITY DEFINER` function runs as its owner and
bypasses RLS.
If it trusts a caller-supplied actor id, the caller acts as anyone:

```sql
-- dangerous: definer + client-chosen actor
get_teacher_stats(p_user_id uuid, ...)
```

The database has 20 deliberate `SECURITY DEFINER` functions: 13 policy helpers
and 7 app RPCs. The four teacher RPCs already reference `auth.uid()`, and the
invoker functions that take `p_user_id` are filtered by RLS. The gap is the
next function: nothing states the rule, and nothing checks it.

Moving every helper to a `private` schema is the stronger boundary, but it
touches 600+ references and is a separate project. The actor rule is cheaper and
removes the privilege escalation, not only the route.

## Decision

1. **Actor = `auth.uid()`, read inside the function.** A client-supplied id is
   never the actor. A function that means "who am I" takes no user parameter.
2. **A target id is allowed only with a permission check.** A teacher reading a
   learner, a manager reading a member: the function derives or accepts the
   target, then checks the caller's permission over the target's org or group.
   Prefer deriving the target from a resource id (assignment, attempt, group).
3. **A new exposed function needs a marker.** Its migration carries, on the
   comment line above the `create [or replace] function` (or on the statement
   line):
   - `-- public-rpc: actor=auth.uid()`, or
   - `-- public-rpc: target=<why the target is checked>`, or
   - `-- public-rpc: no-actor=<why no user is involved>`.
     The marker is required when the schema is `public`, `graphql_public`, or
     absent: an unqualified name resolves through `search_path` to `public`. A
     function in any other explicit schema needs none. Put helpers in a
     non-exposed schema (`private`).
     `scripts/check-db-functions.ts` judges the added lines of the branch's
     migrations, and reads the line above a finding so an existing marker counts,
     wired into `review:changed`, so a new exposed function fails until its actor
     is stated. Only a comment-only line above counts: a trailing comment on an
     earlier statement does not carry over to the next one.
4. **`SECURITY DEFINER` hygiene.** `set search_path = ''`, revoke `EXECUTE` from
   `PUBLIC` and `anon`, grant to `authenticated` and `service_role` only. A
   server-only function has no grant to `authenticated`.
5. **The same rule for wrappers.** A public wrapper that forwards a
   client-supplied actor id is not safer. A wrapper that ignores it and passes
   `auth.uid()` is.
6. **A cross-tenant call returns empty, not an error** that reveals the row
   exists.

The `private` schema exists since
`20261219220000_practice_read_scope_and_cards_page.sql` (#1865).
It is in neither `api.schemas` nor `extra_search_path`, `authenticated` and
`service_role` have `USAGE` on it, and `anon` has none. A function that is not a
client RPC goes there, and a policy calls it by its qualified name. Postgres
grants `EXECUTE` on a new function to `PUBLIC`, so the rules of point 4 still
apply; the definer guard covers `private` as well as `public`. Moving the
existing `rls_caller_*` helpers is still open in #1947.

## Consequences

- A new exposed function without a marker fails `review:changed` with the
  migration file, the line and the three marker forms. The author must state the
  actor, and the reviewer sees it.
- A new definer function is still caught by the definer-set guard in
  `__tests__/integration/db-lint-definer-set.test.ts` (added by PR #1945).
- Existing functions are not judged. A change that replaces one is added, so it
  needs a marker: the marker must be on the comment line above the statement, and
  an unchanged marker already there counts.
- The check is text-based. It cannot prove the body uses `auth.uid()`; it makes
  the question visible in the diff. A `create` whose keyword and name are not on
  the added line, a name assembled by `format()`, and a comment between
  `function` and the name still evade it. The RLS and cross-tenant suites prove
  the behaviour.

## Alternatives rejected

- **A body grep for `auth.uid()`**: `rls_caller_org_user_ids()` reaches it
  through `rls_caller_org_ids()`, so a direct grep would miss a valid helper and
  pass a wrapper that merely mentions the string.
- **Move everything to `private` now**: correct as a boundary, but 600+
  references and a large RLS-sensitive migration. It is #1947's slice 3, after
  this rule stops new public endpoints.
- **Rely on review alone**: the rule was unstated; a marker turns it into a diff
  line and a gate.
