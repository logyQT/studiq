# Agent Security Audit & Hardening Plan

**Date:** 2026-09-15
**Scope:** AI agent system (`/api/v1/ai/chat`, agent tools, data access patterns)
**Status:** Audit complete, hardening plan proposed

---

## Current State

### What the agent is

"Agent Q" is a runtime AI chat session built with Vercel AI SDK's `streamText()`. It is **not** a persistent database entity — there is no `agents` table, no agent CRUD, no lifecycle management. The agent exists only within a single HTTP request to `POST /api/v1/ai/chat`.

### What the agent can do (17 tools)

| Tool                  | Side Effects                                               | Data Access                                                                |
| --------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `ask_user`            | Logs to trace DB, triggers SSE stop                        | None                                                                       |
| `fetch_material`      | Nested LLM call (`generateText`)                           | None                                                                       |
| `webfetch`            | External HTTP `fetch()` to arbitrary URLs (guarded)        | None                                                                       |
| `extract_concepts`    | Logs to trace DB                                           | None                                                                       |
| `evaluate_quality`    | Grades an answer (nested LLM call, tokens metered)         | None                                                                       |
| `generate_flashcards` | Validates/parses flashcard data                            | None                                                                       |
| `generate_notes`      | Validates/parses study notes (no storage)                  | None                                                                       |
| `generate_questions`  | Validates questions against the import schema (no storage) | None                                                                       |
| `list_decks`          | Logs a tool trace                                          | Calls `flashcardDeckController.list` with the caller's `RequestContext`    |
| `get_deck`            | Logs a tool trace                                          | Calls `flashcardDeckController.getById` with the caller's `RequestContext` |
| `list_flashcards`     | Logs a tool trace                                          | Calls `flashcardController.list` with the caller's `RequestContext`        |
| `get_flashcard`       | Logs a tool trace                                          | Calls `flashcardController.getById` with the caller's `RequestContext`     |
| `list_question_banks` | Logs a tool trace                                          | Calls `questionBankController.list` with the caller's `RequestContext`     |
| `list_questions`      | Logs a tool trace                                          | Calls `questionController.list` with the caller's `RequestContext`         |
| `get_question`        | Logs a tool trace                                          | Calls `questionController.getById` with the caller's `RequestContext`      |
| `reveal_question`     | Logs a tool trace; a key render records an exposure event  | Calls `questionController.studyReveal` with the caller's `RequestContext`  |
| `finish`              | Logs to trace DB                                           | None                                                                       |

**No tool queries the database directly.** Generation tools remain stateless processors.
Flashcard and question saving still happens client-side through normal authenticated API routes
(`POST /api/v1/flashcards/decks`, `POST /api/v1/flashcards/batch/create`, the bank import route),
which go through full RBAC. The eight read tools (#1998) read only through the existing controllers
with the caller's `RequestContext` from `conversationStorage`, so RBAC scope, active organisation,
group sharing, soft-delete and assessment-seal rules are the same as the HTTP API. No tool imports a
Supabase client, queries a table or accepts a caller identity from tool input.

### Auth context

The AI chat route does **not** use the standard `withAuth()` wrapper:

```typescript
// src/app/(backend)/api/v1/ai/chat/route.ts
const supabase = await createClient();
const {
  data: { user },
} = await supabase.auth.getUser();
if (!user) {
  return toNextResponse({ success: false, statusCode: 401, error: 'UNAUTHORIZED' });
}
// ← No RequestContext built. No RBAC. No account type check. No token budget.
```

Compare with the standard `withAuth()` which builds a full `RequestContext` with `userId`, `accountType`, `orgRoleId`, `activeOrgId`, `groupIds`, `permissionScopes`.

### Route config vs enforcement mismatch

The route config used to declare:

```typescript
{
  matcher: /^\/api\/v1\/ai(\/.*)?$/,
  requireAuth: true,
  allowedAccountTypes: [AccountType.STUDENT, AccountType.EDUCATOR],
  isApi: true,
}
```

But the middleware skips all `/api/` routes entirely (`apps/web/src/proxy.ts`), so the rule could never run: `isApi` no longer exists and the rule was removed with #704. The finding is therefore about the handler alone — it enforced neither `allowedAccountTypes` nor the token budget, so **any authenticated user could access the agent**. `api/v1/ai/chat/route.ts` now passes `allowedAccountTypes` to `withAuth()`.

---

## Findings

### 🔴 F1: No account type enforcement

**Severity:** High
**Impact:** Plan/billing bypass

The `STUDENT`/`EDUCATOR` restriction is declared in route config but never enforced. `FREE` and `PREMIUM` users can access the agent endpoint. Combined with the missing token budget enforcement on the agent route (the simpler `ChatController` path enforces limits via `planResolver.getUsage()`), this gives unauthorized users unlimited AI usage.

### 🔴 F2: SSRF via `webfetch` tool

**Severity:** High
**Impact:** Server-side request forgery

The `webfetch` tool makes arbitrary HTTP requests to any URL the LLM decides to fetch. No allowlist, no URL validation, no private IP blocking. A crafted prompt could:

- Probe internal services (`http://localhost:xxxx`, `http://169.254.169.254` for cloud metadata)
- Access internal Supabase/PostgREST endpoints
- Exfiltrate data via out-of-band HTTP requests

### 🔴 F3: No `RequestContext` in agent execution

**Severity:** High
**Impact:** No authorization infrastructure for future tools

The agent runs with no `RequestContext` — no org context, no permission scopes, no group IDs. Right now this doesn't matter because tools don't access the DB. But:

- If any future tool reads flashcards, questions, or user data, there's no permission infrastructure to constrain it
- There's no way to prove the agent operates within a user's permission scope
- The agent can't be scoped to a specific organization or group

### 🟡 F4: No rate limiting

**Severity:** Medium
**Impact:** Abuse, cost overruns

The agent route has no rate limiting at the route level. The simpler `ChatController` path enforces token budgets via `planResolver.getUsage()`, but the agent route bypasses this entirely.

### 🟡 F5: RLS was disabled system-wide (now re-enabled)

**Severity:** Medium (design decision, not a bug)
**Impact:** No defense-in-depth

RLS was intentionally disabled in migration `20260703000008`. It is re-enabled on every public
table (`20261024124756_rls_all_public_tables.sql`, with the later initplan and service-role policy
updates). Security still depends on application-layer checks (`buildQueryFilter`, `check`,
`accessibleFilter`), which remain the primary gate; the read tools call existing controllers with
`RequestContext` and never query a table directly, so both layers apply. The agent's read path is
covered by an integration suite that proves the application-layer readable scope filter with a
service-role client (`__tests__/integration/agent-read-tools.test.ts`); RLS is covered separately by
the existing real-session suites.

### 🟢 F6: Agent tools are stateless

**Severity:** Low (positive finding)
**Impact:** Current tool set is safe

**Status update (#1998):** the generation and utility tools stay stateless processors. The eight
read tools were added later: they call existing controllers/services with the caller's `RequestContext`
from `conversationStorage`, apply the normal RBAC/org/group/soft-delete/seal rules, and never import a
Supabase client, query a table or take identity from tool input. The statement below is the original
audit finding at the time it was written.

---

## Hardening Plan

### Priority 0 — Immediate (before next release)

| #   | Action                                                                                                          | Effort | Files                                              |
| --- | --------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------- |
| H1  | **Add account type check to agent route** — enforce `allowedAccountTypes` in the handler, not just route config | Small  | `src/app/(backend)/api/v1/ai/chat/route.ts`        |
| H2  | **URL allowlist for `webfetch`** — block private IPs, localhost, metadata endpoints, internal Supabase URLs     | Small  | `src/server/agents/tools/generic/webfetch.tool.ts` |
| H3  | **Add token budget enforcement** — mirror `ChatController`'s `planResolver.getUsage()` check in the agent route | Small  | `src/app/(backend)/api/v1/ai/chat/route.ts`        |

### Priority 1 — Next iteration

| #   | Action                                                                                                                  | Effort | Files                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------- |
| H4  | **Build `RequestContext` in agent route** — same pattern as `withAuth()`, pass via `AsyncLocalStorage`                  | Medium | `src/app/(backend)/api/v1/ai/chat/route.ts`, new `src/lib/agent-context.ts` |
| H5  | **Re-enable RLS on sensitive tables** — defense-in-depth on `flashcards`, `flashcard_decks`, `questions`, `org_members` | Medium | `supabase/migrations/`                                                      |
| H6  | **Add rate limiting** — per-user, per-org on `/api/v1/ai/chat`                                                          | Medium | `src/app/(backend)/api/v1/ai/chat/route.ts`                                 |

### Priority 2 — Near-term

| #   | Action                                                                                               | Effort | Files                                       |
| --- | ---------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------- |
| H7  | **Define `AgentScope` type** — formal contract for what each tool can access                         | Medium | `src/server/agents/tools/types.ts`          |
| H8  | **Tool-level permission checks** — each tool's `execute` function accepts `ctx` and validates scope  | Medium | `src/server/agents/tools/generic/*.tool.ts` |
| H9  | **Audit trail** — link agent trace events to user ID (partially exists via `agent-trace.service.ts`) | Small  | `src/server/agents/tools/generic/*.tool.ts` |
| H10 | **Architectural constraint doc** — formalize "tools never touch DB" as a documented rule             | Small  | `docs/plans/agent-security.md`              |

### Priority 3 — Planned

| #   | Action                                                                            | Effort |
| --- | --------------------------------------------------------------------------------- | ------ |
| H11 | Playwright E2E tests verifying 401/403 from agent endpoint for unauthorized users | Small  |
| H12 | Tool dependency audit — verify no tool imports Supabase clients                   | Small  |
| H13 | Penetration test of `webfetch` SSRF after allowlist is in place                   | Small  |

---

## Proposed `AgentScope` Design

The `AgentScope` type formalizes what an agent session is allowed to do. Every tool declares what scope it requires, and the execution layer verifies the agent's scope before running any tool.

```typescript
/**
 * Declares the exact boundaries of an agent session.
 * Created once per request in the route handler, passed to all tools via AsyncLocalStorage.
 * Tools declare their required scope; execution is blocked if scope is insufficient.
 */
interface AgentScope {
  // Identity
  userId: string;
  orgId: string | null;
  accountType: AccountType;

  // Data access — what the agent can read/write
  dataAccess: {
    flashcards: 'none' | 'own';
    decks: 'none' | 'own';
    questions: 'none' | 'own';
    orgData: 'none' | 'read'; // org-level data (members, settings)
  };

  // External access — network boundaries
  network: {
    allowedDomains: string[]; // webfetch allowlist
    maxExternalRequests: number; // per conversation
    blockedIPRanges: string[]; // private IPs, metadata endpoints
  };

  // Resource limits
  limits: {
    maxTokens: number; // per conversation
    maxSteps: number; // tool call loop limit (currently 30)
    maxToolCalls: number; // total tool invocations
    timeLimitMs: number; // hard timeout
  };

  // Audit
  conversationId: string;
  startedAt: Date;
}
```

### How it works

1. **Route handler creates scope** based on the authenticated user's permissions and subscription plan
2. **Scope is stored in `AsyncLocalStorage`** so all tool executions can access it
3. **Each tool declares its required scope** in its definition:

```typescript
const webfetchTool = tool({
  description: 'Fetch content from a URL',
  inputSchema: z.object({ url: z.string().url() }),
  requiredScope: { network: { minExternalRequests: 1 } },
  execute: async (input, scope) => {
    // scope.network.allowedDomains is checked before fetch()
    if (!isUrlAllowed(input.url, scope.network)) {
      throw new Error('URL not in allowed domains');
    }
    // ... fetch logic
  },
});
```

4. **Execution layer verifies** before running any tool:

```typescript
function verifyScope(tool, scope): boolean {
  // Check tool's requiredScope against scope
  // Return false if insufficient
}
```

5. **Audit trail logs** the scope object with every tool invocation

### Proving narrow scope

With `AgentScope` in place, you can prove the agent has narrow boundaries by:

1. **Static analysis**: Inspect the `AgentScope` type — it's a closed set of capabilities, no `any`, no escape hatches
2. **Runtime inspection**: Log the scope object at request start — inspectable in trace DB
3. **Unit tests**: Verify each tool respects its declared scope boundary
4. **E2E tests**: Verify an unauthorized user gets 401, a FREE user gets 403, and a STUDENT can't access another org's data

---

## Documented Architectural Constraints

These rules should be enforced as project conventions:

1. **Tools never query the database directly.** Read tools call existing server controllers/services with the caller's `RequestContext` from `conversationStorage` (org, permission scope and group membership), so the normal RBAC and RLS-safe helpers apply. No tool imports a Supabase client or calls `.from()`/`.rpc()`, and no tool accepts a caller identity from tool input. Writes still go through client-side authenticated API calls with proper RBAC; if a tool needs another kind of user data, it reads through an existing authorised controller/service.

2. **Agent sessions are stateless.** No persistent state beyond the conversation's `AsyncLocalStorage`. If cross-session memory is needed, it goes through authenticated API endpoints.

3. **Every tool must validate its inputs.** Zod schemas on all tool inputs. No raw string interpolation, no unvalidated URLs.

4. **Network calls require allowlists.** `webfetch` and any future network-calling tools must validate URLs against an allowlist before making requests.

5. **The agent route must build a `RequestContext`.** No tool execution without authorization context, even if the current tool set doesn't use it. This prevents authorization gaps when new tools are added.

6. **Usage limits apply to the agent.** No bypass. The agent route must enforce the same token budgets and rate limits as other AI endpoints.

---

## Relevant Files

| File                                         | Role                                                                    |
| -------------------------------------------- | ----------------------------------------------------------------------- |
| `src/app/(backend)/api/v1/ai/chat/route.ts`  | Agent entry point — auth, tool registration                             |
| `src/server/agents/tools/generic/*.tool.ts`  | 8 tool definitions                                                      |
| `src/server/agents/system.ts`                | Agent Q system prompt                                                   |
| `src/server/agents/core/base.agent.ts`       | ReAct loop                                                              |
| `src/server/services/agent-trace.service.ts` | Trace event logging                                                     |
| `src/lib/with-auth.ts`                       | Standard auth wrapper (reference for RequestContext)                    |
| `src/lib/request-context.ts`                 | RequestContext type definition                                          |
| `src/server/config/routes.config.ts`         | Route protection rules                                                  |
| `src/lib/rbac.ts`                            | RBAC utilities (`hasPermission`, `checkPermission`, `buildQueryFilter`) |
| `src/lib/access.ts`                          | Newer access control (`can`, `check`, `accessibleFilter`)               |
