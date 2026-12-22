# Search Scopes

Per-role search vision for the StudiQ global search bar.

| Role                     | Domain     | Route     | Current                   | Phase 1              | Phase 2                               | Phase 3                |
| ------------------------ | ---------- | --------- | ------------------------- | -------------------- | ------------------------------------- | ---------------------- |
| STUDENT / FREE / PREMIUM | Student    | `/app`    | Flashcards, decks, topics | —                    | Notes, questions                      | AI-powered discovery   |
| TEACHER                  | Education  | `/edu`    | Flashcards, decks, topics | —                    | Shared resources, student submissions | Cross-course analytics |
| UNIVERSITY_ADMIN         | Management | `/manage` | — (hidden)                | Members, invitations | University-wide content               | Audit logs             |

---

## Current (flashcard full-text search)

All authenticated users on `/app` or `/edu` routes. Backed by `GET /api/v1/search?q=&limit=10` which proxies to the `search_flashcards` RPC. Results grouped by flashcard with per-deck navigation. Ownership-scoped via `buildQueryFilter(ctx, Permission.FLASHCARD_READ)` — users only see flashcards they created or that belong to their university.

- **API**: `GET /api/v1/search?q=&limit=10`
- **RPC**: `public.search_flashcards(search_query, result_limit, p_user_id, p_university_id)`
- **Frontend**: `src/components/layout/app-search.tsx` → `src/components/search/flashcard-search-result.tsx`

## Pre-phase 1

### /app /edu /manage /admin

Search/Commandcenter - ability for power users to quickly perform actions using the command pallete.
Use cases:
/app and /edu -> User enters `new deck` - navigate to new deck modal / display the modal in place where the user is currently in the navigation
/app and /edu -> User enters `new card` - dialog with deck selection -> dialog for creating a flashcard

/app -> User enters `review:l:5 | review:n | review:e | review:c` - l-limited 5-untill 5 correct, n-new, e-endless review mode, c-cram deck -> deck selection popup

/edu -> User enters `card:stats` - navigate to flashcard stats

/manage -> User enters `new invite` - modal with invite details or navigate to invite page
/manage -> User enters `new group` - (this would be implemented after @GROUPS.md) -> new group creation

/admin -> User enters `new org` - new org modal

## Phase 1

### Topics and decks — `/app` and `/edu` (shipped, #1327)

Topics (#1976) and decks (#1862) are search results next to flashcards, for students and teachers alike. The search answer groups them as Decks, Topics and Flashcards, and `GET /api/v1/search` takes an optional `types` filter.

- `flashcard_decks` and `topics` have a generated, bilingual (en + pl) `search_vector` column with a GIN index.
- The RPCs `search_decks` and `search_topics` have no "no filter" branch (#947). With an organization they read the caller's content and content shared to the caller's groups there. Without one they read only the caller's personal content.
- `SearchService` runs the three searches in parallel, with a limit per type.
- Results render in `components/search/container-search-results.tsx` and are wired in `AppSearch`.

The decks section applies to students too, not only to teachers as first planned.

### Members and invitations — `/manage` (not started)

The plan for `/manage` stays for a later issue.

## Phase 2

### Notes — `/app`

Full-text search across user notes (`title`, `body`). Own-scoped only.

### Questions — `/app`

Full-text search across user questions (`content`). Own-scoped only.

### Shared resources — `/edu`

Search all flashcards/decks shared to the teacher's classes.

### Members — `/manage`

Search university members by `name`, `email`, `role`. Backed by `profiles` table filtered by `university_id`. Returns a user card with quick-actions (edit role, resend invite, remove).

### University-wide content — `/manage`

Search all flashcards, decks, and topics within the university. Same as the `/edu` and `/app` search but across all teachers/students in the university.

## Phase 3

### Everything else (`/manage` audit, AI discovery)

- **Organizations**: search `universities` table by name, domain, status
- **Pending invites**: search `invitations` by email, status, role
- **Error logs**: search `error_logs` by message, code, user, time range
- **Permissions**: search `permissions` / `role_permissions` by name, role, scope
- **AI-powered discovery**: semantic search across all content types

---

## Implementation pattern (extending to new types)

1. **Model** (`src/server/models/search.model.ts`): Add a new union member to `SearchResult` — e.g. `{ type: 'topic', id, title, subtitle, href, rank }`
2. **Service** (`src/server/services/search.service.ts`): Add a new private method — e.g. `searchTopics(q, ctx, limit)` — call it from the public `search` method, merge results
3. **Controller / Route**: No changes needed — the search endpoint returns `SearchResult[]` regardless of type
4. **Component** (`src/components/search/*.tsx`): Create a new result component — e.g. `TopicSearchResult`
5. **AppSearch** (`src/components/layout/app-search.tsx`): Add a new `case` in the `switch (result.type)` dispatch

The flat-index keyboard navigation handles new types automatically — each type reports its `itemCount` via the `itemOffsets` memo, and the `data-search-index` attribute ensures scroll-into-view works regardless of type.
