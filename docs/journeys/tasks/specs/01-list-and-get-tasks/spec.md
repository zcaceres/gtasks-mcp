# Slice 01: List & Get Tasks + Calendar Due Date

Part of the [Tasks plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md).

Covers [acceptance criteria](../../acceptance-criteria.md) TK-1, TK-2, TK-8 (read errors).

## Goal

Establish the pure `src/tasks/` bounded context with calendar-date **Due Date** normalization (`D10`), safe scoped
`list tasks` validation (`@default`, `includeCompleted: false` → `showCompleted` + `showHidden`, `maxResults: 20`,
server-side filters, `allLists` conflict checks; `D7`, `D22`), `get task` validation, upstream error mapping with
secret redaction (`D19`, `I6`), clean text formatters surfacing `webViewLink` and `assignmentInfo` (`D10`), rich task
fixtures in `src/integrations/gtasks/mock.ts`, and `list-tasks` / `get-task` harness commands.

**Done when:** the tests below pass, and `scenarios/tasks/01-list-and-get-tasks.txt` replays cleanly
(`bun run harness run scenarios/tasks/01-list-and-get-tasks.txt`).

## Scope

**In:** `src/tasks/{nouns,ports,verbs,queries}.ts`, `tasks` read support in `src/integrations/gtasks/mock.ts`,
`cli/commands/tasks.ts`, unit tests, and Slice 01 scenario.

**Out:** `search tasks` & `clear completed tasks` (Slice 02), task mutations & move (Slice 03), real Google Tasks
REST `tasks` endpoints (Slice 04).

## Vocabulary

- **Task**, **Task List**, **Task Status**, **Due Date**, **Assignment Info**, **Page**
- **list tasks**, **get task**

## Verbs (`src/tasks/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `parseDueDate(raw)` | Extracts literal `YYYY-MM-DD` (from `YYYY-MM-DD` or ISO 8601 datetime) without local-timezone drift, verifies real calendar date, returns `YYYY-MM-DDT00:00:00.000Z` (D10) | `Invalid due date "<raw>": expected YYYY-MM-DD or ISO 8601 date` |
| `validateListTasksRequest(input)` | Defaults to `@default`, `includeCompleted: false` (`showCompleted=false, showHidden=false`; when `true`, both `true`), `maxResults: 20` (`1`–`100`); refuses `allLists: true` with explicit `taskListId`; with `allLists: true` reads back an all-lists `pageToken` (D61) and refuses one from another read or with other filters; validates date filters & non-blank `pageToken` (D7, D22) | `Cannot combine allLists with taskListId` / `This pageToken is not from an allLists=true read: …` / `This pageToken is from an allLists=true read: pass allLists=true` / `pageToken was made with other filters: …` / `pageToken is not valid` / `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D44) / `maxResults must be an integer between 1 and 100` / `pageToken must not be blank` / `Invalid <field> timestamp "<raw>": expected YYYY-MM-DD or RFC 3339 timestamp` |
| `validateGetTaskRequest(input)` | Defaults `taskListId` to `@default`, rejects blank `taskListId` or blank `taskId` (D2) | `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D44) / `taskId must not be blank` / `taskId must not be "<. or ..>"` (D44) |
| `mapTaskApiError(error, resourceId?, resourceKind?)` | Maps HTTP `400`/`401`/`403`/`404`/`429`/`5xx`, `auth`, `timeout`, `network`, `parse` into typed `TaskError` with secret redaction, preserving specific `404` resource details (D19, D23, I6) | `Task not found: <id>` / `Task list not found: <id>` / `Unauthorized: Google Tasks API rejected credentials. Run \`gtasks auth login\` to re-authenticate.` / `<redacted auth error>` / `Forbidden: insufficient Google Tasks API permissions` / `Rate limited by Google Tasks API: try again later` / `Google Tasks API rejected request: <redacted>` / `Google Tasks API request timed out after 30s` / `Google Tasks API error: <redacted>` |

## Queries (`src/tasks/queries.ts`)

| Function | Definition |
|---|---|
| `formatTaskPage(page, options?)` | Formats `TaskPage` (`No tasks found.` when empty, otherwise count header + clean single-line task summaries + optional `nextPageToken`) (D10) |
| `formatTaskDetail(task)` | Formats one `Task` as clean `key: value` lines including `webViewLink` & `assignmentInfo`, omitting unset fields (D8, D10) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `list-tasks [--list <id>] [--all-lists] [--include-completed] [--show-assigned] [--show-deleted] [--max-results <n>] [--page-token <t>] [--due-min <d>] [--due-max <d>]` | domain | Validates request, fetches tasks from `gtasks` mock, formats cleanly |
| `get-task <taskId> [--list <id>]` | domain | Validates request, fetches task from `gtasks` mock, formats detail cleanly |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/tasks/tasks.test.ts`): `parseDueDate` (calendar preservation across timezones, leap years, invalid dates like `2026-02-30`), `validateListTasksRequest` defaults & `includeCompleted` → `showCompleted`+`showHidden`, `allLists` conflict refusals, `validateGetTaskRequest`, `mapTaskApiError` redaction, and `formatTaskPage` / `formatTaskDetail` (`webViewLink`, `assignmentInfo`, zero `undefined`).
- **Scenario:** `scenarios/tasks/01-list-and-get-tasks.txt`.
