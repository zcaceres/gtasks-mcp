# Slice 03: Google Tasks REST Adapter (`tasklists`)

Part of the [Task Lists plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on [slice 02](../02-create-update-delete-task-lists/spec.md).

Covers live REST conformance for [acceptance criteria](../../acceptance-criteria.md) TL-1 through TL-6 (D11, D19, I6).

## Goal

Implement the shared lightweight Google Tasks API v1 REST client (`src/integrations/gtasks/client.ts`) over native
`fetch` for all five `tasklists` endpoints (`list`, `get`, `insert`, `patch`, `delete`) with a `30s` per-attempt
timeout, edge Zod response parsing, typed HTTP/timeout/network error mapping, and mandatory Bearer token redaction
(`I6`).

**Done when:** `bun run lint`, `bun run typecheck`, `bun test` (including local `127.0.0.1` HTTP integration tests in
`src/integrations/gtasks/client.test.ts`), and `bun run harness run scenarios` all pass.

## Scope

**In:** `src/integrations/gtasks/client.ts` (`tasklists` ports) and `src/integrations/gtasks/client.test.ts`.

**Out:** `tasks` REST endpoints (added in the `tasks` journey).

## Endpoints & Wire Contract

| Method | Path | Query / Body | Response |
|---|---|---|---|
| `GET` | `/users/@me/lists` | `?maxResults=<n>&pageToken=<t>` | `{ items?: TaskList[], nextPageToken?: string }` |
| `GET` | `/users/@me/lists/{tasklist}` | — | `TaskList` |
| `POST` | `/users/@me/lists` | `{ title }` | `TaskList` |
| `PATCH` | `/users/@me/lists/{tasklist}` | `{ title }` | `TaskList` |
| `DELETE` | `/users/@me/lists/{tasklist}` | — | `204 No Content` / empty `200` |

## Tests

- **HTTP integration tests** (`src/integrations/gtasks/client.test.ts`): all 5 endpoints against a real local `127.0.0.1` server verifying `Authorization: Bearer` header, query params, `POST`/`PATCH`/`DELETE` verbs & bodies, `@default` path handling, never sending a `.`/`..` path segment (`D44`), `204` delete handling, `401`/`404`/`429`/`500` error mapping with Bearer redaction (`I6`), malformed JSON/schema parse refusal, timeouts (`D19`), and bounded retries of rate limits and transient failures (`D33`).
