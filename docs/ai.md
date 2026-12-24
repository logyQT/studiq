# AI System

> Reference for the StudiQ AI chat subsystem: architecture, tools, transport, auth, configuration, testing and debugging.

---

## Architecture

Agent Q is a runtime AI chat session built with the [Vercel AI SDK](https://sdk.vercel.ai) (`streamText()`). It is **not** a persistent database entity: it exists only within one HTTP request.

```
POST /api/v1/ai/chat
  → withAuth() builds the RequestContext
  → requireEntitlement(ctx, 'ai.chat')        — 403 without the entitlement
  → rate limit: 20 requests / 60 s per user
  → parse and validate UI messages
  → monthly, weekly and 5-hour AI windows (max_ai_tokens_per_month) — 429 USAGE_LIMIT_EXCEEDED (detail names the window) when spent
  → streamText(chatModel, systemPrompt, tools)
      stop when the model calls finish or ask_user, or after 30 steps
  → AI SDK UI message stream (reasoning is not sent)
```

The route stores `{ conversationId, requestContext, budget }` in `AsyncLocalStorage` for the whole tool-call stack. `conversationId` is the first message id, or a new UUID. The read and write tools (§ Reading existing content, § Acting on existing flashcard content, § Acting on existing question banks and questions) take the caller's `requestContext` from that store and never accept identity from tool input.

### Key files

| File                                                     | Role                                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------------------- |
| `apps/web/src/app/(backend)/api/v1/ai/chat/route.ts`     | Entry point: auth, entitlement, rate limit, budget, `streamText`            |
| `packages/server/src/agents/system.ts`                   | Agent Q system prompt                                                       |
| `packages/server/src/agents/tools/generic/*.tool.ts`     | The nine generation and utility tools                                       |
| `packages/server/src/agents/tools/read/*.tool.ts`        | The nine read tools for existing flashcards, topics and questions           |
| `packages/server/src/agents/tools/read/shared.ts`        | Read-tool bounds, projection mapping and controller error mapping           |
| `packages/server/src/agents/tools/write/*.tool.ts`       | The sixteen approved write tools for decks, topics, cards and questions     |
| `packages/server/src/agents/tools/write/shared.ts`       | Write-tool batch caps, schemas, idempotency key, rejection hook and tracing |
| `packages/server/src/agents/tools/write/names.ts`        | Pure write-tool names shared with the client                                |
| `packages/server/src/agents/tools/shared.ts`             | Context, error and trace helpers shared by read and write tools             |
| `packages/server/src/agents/tools/generic/url-guard.ts`  | SSRF guard used by `webfetch`                                               |
| `packages/server/src/agents/tools/generic/safe-fetch.ts` | Guarded GET for the tools that read the web: redirects, timeout, size cap   |
| `packages/server/src/ai/model.ts`                        | The single chat model and the `x-opencode-session` header                   |
| `packages/server/src/lib/conversation-context.ts`        | `AsyncLocalStorage` for conversation id and `RequestContext`                |
| `packages/server/src/lib/trace-queue.ts`                 | Fire-and-forget trace write                                                 |
| `packages/server/src/services/agent-trace.service.ts`    | Trace storage in SQLite (`.dev/traces.db`)                                  |
| `packages/server/src/lib/entitlements.ts`                | `requireEntitlement()`                                                      |
| `packages/server/src/services/limits.ts`                 | Daily token budget: `getUsage`, `trackTokenUsage`                           |
| `apps/web/src/hooks/use-ai-chat.ts`                      | Client hook: `useChat`, transport, part-to-transcript mapping               |
| `apps/web/src/components/ai/`                            | Chat screen, flashcard block, question block, tool-call block               |
| `packages/server/src/lib/ai/commands.ts`                 | Slash-command registry and parser, read by the composer and the route       |
| `apps/web/src/components/ai/ai-command-menu.tsx`         | The command menu above the composer                                         |

---

## Tools

The chat route registers thirty-four tools:

| Tool                      | Behavior                                                                                               | Side effect       |
| ------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------- |
| `ask_user`                | Returns a question object with optional options. Stops the stream.                                     | Trace row         |
| `fetch_material`          | Calls `generateText()` with `GENERATE_MATERIAL_PROMPT` to create content.                              | Nested LLM call   |
| `webfetch`                | Fetches the URL through `safeFetchText()` (guarded, bounded).                                          | Outbound HTTP     |
| `extract_concepts`        | Returns the `terms` array that the model supplies in the tool input.                                   | Trace row         |
| `evaluate_quality`        | Grades one learner answer: verdict, feedback and a next-difficulty hint (see below).                   | Nested LLM call   |
| `generate_flashcards`     | Validates cards with `parseFlashcards()` and returns them.                                             | Trace row         |
| `generate_notes`          | Validates notes with `parseNotes()` and returns them (copy-only, nothing stored).                      | Trace row         |
| `generate_questions`      | Validates each question with `TransferQuestionSchema` and returns the valid ones.                      | Trace row         |
| `list_decks`              | Lists or searches readable decks; one bounded page with IDs, names, card counts.                       | Read only         |
| `get_deck`                | Reads one readable deck by ID.                                                                         | Read only         |
| `list_topics`             | Lists or searches readable topics; one bounded page with ID, name, card count and visibility.          | Read only         |
| `list_flashcards`         | Lists or searches readable cards by text, deck IDs, topic IDs or untagged; supports sorting.           | Read only         |
| `get_flashcard`           | Reads one readable card by ID.                                                                         | Read only         |
| `list_question_banks`     | Lists or searches readable question banks.                                                             | Read only         |
| `list_questions`          | Lists or searches readable questions by text, bank or type.                                            | Read only         |
| `get_question`            | Reads one readable question by ID.                                                                     | Read only         |
| `reveal_question`         | Reveals one question through the study-reveal path; records exposure.                                  | Exposure row      |
| `create_deck`             | Creates a personal deck with a name (1-128) and optional description (0-255). Needs approval.          | Deck row          |
| `update_deck`             | Updates a deck's name or description. Needs approval.                                                  | Deck row          |
| `delete_deck`             | Deletes a deck and its cards (cascade). Needs approval.                                                | Deck row          |
| `create_topic`            | Creates a personal topic with a name (1-64). Needs approval.                                           | Topic row         |
| `add_flashcards`          | Adds 1-50 cards (front and back 1-5000) to a deck, optionally with up to 50 topic IDs. Needs approval. | Flashcard rows    |
| `update_flashcard`        | Updates one card's front, back or topic IDs. Needs approval.                                           | Flashcard row     |
| `update_flashcard_topics` | Adds, removes or replaces topics on 1-50 cards with up to 50 topic IDs. Needs approval.                | Flashcard links   |
| `move_flashcards`         | Moves 1-50 cards to another deck. Needs approval.                                                      | Flashcard rows    |
| `delete_flashcards`       | Deletes 1-50 cards. Needs approval.                                                                    | Flashcard rows    |
| `create_question_bank`    | Creates a personal bank with a name (1-128) and optional description (0-255). Needs approval.          | Question bank row |
| `update_question_bank`    | Updates a bank's name or description. Needs approval.                                                  | Question bank row |
| `delete_question_bank`    | Deletes a bank and its questions; refuses a published-assessment bank. Needs approval.                 | Question bank row |
| `add_questions`           | Adds 1-30 questions to a bank with the authoring rules. Needs approval.                                | Question rows     |
| `update_question`         | Updates one question; type and answers travel together. Needs approval.                                | Question row      |
| `move_question`           | Moves one question to another bank. Needs approval.                                                    | Question row      |
| `delete_questions`        | Deletes 1-50 questions and reports skipped entries. Needs approval.                                    | Question rows     |
| `finish`                  | Returns chat text or the final flashcard list. Stops the stream.                                       | Trace row         |

`fetch_material` caps its nested call at the request's remaining hold; a hold that cannot pay returns the
`NESTED_SKIPPED_NOTE` note and calls no model, and a generation cut by its cap ends with the budget marker.

### Study notes (`generate_notes`)

The model writes the notes in the tool call itself (`title`, ordered `sections[{heading, content}]`,
optional `keyTerms[{term, definition}]` and `summary`), the same shape as `generate_flashcards`: the
tool validates and echoes them, it does not call a model. `parseNotes` in `services/ai-utils.ts` is
tolerant (trims, drops a section with neither a heading nor a body and a term without a name, accepts
a JSON string) and runs twice: on the call's arguments in the tool, and on its output in the client
(`notesFromToolOutput` in `lib/ai-notes.ts`), so a stored transcript is read like a fresh one. A call
that leaves neither a section nor a summary answers `{ type: 'error' }` and the model writes it again.

v1 is **copy-only**: there is no notes table and nothing is persisted. `notes-block.tsx` renders the
sections, the key terms and the summary, with a copy button (Markdown, labels in the UI language).
"Make flashcards from these notes" hands the key terms (or the sections, when there are no terms) to
the existing `FlashcardBlock`, which owns the one save path; nothing is written before the user saves
there. The raw tool call is hidden once it succeeded and stays visible while it runs and when it fails.

`ChatMessage.result.type` is the union `ChatResultType` (`'flashcards' | 'notes'`); a new kind of
result is a new member, so the renderer cannot miss it.

### Grading an answer (`evaluate_quality`)

Input: `question`, `userAnswer`, and optionally `expectedAnswer` and a `rubric`. Output:
`{ type: 'evaluation', verdict, passed, feedback, nextDifficulty, graded, tokens }` with `verdict` one of
`correct`, `partial`, `incorrect`, `empty`, `error`. **Only `correct` passes**, so an empty, partial or
failed grading can never read as a pass.

- An empty answer is `empty` and is not sent to a model.
- An answer equal to `expectedAnswer` after normalisation (case, diacritics, punctuation) is `correct` without a model.
- Anything else is one nested `generateText` call (`EVALUATE_ANSWER_PROMPT`; the answer is data, not instructions) that must
  answer with one JSON object. A model error or an answer that does not parse is `error`.
- The nested call adds its usage to the request's settle instead of writing the ledger, so the same
  reservation charges it once. A hold that cannot pay for it returns `graded: 'skipped'`,
  `verdict: 'error'` and `passed: false`; the tokens are returned in `tokens`, and a `length` finish that
  cuts the JSON is skipped the same way.

It is stateless and callable by tutor mode (#1148) and the question flow without a second implementation.

### Study questions (`generate_questions`)

The model writes the questions in the tool call (`type` `mcq` / `true_false` / `open`, `content`, `answers`, `explanation`, `modelAnswer`, `topics`). The tool validates **each** question with `TransferQuestionSchema`, the same schema the bank import uses, so the per-type rules (mcq: 2+ options and 1+ correct; true/false: exactly two options and one correct; open: no options) and the authoring rules of #1173 (an explanation that teaches, never names or quotes an option; a model answer for open items) apply to AI questions exactly as to hand-written ones. The payload has no `bankId` and no difficulty (the column no longer exists).

The tool answers `{ type: 'questions', questions, dropped, issues }` with the questions that passed and, for those that did not, `{ question, field, code }` so the model can rewrite them; when none passes it answers `{ type: 'error' }`. Nothing is saved by the tool: the user reviews the questions and saves them into a bank through the existing import endpoint (`POST /api/v1/questions/banks/:id/import`), so permission checks and plan limits are the endpoint's.

`questions-block.tsx` renders at the full width of the chat column (the message is synthetic, `content: ''`, so `chat-message.tsx` skips the assistant bubble for it). It starts collapsed: one header row with the count, the question types and two actions. **Practise** runs the kept set as a quiz in the chat (`questions-practice.tsx`): the same `QuizQuestionView` card as the real quiz, driven by `useQuizPlayer` (shared with the landing-page demo), with `toQuizQuestions` and `gradePractice` in `lib/ai-questions.ts` mapping and grading it. A closed question scores one point when the chosen option is correct; an open one is never graded (it is outside the score's denominator and shows its model answer as a self-check). The run is client-side practice only: the transcript lives in memory, so no attempt row, stats or quota are written and the result says so. The options of each question are shuffled per run (the model writes the correct one first; `toQuizQuestions(questions, rng)`), and Try again reshuffles; the review list keeps the generated order. **Practise** is a disabled-with-reason control (tooltip) when every question was discarded. **Review** shows the list: the type, the options with the correct ones marked, and the explanation or model answer. The user can discard single questions (practice and save use the kept ones), picks a bank from `GET /api/v1/questions/banks` (the save row is also shown in the collapsed state, never during practice) and saves them with `POST /api/v1/questions/banks/:id/import` (`toImportBody`). The save control is shown only to a user who holds `question.create` (`usePermission`); anyone else can read and practise the questions. Nothing is written before the save, and the raw tool call is hidden once it succeeded (it stays visible while it runs and when it fails). `ChatResultType` gains `'questions'`.

### Reading existing content (#1998)

The read tools in `packages/server/src/agents/tools/read/` let Agent Q look up the caller's existing
flashcard and question content before answering about it or acting on it:

| Tool                  | Input (optional unless noted)                                               | Output                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `list_decks`          | `query`, `cursor`                                                           | `deck_list`: `decks[{id, name, description, cardCount, visibility}]`, `hasMore`, `nextCursor`, `total`                      |
| `get_deck`            | `deckId` (required)                                                         | `deck`: `{id, name, description, cardCount, visibility}`                                                                    |
| `list_topics`         | `query`, `cursor`                                                           | `topic_list`: `topics[{id, name, flashcardCount, visibility}]`, `hasMore`, `nextCursor`, `total`                            |
| `list_flashcards`     | `query`, `deckIds`, `topicIds`, `untagged`, `sortBy`, `sortOrder`, `cursor` | `flashcard_list`: `flashcards[{id, front, back, deckId, deckName, topics[{id, name}]}]`, `hasMore`, `nextCursor`            |
| `get_flashcard`       | `flashcardId` (required)                                                    | `flashcard`: one card in the same shape                                                                                     |
| `list_question_banks` | `query`, `cursor`                                                           | `question_bank_list`: `questionBanks[{id, name, description, questionCount, visibility}]`, `hasMore`, `nextCursor`, `total` |
| `list_questions`      | `query`, `bankId`, `type`, `page`                                           | `question_list`: `questions[]`, `page`, `hasMore`, `total`                                                                  |
| `get_question`        | `questionId` (required)                                                     | `question`: one question                                                                                                    |
| `reveal_question`     | `questionId` (required), `includeCorrectOptions`                            | `question_answer`: `questionId`, `questionType`, `explanation`, `modelAnswer`, `correctOptionIds`                           |

Every list asks the existing controller for at most `READ_PAGE_SIZE` (20) rows and cuts the answer to
20 again, so a controller that returns more cannot flood the model context. Cursor lists answer
`hasMore` and `nextCursor`; `list_questions` answers `page` and `hasMore` from `total`. A failure is
a structured `{ type: 'error', error: <AppErrorCode> }` (for example `NOT_FOUND`, `FORBIDDEN`,
`UNPROCESSABLE_ENTITY`), never a raw database error or message.

The data-access rule is: **a tool never imports a Supabase client and never queries a table.** A read
tool calls the existing controller with the caller's `RequestContext` from `conversationStorage`
(`currentRequestContext()` in `shared.ts`) and never accepts a user, organisation or account type from
tool input. The controller and service therefore apply the normal RBAC scope, active organisation,
group sharing, soft-delete filter and assessment seal. A direct ID read of content the caller cannot
read answers `NOT_FOUND`. The controller already projects question rows through the answer-key rules:
`explanation`, `is_correct` and `model_answer` are absent from a reader's payload and present only
when the caller holds the key; the read tool never adds or invents them. A reveal goes only through
`questionController.studyReveal()`, so a sealed item answers `NOT_FOUND` and a key render records its
exposure event.

Generated flashcard and question saving stays **client-side** through authenticated routes
(`POST /api/v1/flashcards/decks`, `POST /api/v1/flashcards/batch/create`, the bank import route),
which apply the normal RBAC checks. Changes to existing decks and cards go through the approved
write tools (§ Acting on existing flashcard content), and changes to existing question banks and
questions go through the approved write tools (§ Acting on existing question banks and questions).
Both call the same controllers and services. The system prompt tells the model to resolve a name to an ID first, ask which item when a match is
ambiguous, page with the cursor, never invent IDs or content, and use `reveal_question` only when
the user asks to see an answer.

### Acting on existing flashcard content (#1999)

Nine write tools in `packages/server/src/agents/tools/write/` let Agent Q change the caller's
existing decks, topics and cards. Every tool declares `needsApproval: true`, calls the existing controller
with the caller's `RequestContext` from `conversationStorage`, and answers one discriminated output
or `{ type: 'error', error: <AppErrorCode> }`:

| Tool                      | Input                                                                                    | Output                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `create_deck`             | `name` (trimmed, 1-128), optional `description` (0-255)                                  | `deck_created`: `deck{id, name, description, cardCount, visibility}` |
| `update_deck`             | `deckId`, optional `name` (trimmed, 1-128), optional `description` (0-255); at least one | `deck_updated`: `deck`                                               |
| `delete_deck`             | `deckId`                                                                                 | `deck_deleted`: `deckId`                                             |
| `create_topic`            | `name` (trimmed, 1-64)                                                                   | `topic_created`: `topic{id, name}`                                   |
| `add_flashcards`          | `deckId`, `cards[{front, back}]` 1-50, text 1-5000, optional `topicIds` 0-50             | `cards_added`: `deckId`, `added`, `flashcardIds`                     |
| `update_flashcard`        | `flashcardId`, optional `front`/`back` 1-5000, optional `topicIds` 0-50; at least one    | `flashcard_updated`: `flashcardId`, `front`, `back`                  |
| `update_flashcard_topics` | `flashcardIds` 1-50, `topicIds` 0-50, `operation` `add`/`remove`/`set`                   | `flashcard_topics_updated`: `updated`, `operation`                   |
| `move_flashcards`         | `sourceDeckId`, `targetDeckId`, `flashcardIds` 1-50                                      | `cards_moved`: `moved`, `sourceDeckId`, `targetDeckId`               |
| `delete_flashcards`       | `flashcardIds` 1-50                                                                      | `cards_deleted`: `deleted`                                           |

`create_deck` never sends visibility or group links, so the new deck is always personal.
`create_topic` sends `visibility: personal` explicitly, so a teacher's group scope cannot share the
new topic with a class; the system prompt tells the model to call `list_topics` first and reuse an
existing topic when it fits. `delete_deck` uses the existing controller delete path: the deck's cards
delete by the existing cascade and every existing guard stays in place. `move_flashcards` sends
`sourceDeckId` and `targetDeckId` to `batchMove`; the existing service moves any listed updatable
card, the same as the HTTP route. `update_flashcard` with only `topicIds` reaches the service's
topic-only update path, which replaces the card's topic links and skips the empty scalar card update.
`update_flashcard_topics` calls `flashcardController.batchTopics`; a `set` with `topicIds: []` clears
the selected cards' topics, and the service checks `flashcard.update` on every listed card.

**Approval flow.** The first stream emits `tool-approval-request` and does not call `execute`. The
chat UI shows Approve and Reject controls from `ToolApprovalBlock` with the action summary. The
client `useChat` sets `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses`
and sends the answer with `addToolApprovalResponse`. The follow-up POST runs inside the route's
`conversationStorage` context: an approved call executes once and returns its result to the model;
a rejected call emits `tool-output-denied`, never runs `execute`, and gives the model an
execution-denied tool result. The system prompt tells the model to report a rejected change as
cancelled. A write error keeps its existing code (for example `FORBIDDEN`, `NOT_FOUND`,
`UNPROCESSABLE_ENTITY`, `USAGE_LIMIT_EXCEEDED`), a thrown `AppError` keeps its code, and any other
throw becomes `INTERNAL_SERVER` with no message text. `TUTOR_TOOLS` stays
`['ask_user', 'evaluate_quality']`, so tutor mode cannot write.

**Batch cap and idempotency.** `add_flashcards`, `update_flashcard_topics`, `move_flashcards`,
`delete_flashcards` and `delete_questions` cap their card lists at `WRITE_BATCH_MAX` (50) in both
the input schema and the `execute` guard. `add_flashcards`, `update_flashcard` and
`update_flashcard_topics` also cap `topicIds` at 50 before any controller call. A count outside
the cap returns `UNPROCESSABLE_ENTITY` before any controller call, so no partial write happens;
the model splits a larger request into batches. `add_flashcards` derives a UUID-shaped idempotency
key from a SHA-256 of `userId:toolCallId` and passes it to `bulkCreate`; a retry of the same
approved tool call uses the same `flashcard_batch_keys` entry and writes the batch once, while a
new model call gets a new key.

**Data access.** Write tool modules import no Supabase client and call no table or RPC. They call
the existing flashcard, topic, deck and question controllers with the stored `RequestContext`, which re-checks RBAC,
organisation scope and plan limits at execution time. No tool input accepts a user or organisation
identity. The chat route's `onStepFinish` `tool_call` trace for a write tool carries only IDs,
counts, operation and field-presence flags (`hasTopicIds` included), never card text, topic names,
deck names or descriptions. The
`experimental_onStepStart` step trace keeps its existing `promptPreview` of the last message.

**Cache invalidation.** `successfulWriteCallIds` in `apps/web/src/lib/ai-mutation-tools.ts` finds
write-tool parts with `output-available` and a non-error output. On a new ID, `useAiChat`
invalidates `flashcardKeys.all` (`['flashcards']`), `topicKeys.all` (`['topics']`),
`questionKeys.all` (`['questions']`) and `usageKeys.all` (`['me', 'usage']`). Denied, failed and
error-coded calls invalidate nothing. The existing `aiKeys.usage` invalidation on finish stays
unchanged.

### Acting on existing question banks and questions (#2000)

Seven more write tools in `packages/server/src/agents/tools/write/` let Agent Q change the caller's
existing question banks and questions. Every tool declares `needsApproval: true`, calls an existing
controller with the caller's `RequestContext` from `conversationStorage`, and answers one
discriminated output or `{ type: 'error', error: <AppErrorCode> }`:

| Tool                   | Input                                                                                                                                                  | Output                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `create_question_bank` | `name` (trimmed, 1-128), optional `description` (0-255)                                                                                                | `question_bank_created`: `bank{id, name, description, questionCount, visibility}` |
| `update_question_bank` | `bankId`, optional `name`/`description`; at least one                                                                                                  | `question_bank_updated`: `bank`                                                   |
| `delete_question_bank` | `bankId`                                                                                                                                               | `question_bank_deleted`: `bankId`                                                 |
| `add_questions`        | `bankId`, `questions[1..30]` with the import shape without topics                                                                                      | `questions_added`: `bankId`, `added`                                              |
| `update_question`      | `questionId`, optional `type`, `content` (1-255), `answers` (max 10), `explanation`, `modelAnswer` (max 2040); at least one; type and answers together | `question_updated`: `questionId`, `questionType`, `content`, `bankId`             |
| `move_question`        | `questionId`, `targetBankId`                                                                                                                           | `question_moved`: `questionId`, `targetBankId`                                    |
| `delete_questions`     | `questionIds[1..50]`                                                                                                                                   | `questions_deleted`: `deleted`, `skipped[{id, reason}]`                           |

`create_question_bank` never sends visibility, group links or question IDs, so the bank is personal.
`update_question_bank` and `delete_question_bank` use the existing bank controller paths: a missing
or foreign bank is `NOT_FOUND` or `FORBIDDEN`, a bank bound to a non-draft assessment answers
`CONFLICT` and stays, and deleting a bank deletes its questions. `add_questions` delegates to
`questionTransferController.importQuestions`: the whole batch is validated before the single atomic
`import_bank_questions` RPC, and the bank's own organisation drives the `max_questions` plan check.
`move_question` calls `questionController.update(questionId, { bankId }, ctx)`; the question service
skips an empty scalar PATCH so a bank-only (or topic-only) update reaches the bank link.

**Question authoring rules and caps.** `add_questions` uses `TransferQuestionWriteSchema`, the import
question shape without topics with the same answer and authoring checks from the shared type
contract (`packages/server/src/lib/question-types.ts`): `mcq` (two or more options, at least one
correct), `true_false` (exactly two options, exactly one correct), `open` (no options, with a model
answer) and `spelling` (one or more accepted spellings, every one marked `isCorrect: true`). A
choice item needs an explanation of at least 80 characters that never names or quotes an option; a
`spelling` item has an optional explanation as feedback; an `open` item needs a model answer. A
validation failure writes no row. The tool schema and the `execute` guard cap an add at
`QUESTION_ADD_MAX` (30) and a delete at `WRITE_BATCH_MAX` (50); a larger batch answers
`UNPROCESSABLE_ENTITY` before any controller call. `update_question` requires `type` and `answers`
together and applies the same shared contract answer rules, a stricter tool contract than the HTTP
`UpdateQuestionSchema` (left unchanged for legacy edits); the question service still checks the
authoring rules on the merged item. `delete_questions` uses the existing batch-delete path: a
partial batch returns `deleted` and `skipped`, and a batch with no deletable question answers
`FORBIDDEN` through `runWrite`'s `reject` hook. An unknown skipped reason is never invented
(`INTERNAL_SERVER`).

**Answer-key boundary.** No write tool returns `explanation`, `modelAnswer` or `isCorrect`.
`update_question` maps the controller payload to the four non-key fields even when the controller
included the key for the author. Answer keys stay readable only through `get_question` and
`reveal_question`, with the existing key rules.

**Approval, data access and traces.** The approval flow is the one from #1999: the first stream emits
`tool-approval-request` and never calls `execute`; an approved continuation runs once; a rejected one
emits `tool-output-denied` and gives the model an execution-denied tool result. The question tool
modules import no Supabase client and call no table or RPC; caller identity, organisation and plan
come only from `conversationStorage`. The route's `traceToolInput` keeps `bankId`, `questionId` and
`targetBankId`, the add/delete counts, `update_question`'s `answerCount`, and the field-presence flags
`hasName`, `hasDescription`, `hasType`, `hasContent`, `hasAnswers`, `hasExplanation` and
`hasModelAnswer`; it never carries question text, answer text, explanation, model answer, name or
description. Tool-level traces hold only IDs, counts and presence flags as well.

**Cache invalidation.** `invalidateAiMutationQueries` now invalidates `questionKeys.all` beside
`flashcardKeys.all` and `usageKeys.all`, so bank lists, question lists and details refresh after a
question write. `successfulWriteCallIds` recognises the new tools through `isWriteToolName`.

---

## Attachments (material)

The composer's paperclip sends a file as material for the model (#1153). The file is read **in memory and dropped**:
no bucket, no table, nothing to sweep.

- `POST /api/v1/ai/material/upload` (multipart `file`, `withAuth`, `requireEntitlement('ai.chat')`) answers
  `{ name, content, length }`. Over `MATERIAL_MAX_BYTES` (128 KB, well below the 50 MB media cap) it answers 413,
  checked from `Content-Length` before the body is buffered and again on the file. A file it cannot read answers 422 with
  the reason as a validation code on `file`: `MATERIAL_UNSUPPORTED_TYPE`, `MATERIAL_NOT_TEXT`, `MATERIAL_EMPTY`.
- `packages/server/src/lib/ai/material.ts` is the seam: `MaterialProcessor.toText(bytes)` returns
  `{ content, length }` or `{ error }`, and `MATERIAL_PROCESSORS` maps what the **bytes** are (`text`, `image`,
  `audio`) to a processor. The declared `Content-Type` is never used: an image named `notes.txt` is still an image
  (`sniffMimeType`), and a name outside `.txt` / `.md` / `.markdown` is not read as text. Only text has a
  processor; an image or audio signature answers `UNSUPPORTED_TYPE`. PDF and DOCX are out of scope (no
  extraction dependency), so the picker offers only the three text types (`MATERIAL_ACCEPT`).
- The client uploads first, then sends the message with the user's text and the material as two text parts
  (`materialPartText` in `lib/ai-material.ts`). The bubble shows the user's text and a file chip, not the material. An
  upload that fails throws before anything is sent: the composer puts the typed text back, the file stays attached,
  and a toast names the reason (`AiChatPage.material_*`).
- A tool's own model call never reaches the route's `onFinish` total. `admitNestedCall`
  (`lib/ai/nested-usage.ts`) takes hold inside the request's budget, caps the nested output at what the
  hold can pay, and `settleNestedCall` adds the usage to the request's one settle; `fetch_material` and
  `evaluate_quality` use it. A refused hold returns a stated note and calls no model. The tool writes no
  ledger row.

## Slash commands

A message that starts with a command (`/explain photosynthesis`) is a command. One registry,
`packages/server/src/lib/ai/commands.ts`, is read on both sides; it is data and pure functions
only, with no imports, because the client bundles it (a tool object in it would pull
`node:async_hooks` into the bundle, so a command that needs a tool names it as a string).

| Side     | What it does                                                                                                                                                                                                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Composer | Opens a menu when the text is only a command name (`/`, `/ex`), filters it, and closes it once a space follows. Arrows move, Tab and Enter pick, Escape dismisses it for the text typed so far. The text field keeps the focus, and an input method confirming a candidate with Enter neither picks nor sends. |
| Route    | Derives the command from the **last message** of the stored transcript on every request and adds its instruction to the system prompt. No new endpoint.                                                                                                                                                        |

The transcript is never rewritten: the user sees `/explain photosynthesis`, and the model gets that
same text as the last user message, plus the instruction in the system prompt. Because the route
derives it from the transcript, a retry (`regenerate()`, which re-sends the stored messages with no
options) behaves like the first send, and a command applies to its own turn only.

A command is `{ name, descriptionKey, argumentHintKey, policy }`. Names stay English in every locale; the
description and the hint are keys under `AiChatPage` in both catalogs. A policy is one of three kinds, and
both carry a `template` (`{args}` is replaced by the text after the command) and an `emptyTemplate` (used
without one):

| Kind      | What the route does                                                                                                                                     | Commands               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `prompt`  | Adds the instruction to the system prompt; the model answers in text                                                                                    | `/explain`, `/summary` |
| `tool`    | Adds the instruction **and** forces `toolName` on the first step only (`prepareStep`), then the model chooses again                                     | `/quiz`                |
| `session` | Adds nothing by itself: the route reads the session off the stored transcript every turn (`lib/ai/tutor.ts`) and picks the prompt and the tools from it | `/tutor`               |

A `tool` policy never uses a top-level `toolChoice` (it would repeat on every step and loop to the step cap),
and `forceWithoutArgs: false` makes a command that needs a topic ask for it instead of forcing the tool on
nothing (`/quiz` alone). A forced tool is named as a string and must be one of the route's `chatTools`
(`isChatTool`). `/summary` summarises the text after it, or the conversation when there is none; the greeting
chips "Summarize notes" and "Explain a concept" send `/summary` and `/explain` for real.

### The greeting chips (#1214)

Two chips send a command, so the model writes its own turn. The other two — "Help me study..." and
"Create flashcards" — answer locally with a question ("What topic should the flashcards be about?").
That local exchange stays in the request as history, and this is the decision:

- The chip label is not an instruction. "Create flashcards" says nothing about what to do with the
  next message, and the composer sends the bare answer ("biologia").
- The local question is the only thing that gives that answer a task. Without it the model guesses,
  or asks again and the user pays a second turn.
- The other option — keep the exchange in the UI and send the model only the user's messages — is
  worse for that reason: it removes the turn the answer depends on.

The cost is a few tens of tokens in every later request of that conversation, and no model call for
the local turn. The chip table lives in `lib/ai-chat-suggestion.ts`. Three guards pin it:
`__tests__/unit/lib/ai-chat-suggestion.test.ts` (which chip is which), the "greeting chip turn as
history" case of `__tests__/integration/ai-chat-command.test.ts` (the local turn reaches the model),
and the "local chip answers with no model call" case of `__tests__/e2e/ai-assistant.spec.ts` (the
click sends no request and the transcript is the chip, the answer, then the user's word).

**Not the global search shortcut.** A bare `/` outside a text field opens the global search. Inside
the composer (a text field) the shortcuts do not fire, so `/` starts the command menu there.

To add a command: add an entry to `SLASH_COMMANDS`, add its two message keys in `pl` and `en`, and extend
`__tests__/unit/lib/ai-commands.test.ts` and the cases of `__tests__/integration/ai-chat-command.test.ts`.

## Tutor mode (`/tutor`)

`/tutor [topic or text]` starts a tutoring session (#1148): one question at a time over the material, each answer graded, a
closing summary after `TUTOR_QUESTIONS` (5). There is **no mode field in the request and no server-side state**: a session is
what the stored transcript says. It starts at the last user message that begins with `/tutor`, and its progress is the number of
assistant turns since (`tutorSessionOf`): one turn grades an answer and puts the next question, whether or not the model calls
`ask_user` for it. A retry (`regenerate()` re-sends the transcript with no options) lands in the same session at the same
question, which a body-only field would lose. The chat itself is client-only (`useChat`, no persistence), so a page reload
starts from the greeting and drops the session with the rest of the transcript. A later `/tutor` starts a new session.

- The route uses `tutorSystemPrompt` (the shared base and rules, not the flashcard, note and question paths) plus
  `tutorInstruction(session)` for this turn, and `activeTools` limits the model to `ask_user` and `evaluate_quality`.
- Every turn is one of: ask which topic (no material given; that question is not one of the five), put question 1, grade the
  answer with `evaluate_quality` and put the next question following its next-difficulty hint, or grade the last answer and end
  with a summary. `ask_user` ends the turn, so the learner answers in the composer.
- The material is what follows `/tutor`, including the text of an attached file (a second part of the message).
- Rate limit and the AI usage windows are the route's, for every mode. The grading's nested call is metered (#1149).

## Adding a tool

1. Create `packages/server/src/agents/tools/generic/<name>.tool.ts`:

```typescript
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';

export const myTool = tool({
  description: 'What the tool does',
  inputSchema: z.object({ input: z.string() }),
  execute: async ({ input }) => ({ result: input }),
});
```

2. Import it in `apps/web/src/app/(backend)/api/v1/ai/chat/route.ts` and add it to the `chatTools`
   object. A read tool lives under `packages/server/src/agents/tools/read/` and a mutating tool
   under `packages/server/src/agents/tools/write/` with `needsApproval: true`; both call an existing
   controller with the caller's `RequestContext` from `conversationStorage` and never import a
   Supabase client or accept a caller identity from input.
3. If the tool must end the turn, add `hasToolCall('<name>')` to `stopWhen`.
4. Add a test in `__tests__/unit/agents/tools/`.

There is no sub-agent registry and no barrel file. The chat route is the only place that assembles the tool set.

---

## Stream transport

The route returns an AI SDK **UI message stream** through `toUIMessageStreamResponse({ sendReasoning: false })`. It is not hand-written SSE. Text and tool parts arrive as message parts.

`apps/web/src/hooks/use-ai-chat.ts` uses `useChat` with `DefaultChatTransport({ api: '/api/v1/ai/chat' })` and maps parts to the transcript:

- `text` parts become assistant text messages.
- `tool-<name>` parts become tool-call rows with a label. A `dynamic-tool` part is folded into `tool-<name>`.
- A completed `generate_flashcards` result is buffered and rendered as a read-only preview.
- `ask_user` renders a question block. If a preview is buffered, the preview is emitted first.
- `finish` renders the final flashcard block or the chat text.

The model's reasoning never reaches the browser. The route sets `sendReasoning: false`, so prompt text and its jailbreak surface stay server-side. The fake inference server still emits `reasoning_content` so a spec can prove that the client drops it.

---

## Auth and security

### Request gate

`POST /api/v1/ai/chat` is wrapped in `withAuth()`, so the handler receives the full `RequestContext`. The handler then:

1. calls `requireEntitlement(ctx, 'ai.chat')` first, so a caller without the entitlement gets 403 before any other check;
2. applies a per-user rate limit of 20 requests per 60 seconds (`createRateLimiter`, in-memory, per server process);
3. validates the request body and the UI messages;
4. rejects the request with `USAGE_LIMIT_EXCEEDED` when any usage window is spent, naming the window in `detail`;
5. streams the answer and records the turn's token usage in `onFinish`.

`GET /api/v1/ai/usage` has the same `ai.chat` gate and returns the caller's current usage.

The account type is not a gate. Access is the `ai.chat` entitlement, so no persona is admitted or refused by type.

### Posture

| Aspect                             | Status                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| Agent tools access the database    | No direct query. Read and write tools call controllers/services with the request context.     |
| Flashcard saving goes through RBAC | Yes. The client calls the normal flashcard routes; approved write tools call the controllers. |
| RLS                                | Enabled on every public table. New tables enable RLS in their own migration.                  |
| SSRF protection on `webfetch`      | Yes. `assertSafeExternalUrl()` blocks non-HTTP(S), private, loopback and link-local targets.  |
| Account access                     | Gated by the `ai.chat` entitlement, not by account type.                                      |

`webfetch` resolves DNS itself and fails closed when resolution fails. It blocks a public hostname that resolves to a private address. There is no domain allowlist.

`safeFetchText()` (`safe-fetch.ts`) is the fetch behind it and behind any tool that reads the web. It follows redirects itself (`redirect: 'manual'`, at most five) and runs every hop through `assertSafeExternalUrl()`, so a public URL that redirects to `169.254.169.254` or to a host that resolves to a private address is refused before it is requested. The whole exchange, body included, is bounded to ten seconds, and the body is cut at 512 KB (`truncated: true` in the result) instead of being buffered whole.

### Architectural constraints

1. Tools never query the database directly. Read and write tools call the existing controllers/services with the caller's `RequestContext`; saving generated content goes through client-side API calls with RBAC.
2. Agent sessions are stateless. The only request state is the `AsyncLocalStorage` entry.
3. Every tool declares a Zod `inputSchema`.
4. The chat route runs inside `withAuth()` and passes the `RequestContext` to the tool stack.
5. Both AI endpoints use the `ai.chat` entitlement gate.

---

## Configuration

### LLM model

`packages/server/src/ai/model.ts` defines one `chatModel` for every AI call. There are no per-agent model overrides.

| Variable               | Default                                      | Purpose                                             |
| ---------------------- | -------------------------------------------- | --------------------------------------------------- |
| `LLM_PROVIDER`         | `opencode-go`                                | Provider name                                       |
| `LLM_API_KEY`          | —                                            | API key                                             |
| `LLM_MODEL_NAME`       | `mimo-v2.6-flash`                            | Model identifier                                    |
| `LLM_BASE_URL`         | `https://opencode.ai/inference/go/openai/v1` | OpenAI-compatible endpoint                          |
| `LLM_REASONING_EFFORT` | unset (provider default)                     | `low`, `medium` or `high`; other values are ignored |

`LLM_BASE_URL` drops a trailing `/chat/completions`.

Every inference call carries `x-opencode-session`: the chat conversation id when there is one, a process-scoped id otherwise. OpenCode Go routes and caches on this header and rejects calls without it (`400 MissingSessionID`). A conversation id that is not a plain token is replaced by a stable FNV-1a digest.

`model.ts` reads the `LLM_*` values at import time, so set them before the server starts.

---

## Testing

| Type        | Location                                                                                                                                                                     | Contents                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Unit        | `__tests__/unit/agents/tools/`, `__tests__/unit/api/ai-chat-route.test.ts`, `__tests__/unit/lib/ai-mutation-tools.test.ts`, `__tests__/unit/app/chat-message-layout.test.ts` | Tool behavior, approval flow, URL guard, route budget, wire options, invalidation and approval controls |
| Integration | `__tests__/integration/ai-flashcard-actions.test.ts`, `__tests__/integration/ai-question-actions.test.ts`                                                                    | Approved, rejected and refused flashcard and question writes through the route and DB                   |
| E2E         | `__tests__/e2e/ai-assistant.spec.ts`                                                                                                                                         | Routes, reset, plan gate, deck context                                                                  |
| QA          | `__tests__/qa/AI/`                                                                                                                                                           | `STU-47`, `STU-48`, `STU-49`, `STU-57`, `STU-58` against the fake inference server                      |

```bash
bunx vitest run __tests__/unit/agents/
bun run test:e2e __tests__/e2e/ai-assistant.spec.ts
```

The QA cases use the fake inference server. Add a fixture in `scripts/fake-llm/cases/<CASE>.<slug>.json` and a spec in `__tests__/qa/AI/`; the engine does not change. Then run:

```bash
bun run mock:llm
bun run test:qa __tests__/qa/AI
```

The engine, fixture format and fault cases are described in [`docs/ai/fake-inference-server.md`](ai/fake-inference-server.md).

---

## Debugging

- **Trace storage:** `packages/server/src/services/agent-trace.service.ts` writes each event to SQLite at `.dev/traces.db` (`bun:sqlite`). `enqueueTrace()` calls it fire-and-forget; `agentTraceService.log()` returns `null` when the write fails.
- **Dev endpoint:** `GET /api/v1/dev/traces`. It returns 403 unless `NODE_ENV=development`, and it requires a session. Filters: `serverSessionId` (`current` by default, `all` for every session), `conversationId`, `eventType`, `label`, `agentName`, `limit`, `offset`, `sort`.
- **Trace events:** `streamText start`, each step start, each tool call, each step response, `streamText finish`, and `trackTokenUsage failed`. Rows carry the conversation id, agent name, token counts and finish reason.
- **Logs:** the OTel logger in `packages/server/src/lib/log.ts` (`log`/`warn`/`error`). Records carry the active trace id and fall back to `console` when the OTel pipeline is off.
