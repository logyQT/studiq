# StudiQ Product Roadmap

> Target: Nov/Dec 2026 | Pre-market startup — no backward compat layers
>
> Last verified against `main`: 2026-10-27. Rows then marked 🏗️ or 📋 were re-checked against issues and code on 2026-11-25 (`73bd26de`). Phase 4 was re-checked against the shipped surface on 2026-12-10 and is closed.

## Scope

StudiQ is delivered as a course project. **The scope is this roadmap and nothing beyond it.** Ideas that are not in a phase below (2FA, user self-service account deletion, invoices, due-date reminders, offline mode, …) are deliberately out of scope until there are signs the project becomes a real product. Gamification (streaks, XP, badges, leaderboards) was removed from the plan on 2026-10-16 and is not coming back.

## Legend

| Icon | Meaning                                           |
| ---- | ------------------------------------------------- |
| ✅   | Done                                              |
| 🏗️   | Partly done                                       |
| 📋   | Planned (has an issue)                            |
| 💤   | Future / deferred — not part of the current scope |

## Status at a glance

| Phase | Topic                         | Status                                                                                                     |
| ----- | ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 0     | Foundation                    | ✅                                                                                                         |
| 1     | Org hierarchy — groups        | ✅                                                                                                         |
| 2     | Resource sharing & visibility | ✅                                                                                                         |
| 3     | Teacher tools                 | 🏗️ quiz builder + assignments done; question-bank import and teacher dashboard partly done; documents open |
| 4     | AI integration                | ✅ chat, generation from text, tutor mode and commands done; no further AI work in scope                   |
| 5     | Student experience            | 🏗️ stats, SRS basics and dashboard done; daily goal and extra stats partly done                            |
| 6     | Subscription gating           | ✅ gating + seats + Stripe driver done; live activation is post-project (no company, no budget)            |
| 7     | Admin dashboard & analytics   | ✅                                                                                                         |
| 8     | Polish & launch               | 🏗️ branding, SEO, notifications, empty states, shortcuts done; manager checklist partly open               |

Terminology: the roadmap was written when organizations were called universities. The code now uses **organizations** (`organizations`, `org_members`, `org_roles`), **groups** and **plans / features / limits**; the old `university_*` names no longer exist.

---

## Phase 0: Foundation ✅

| Item                                                               | Status | Notes                                                                                                                                              |
| ------------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next.js 16 App Router + Bun monorepo                               | ✅     | `apps/web` (:3000), `apps/admin` (:4000), `packages/server`, `packages/authz`, `packages/ui`                                                       |
| 4-layer pattern (Route → Controller → Model → Service)             | ✅     | Enforced via `AGENTS.md`; `ControllerResponse`, `withAuth`, `AppError` mapping                                                                     |
| Auth: e-mail / password (Supabase)                                 | ✅     | Register, login, password reset / update, soft-deleted accounts with a 30-day grace period (admin)                                                 |
| Invitations                                                        | ✅     | Token links with role selection, preview and accept, copyable link; e-mail delivery shipped in [#604](https://github.com/logyQT/studiq/issues/604) |
| Account types                                                      | ✅     | `STUDENT`, `EDUCATOR`, `MANAGER` plus org roles with per-role permissions                                                                          |
| RBAC                                                               | ✅     | `org_roles`, `org_role_permissions`, scopes `own / group / organization / any`, `can()` on the client                                              |
| RLS                                                                | ✅     | Enabled on every public table                                                                                                                      |
| i18n                                                               | ✅     | `next-intl`, `pl` + `en`, namespace per component                                                                                                  |
| Flashcards, decks, topics, practice (SM-2), study sessions, search | ✅     | Plus CSV import / export, media upload, cram mode, suspend / restore                                                                               |
| Questions, question banks, quizzes, attempts, review               | ✅     | MCQ, true/false, open                                                                                                                              |
| Observability                                                      | ✅     | OpenTelemetry → Collector → Tempo / Prometheus / Loki, Grafana dashboards, `error_logs`                                                            |

---

## Phase 1: Org Hierarchy — Study Groups ✅

| Item                      | Status | Notes                                                             |
| ------------------------- | ------ | ----------------------------------------------------------------- |
| `groups`, `group_members` | ✅     | `/api/v1/organization/groups/*`, `/api/v1/me/groups`              |
| Group-scoped permissions  | ✅     | `group` scope in `org_role_permissions`, group-aware list filters |
| Group management UI       | ✅     | `/edu/groups`, `/manage/groups`                                   |
| Classrooms                | ✅     | `/edu/classroom/*` onboarding for teachers                        |

## Phase 2: Resource Sharing & Visibility ✅

Implemented with a `visibility` column (`personal | group`) plus junction tables instead of a single `group_id`, so one resource can be shared with several groups.

| Item                                           | Status | Notes                                                                                                             |
| ---------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| Visibility on decks, topics, question banks    | ✅     | `deck_groups`, `topic_groups`, `bank_groups`                                                                      |
| Share to groups in create / edit forms         | ✅     | Group multi-select                                                                                                |
| Copy a resource                                | ✅     | `POST /api/v1/flashcards/[id]/copy`                                                                               |
| Read-only view of shared banks for non-authors | ✅     | [#152](https://github.com/logyQT/studiq/issues/152), shipped in [#648](https://github.com/logyQT/studiq/pull/648) |
| `resource_permissions` per-user grants         | 💤     | Dropped in phase 0b of the role-authority programme (ADR-0015); group sharing covers the use case                 |

---

## Phase 3: Teacher Tools 🏗️

### Subphase 3A: Quiz Builder & Assignments ✅

| Item                                 | Status | Notes                                                                                                                             |
| ------------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Quiz builder                         | ✅     | `/edu/quizzes`, drag-to-add, reorder, points; `/api/v1/teacher/quizzes/*`                                                         |
| Assignments (kartkówka / sprawdzian) | ✅     | Publish to groups, time limit, student take page, manual grading, results per student and per question, print view, answer export |
| Quiz route restructure               | ✅     | Superseded: sessions live under `/app/study/session/quiz/[attemptId]`                                                             |

### Subphase 3B: Question Bank Polish 🏗️

| Item                            | Status | Notes                                                                                                                                                                                                                           |
| ------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bulk actions                    | ✅     | `/api/v1/questions/banks/batch/[action]`                                                                                                                                                                                        |
| Tags                            | ✅     | Topics play this role (`question_topic_assignments`); no separate tag table by decision                                                                                                                                         |
| Server-side pagination + search | ✅     | [#651](https://github.com/logyQT/studiq/issues/651)                                                                                                                                                                             |
| CSV / JSON import and export    | 🏗️     | [#652](https://github.com/logyQT/studiq/issues/652): export and import ship on the bank screen. Missing: a single-transaction import; today separate writes are undone by a delete that can fail and keeps newly created topics |

### Subphase 3C: Documents 📋

| Item                                    | Status | Notes                                                                                                                                 |
| --------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Documents library (upload, list, share) | 📋     | [#653](https://github.com/logyQT/studiq/issues/653); `documents` re-enters as catalog + flag + plan rows when its surface ships (D22) |

### Subphase 3D: Teacher Dashboard 🏗️

| Item                                                        | Status | Notes                                                                                                                                                        |
| ----------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Activity feed, student performance, problem-question alerts | 🏗️     | [#654](https://github.com/logyQT/studiq/issues/654): all three are on `/edu`. Missing: alerts do not link to the question, on `/edu` or `/edu/stats/results` |
| Teacher statistics pages                                    | ✅     | `/edu/statistics`, `/edu/stats/*`, `/edu/flashcards/stats`                                                                                                   |

---

## Phase 4: AI Integration ✅

> Architecture and current state: [`docs/ai.md`](ai.md). Security: [`docs/plans/agent-security.md`](plans/agent-security.md).

One streaming chat assistant over text material. It generates flashcards, notes and questions, and the user reviews each result and saves it through the normal routes. The phase is closed: no further AI work is in scope.

### Subphase 4A: Basic / MVP ✅

| Item                     | Status | Details                                                                                                                                                                                  |
| ------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent Q (streaming chat) | ✅     | `/app/ai` and `/edu/ai`; tools `ask_user`, `fetch_material`, `webfetch`, `extract_concepts`, `evaluate_quality`, `generate_flashcards`, `generate_notes`, `generate_questions`, `finish` |
| Text material            | ✅     | Pasted text or a `.txt` / `.md` / `.markdown` file, read in memory and dropped; 128 KB cap                                                                                               |
| Flashcard generation     | ✅     | `generate_flashcards`; the user saves through the deck and batch routes                                                                                                                  |
| Study notes              | ✅     | `generate_notes`, copy-only; the notes hand their key terms to the flashcard block                                                                                                       |
| Questions                | ✅     | `generate_questions`, validated by the question import schema; practice in the chat, then save into a bank                                                                               |
| Tutor mode               | ✅     | `/tutor`: one question at a time, each answer graded by `evaluate_quality`                                                                                                               |
| Slash commands           | ✅     | `/summary`, `/quiz`, `/explain`, `/tutor`                                                                                                                                                |
| Usage tracking           | ✅     | Monthly, weekly and 5-hour AI token windows (`max_ai_tokens_per_month`), usage badge in the chat                                                                                         |

### Security hardening

| Item                                        | Status                    |
| ------------------------------------------- | ------------------------- |
| Account type enforcement on the agent route | ✅                        |
| URL guard for `webfetch` (SSRF)             | ✅                        |
| Token budget enforcement                    | ✅                        |
| `RequestContext` in agent execution         | ✅                        |
| Rate limiting                               | ✅ In-memory, per process |
| `AgentScope` type for provable narrow scope | 💤                        |

---

## Phase 5: Student Experience 🏗️

### Subphase 5A: Dashboard ✅

| Item                                                                                  | Status | Notes                                               |
| ------------------------------------------------------------------------------------- | ------ | --------------------------------------------------- |
| Stat cards and quick actions on `/app`                                                | ✅     |                                                     |
| Continue where you left off, due-cards summary, upcoming assignments, recent activity | ✅     | [#655](https://github.com/logyQT/studiq/issues/655) |

### Subphase 5B: SRS Enhancements 🏗️

| Item             | Status | Notes                                                                                                                                                                                                                                    |
| ---------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leech detection  | ✅     |                                                                                                                                                                                                                                          |
| Fuzz factor      | ✅     |                                                                                                                                                                                                                                          |
| Load balancing   | ✅     | Reviews are moved to the least-loaded day (`pickLoadBalancedDate`, `flashcard-practice.service.ts`)                                                                                                                                      |
| Daily study goal | 🏗️     | [#656](https://github.com/logyQT/studiq/issues/656): setting the goal and its progress shipped in [#672](https://github.com/logyQT/studiq/pull/672). Missing: the chart’s goal line disappears when the goal is above the Y-axis maximum |

### Subphase 5C: Stats 🏗️

| Item                                                                     | Status | Notes                                                                                                                                                           |
| ------------------------------------------------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview, daily activity chart, state breakdown, weak points, quiz stats | ✅     | `/app/stats/*`                                                                                                                                                  |
| Study time, subject mastery, retention curve                             | 🏗️     | [#657](https://github.com/logyQT/studiq/issues/657): all three shipped. Missing: a period selector for the retention curve and topic mastery (fixed at 30 days) |

---

## Phase 6: Subscription Gating ✅

| Item                                     | Status | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature flags                            | ✅     | DB-backed `features`, `entitlement_flags`, per-plan (`plan_entitlements`) and per-role (`org_roles.entitlement_profile`), user overrides, admin UI                                                                                                                                                                                                                                                                                                                                                                                            |
| Plans, limits and gating                 | ✅     | `subscription_plans`, `plan_entitlements`, `plan_limits`, `/pricing`, upgrade prompts, plan limits resolved live                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Seat-based licensing                     | ✅     | `org_seat_pools`, assignments, `/manage/seats` ([plan](plans/archive/seat-based-licensing.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Checkout, billing pages, payment history | ✅     | Mock simulation is the dev/test/QA default; hosted Stripe Checkout/Portal is the production path behind `PAYMENT_DRIVER=stripe`                                                                                                                                                                                                                                                                                                                                                                                                               |
| Real Stripe                              | ✅     | Implementation complete ([#662](https://github.com/logyQT/studiq/issues/662)). Production is Stripe-only (`PAYMENT_DRIVER=mock` is a boot error) and refuses to start without a live Stripe configuration — a hard cutover, see `docs/deployment.md`; dev/test/QA default to the mock and can opt into Stripe with `PAYMENT_DRIVER=stripe`. Activation is post-project: it needs a registered company and a budget, which a course project does not have. [#1019](https://github.com/logyQT/studiq/issues/1019) stays as the future checklist |

---

## Phase 7: Admin Dashboard & Analytics ✅

| Item                             | Status | Notes                                                                                                       |
| -------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| Admin app (`apps/admin`)         | ✅     | Organizations, plans, feature flags, user overrides, users with role change, soft delete, restore and purge |
| 7A Global stats + daily activity | ✅     | [#663](https://github.com/logyQT/studiq/issues/663)                                                         |
| 7B User management               | ✅     | Covered by the users page                                                                                   |
| 7C Request logs and performance  | ✅     | Superseded by the Grafana / Prometheus / Loki / Tempo stack; no `request_logs` table                        |

---

## Phase 8: Polish & Launch 🏗️

| Item            | Status | Notes                                                                                                                                                                                                                             |
| --------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8A Org branding | ✅     | Logo upload, brand colour, gated by the `branding` feature                                                                                                                                                                        |
| 8B Onboarding   | 🏗️     | Setup wizard, student and teacher checklists, empty states + first-visit hints ([#666](https://github.com/logyQT/studiq/issues/666)) done. Missing: the manager checklist ([#1328](https://github.com/logyQT/studiq/issues/1328)) |
| 8C SEO & meta   | ✅     | Root metadata, Open Graph image, manifest, sitemap, robots, per-page titles                                                                                                                                                       |
| 8D UX polish    | ✅     | Loading skeletons, invitation preview + role confirmation, notification center ([#664](https://github.com/logyQT/studiq/issues/664)) and keyboard shortcuts ([#665](https://github.com/logyQT/studiq/issues/665)) done            |

---

## Deferred / not in scope

| Item                                                                   | Why                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Extra question types (multi-select, matching, ordering, fill-in-blank) | Spec drafted in [`plans/tbd/QUESTION_TYPES_SPEC.md`](plans/tbd/QUESTION_TYPES_SPEC.md), not approved; the database enum already allows them                                                                                                  |
| Flashcard → question conversion                                        | Same spec                                                                                                                                                                                                                                    |
| Alternative dashboard layout                                           | Proposal only: [`plans/tbd/AlternativeDashboardUI.md`](plans/tbd/AlternativeDashboardUI.md)                                                                                                                                                  |
| Live Stripe activation                                                 | Production refuses to boot without a live Stripe configuration (hard cutover), and activation needs a registered company and a budget; a course project has neither. Future checklist: [#1019](https://github.com/logyQT/studiq/issues/1019) |
| Gamification                                                           | Removed from scope on 2026-10-16                                                                                                                                                                                                             |

## Key Technical Decisions

- **No backward compat layers** — pre-market, schema changes are made in place.
- **Groups share by junction table** — a resource can be visible to several groups; `resource_permissions` was dropped in phase 0b of the role-authority programme (ADR-0015).
- **SM-2 is done** — only the 5B enhancements remain.
- **One OpenAI-compatible chat model** — `LLM_BASE_URL`, `LLM_MODEL_NAME` and `LLM_API_KEY` select it; there are no per-agent model overrides.
- **Feature flags, plans and limits are DB-backed** — plan changes need no deploy.
- **External providers sit behind interfaces chosen by config** — production payments always use Stripe (`APP_ENV=production`), while dev/test/QA default to the mock contract double (Stripe is selectable) in [#662](https://github.com/logyQT/studiq/issues/662); mail follows the same pattern in [#604](https://github.com/logyQT/studiq/issues/604).
- **No hyphens in routes** — all API and frontend routes use `/` segments only.
