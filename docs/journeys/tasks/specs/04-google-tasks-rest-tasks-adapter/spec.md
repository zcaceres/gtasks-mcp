# Slice 04: Google Tasks REST Adapter (`tasks`)

Part of the [Tasks plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on
[slice 03](../03-create-update-move-delete-tasks/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) TK-1–TK-8 over real HTTP.

## Goal

Extend `src/integrations/gtasks/client.ts` with all 7 Google Tasks API v1 `tasks` REST endpoints (`list`, `get`,
`insert`, `patch`, `move`, `delete`, `clear`), using native `fetch`, strict Zod edge parsing (including `webViewLink`,
`assignmentInfo`, and `links`), `30s` timeouts per attempt with bounded retries (`D11`, `D19`, `D36`), and secret redaction (`I6`).

**Done when:** all tests in `src/integrations/gtasks/client.test.ts` pass against a local `127.0.0.1` mock HTTP
server, plus `bun run lint`, `bun run typecheck`, `bun test`, and `bun run harness run scenarios` are green.

## Scope

**In:** `listTasks`, `getTask`, `createTask`, `updateTask`, `moveTask`, `deleteTask`, `clearTasks` on
`GTasksRestClient` in `src/integrations/gtasks/client.ts`, strict Zod wire schemas for `Task`, `TaskPage`,
`TaskLink`, and `AssignmentInfo`, and real loopback HTTP integration tests in `src/integrations/gtasks/client.test.ts`.

**Out:** MCP tool/resource wiring (next journey: `mcp-interface`) and CLI wiring (`cli-and-verification`).

## Endpoints (`src/integrations/gtasks/client.ts`)

| Method | HTTP | Path & Query | Notes |
|---|---|---|---|
| `listTasks` | `GET` | `/lists/{tasklist}/tasks?maxResults&showCompleted&showHidden&showDeleted&showAssigned&pageToken&dueMin&dueMax&completedMin&completedMax&updatedMin` | Attaches `taskListId` to each `Task`; preserves `nextPageToken` |
| `getTask` | `GET` | `/lists/{tasklist}/tasks/{task}` | Parses `webViewLink`, `assignmentInfo`, `links` |
| `createTask` | `POST` | `/lists/{tasklist}/tasks?parent&previous` | JSON body `{ title, notes?, due? }` |
| `updateTask` | `PATCH` | `/lists/{tasklist}/tasks/{task}` | Partial JSON patch supporting explicit `null` for `notes`, `due`, `completed` (`D8`, `D21`) |
| `moveTask` | `POST` | `/lists/{tasklist}/tasks/{task}/move?destinationTasklist&parent&previous` | Returns `Task` with `taskListId = destinationTasklist ?? taskListId` (`D22`) |
| `deleteTask` | `DELETE` | `/lists/{tasklist}/tasks/{task}` | Empty response (`204`/`200`) |
| `clearTasks` | `POST` | `/lists/{tasklist}/clear` | Empty response (`204`/`200`) |

## Tests

- **Integration tests** (`src/integrations/gtasks/client.test.ts`): local `127.0.0.1` HTTP server asserting exact
  methods, paths, query parameters, `Authorization: Bearer` headers, `PATCH` `null` clearing JSON body, `move`
  query params (`destinationTasklist`, `parent`, `previous`), `webViewLink`/`assignmentInfo` parsing, and malformed
  payload / error redaction handling.
