# Architecture

## Overview

StudiQ is a full-stack educational platform built with Next.js App Router and Supabase. The application follows a layered architecture with clear separation between frontend UI, backend business logic, and data access.

## High-Level Architecture

```mermaid
graph TB
    Client[Browser Client]
    Proxy[Next.js Middleware proxy.ts]
    Frontend["(frontend) Routes"]
    Backend["(backend) API Routes"]
    Controllers[Controllers]
    Services[Services]
    Guards[Guards]
    Providers[LLM Providers]
    Supabase[Supabase PostgreSQL]

    Client --> Proxy
    Proxy --> Frontend
    Proxy --> Backend
    Backend --> Controllers
    Controllers --> Services
    Controllers --> Guards
    Services --> Supabase
    Services --> Providers
```

## Application Layers

### Frontend Layer

**Location:** `src/app/(frontend)/`, `src/components/`, `src/hooks/`

**Responsibilities:**

- Rendering UI components
- Client-side navigation
- User interactions
- Localization via `next-intl`
- Theme handling via `next-themes`

**Key components:**

- `src/components/providers/AuthProvider.tsx` — client-side auth state
- `src/components/providers/ThemeProvider.tsx` — dark/light mode
- `src/components/providers/QueryProvider.tsx` — TanStack React Query
- `packages/ui/src/components/ui/` — 60+ shadcn/ui components, re-exported via the package entrypoint `packages/ui/src/index.ts` (the only allowed barrel file — all other imports use direct file paths)
- `src/components/layout/` — layout components (navbar, footer, sidebar)
- `src/components/flashcards/` — flashcard-specific UI components
- `src/hooks/` — custom React hooks (API calls, real-time subscriptions, flashcard generation)

### Backend Layer

**Location:** `src/app/(backend)/api/`, `src/server/`

**Responsibilities:**

- HTTP request handling
- Input validation (Zod schemas)
- Business logic execution
- Database communication
- Error handling

**Sub-layers:**

```mermaid
graph LR
    Route[API Route Handler] --> Controller[Controller]
    Controller --> Service[Service]
    Service --> DB[(Supabase)]
    Controller --> Guard[Guard]
    Service --> Provider[LLM Provider]
```

| Layer       | Location                              | Purpose                                                                         |
| ----------- | ------------------------------------- | ------------------------------------------------------------------------------- |
| Routes      | `src/app/(backend)/api/v1/*/route.ts` | Next.js route handlers, parse request, call controller                          |
| Controllers | `src/server/controllers/`             | Validate input via Zod models, coordinate services, return `ControllerResponse` |
| Services    | `src/server/services/`                | Business logic, database queries via Supabase client                            |
| Guards      | `src/server/guards/`                  | Authentication and role checks                                                  |
| Models      | `src/server/models/`                  | Zod schemas for request validation                                              |
| Providers   | `src/server/providers/`               | LLM abstraction layer (OpenAI, Ollama)                                          |

### Middleware Layer

**Location:** `apps/web/src/proxy.ts`

The proxy forwards every `/api/*` request untouched — the handler's own `withAuth()` decides. On UI paths it reads the session, then applies the route rules, and how it reads depends on the request: a **navigation** (the App Router's RSC fetch) decodes the session cookie with no network call, while a **document load**, a server action, and any token within 60 s of expiry take the authoritative `updateSession()` refresh (`updateSession` calls Supabase's `/auth/v1/user`). The redirect rules treat session presence as a UX hint; the API is the authorization boundary (ADR-0015 §7.1).

```mermaid
sequenceDiagram
    participant C as Client
    participant M as Proxy
    participant R as Route Handler

    C->>M: HTTP Request
    alt Path starts with /api/
        M->>R: Forward — no updateSession, no route rule
        R->>R: withAuth() or withSession() gates it, or PUBLIC_API declares the handler open
        R->>C: Response
    else UI path
        M->>M: decideSession — decode the cookie on a navigation, refresh on a document load or near expiry
        M->>M: Match route rule (no match → forward)
        alt Auth required + no session
            M->>C: 302 to /login?next=…
        else Persona restricted + wrong role
            M->>C: 302 to /dashboard (onboarding exceptions only)
        else Redirect if authenticated
            M->>C: 302 to /dashboard (neutral landing)
        else All checks pass
            M->>R: Forward request
            R->>C: Response
        end
    end
```

Route rules are defined in `packages/server/src/config/routes.config.ts` and cover UI paths only — the proxy returns for `/api/*` before they are consulted, so a rule for an API path could never run (and the API auth inventory test rejects one):

```typescript
export const routeRules: RouteRule[] = [
  { matcher: /^\/(login|register)(\/.*)?$/, redirectIfAuthenticated: '/dashboard' },
  // Area routes are auth-only: a link is navigation, the API is the boundary
  // (ADR-0015 §7.1). Which area is home comes from the active org's permissions.
  { matcher: /^\/manage(\/.*)?$/, requireAuth: true },
  { matcher: /^\/edu(\/.*)?$/, requireAuth: true },
  { matcher: /^\/app(\/.*)?$/, requireAuth: true },
  // The declared persona exceptions: onboarding asks what is being set up.
  { matcher: /^\/setup\/org\/?$/, requireAuth: true, allowedAccountTypes: [AccountType.MANAGER] },
  { matcher: /^\/setup(\/.*)?$/, requireAuth: true, allowedAccountTypes: [AccountType.EDUCATOR] },
];
```

The same file declares `PUBLIC_API`, the `/api` handlers that are open by design (pricing catalogue, avatars, health, auth bootstrap, the Stripe webhook). Every other handler is protected by its own `withAuth()`, or by `withSession()` where the caller has a session but may not have an account type yet (set the account type, finalize setup); `withSession()` carries no permissions, and `api-auth-inventory.test.ts` lists every handler that uses it.

**The account type is product state, never an authorization input.** It selects the onboarding path and the default personal plan, and it may drive display; what a caller can read or write comes from entitlements and capabilities, and no RLS policy or function reads the `account_type` claim.

### Data Layer

**Location:** `supabase/`

Supabase provides:

- PostgreSQL database
- Authentication (email/password, sessions)
- Real-time subscriptions (used for live flashcard updates)

Schema is managed through SQL migration files in `supabase/migrations/`, with seed data in `supabase/seeds/`.

## Request Flow

```mermaid
sequenceDiagram
    participant U as User
    participant MW as Middleware
    participant RT as Route Handler
    participant Ctrl as Controller
    participant Svc as Service
    participant DB as Supabase

    U->>MW: POST /api/v1/questions
    MW->>RT: Forward — no session refresh, no route rule
    RT->>RT: Parse JSON body
    RT->>Ctrl: controller.create(body, userId)
    Ctrl->>Ctrl: Zod schema validation
    Ctrl->>Svc: questionService.create(data, userId)
    Svc->>DB: INSERT INTO questions
    DB-->>Svc: Created row
    Svc-->>Ctrl: Question object
    Ctrl-->>RT: ControllerResponse (201)
    RT-->>U: JSON response
```

## Error Handling

All errors flow through a unified response system:

- `AppError` — thrown by services with a code and status
- `ControllerResponse` — standardized response shape returned by controllers
- `toNextResponse()` — converts `ControllerResponse` to Next.js `NextResponse`

```typescript
interface ControllerResponse {
  success: boolean;
  statusCode: number;
  data?: unknown;
  error?: string;
  details?: unknown;
}
```

## Key Design Decisions

See [Architecture Decision Records](decisions/) for detailed rationale behind technology and architecture choices.
