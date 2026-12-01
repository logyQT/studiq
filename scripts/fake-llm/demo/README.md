# Visual walkthrough fixture — chat layout

`DEMO-1640.tour.json` is one conversation that paints every shape the chat renders: a long
Markdown document, three result blocks, a question, a slow stream, a wide table, an inline error
and a provider error. It is not a QA case and no spec reads it. Use it to look at the layout
without a provider key.

## Start

```bash
bun run mock:llm:demo                          # fixture server on 127.0.0.1:4321
bun run env:ensure --profile web               # app + this branch's stack
bun scripts/qa-tenant.ts STU-47 --fresh        # prints the login of each account
```

Put these four values in root `.env.local` before the build, because `model.ts` reads them at
import time:

```
LLM_PROVIDER=fake
LLM_API_KEY=qa-fake-key
LLM_MODEL_NAME=qa-fake
LLM_BASE_URL=http://127.0.0.1:4321/v1
```

Open `/app/ai` as the seeded student and send the messages below in this order.

## The chain

The turn is the position of the request in the conversation, so **the order matters and the text
does not**. A tool round trip (questions, notes, flashcards) asks the model again by itself; a
`finish` or an `ask_user` call ends the turn, so neither needs a send of its own.

| Send | What appears                                                                      |
| ---- | --------------------------------------------------------------------------------- |
| 1    | Markdown document: h1–h3, bold, list, quote, table, code block, math, long token  |
| 2    | Questions block with three questions (mcq, true/false, open), then a short answer |
| 3    | Notes block: three sections, key terms, summary, then a short answer              |
| 4    | Flashcard preview with four cards, then the deck block                            |
| 5    | Question with three options                                                       |
| 6    | A short answer to the question                                                    |
| 7    | A slow stream: wait, then text and the cursor                                     |
| 8    | A seven-column table, a 180-character code line, a nested list                    |
| 9    | Partial text and an inline error row                                              |
| 10   | A chat error alert (HTTP 400 from the provider)                                   |
| 11   | A tool-call error row (the model calls a tool the app does not have), then text   |

The fixture matches on `hasTools: true` only. It is the only fixture in this directory, so any
message in any conversation advances the chain.

## When the chain drifts

A wrong number of sends moves the position, and a turn whose guard fails answers 500, which the
client retries. Reset the counters and start a new conversation:

```bash
curl -X POST http://127.0.0.1:4321/__admin/reset          # counters + journal
curl -s http://127.0.0.1:4321/__admin/journal | jq '.entries[-1] | {outcome, turn, fault}'
```

`GET /__admin/journal/:id` returns the exact bytes the server wrote, which is the fastest way to
see whether the app asked for the turn you expected.
