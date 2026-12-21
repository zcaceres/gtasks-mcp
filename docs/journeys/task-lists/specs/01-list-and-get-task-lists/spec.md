# Slice 01: List & Get Task Lists

Part of the [Task Lists plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md).

Covers [acceptance criteria](../../acceptance-criteria.md) TL-1, TL-2, TL-6 (read errors).

## Goal

Establish the `src/tasklists/` bounded context and shared `src/integrations/gtasks/mock.ts` for listing **Task Lists**
with validated pagination (`D18`), getting a single **Task List** (including `@default`), mapping upstream Google Tasks
API errors with secret redaction (`D19`, `I6`), and formatting outputs cleanly without `undefined` fields (`D10`).

**Done when:** the tests below pass, and `scenarios/task-lists/01-list-and-get-task-lists.txt` replays cleanly
(`bun run harness run scenarios/task-lists/01-list-and-get-task-lists.txt`).

## Scope

**In:** `TaskListId` nominal type in `src/shared/types.ts`, `src/tasklists/{nouns,ports,verbs,queries}.ts`,
`src/integrations/gtasks/mock.ts`, `cli/commands/{tasklists,gtasks}.ts`, unit tests, and Slice 01 scenario.

**Out:** Creating, updating, and deleting task lists (Slice 02); real `fetch`-based Google Tasks REST client (Slice 03).

## Vocabulary

- **Task List**, **Page**, **Agent**, **CLI User**
- **list task lists**, **get task list**

## What it reads and writes

| Payload | Shape |
|---|---|
| `TaskList` | `{ id: TaskListId, title: string, updated?: string, selfLink?: string, etag?: string }` |
| `TaskListPage` | `{ items: readonly TaskList[], nextPageToken?: string }` |

## Verbs (`src/tasklists/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `validateListTaskListsRequest(input)` | Defaults `maxResults` to `20`, validates integer `1`–`100` and non-blank `pageToken` when supplied (D18) | `maxResults must be an integer between 1 and 100` / `pageToken must not be blank` |
| `validateGetTaskListRequest(input)` | Rejects empty/whitespace-only `taskListId` (D18) | `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D34) |
| `mapTaskListApiError(error, taskListId?)` | Maps upstream HTTP status / `auth` / `timeout` / `network` / `parse` errors to typed `TaskListError` and redacts Bearer/OAuth secrets (D19, D23, I6) | `Task list not found: <id>` / `Unauthorized: Google Tasks API rejected credentials. Run \`gtasks auth login\` to re-authenticate.` / `<redacted auth error>` / `Forbidden: insufficient Google Tasks API permissions` / `Rate limited by Google Tasks API: try again later` / `Google Tasks API rejected request: <redacted>` / `Google Tasks API request timed out after 30s` / `Google Tasks API error: <redacted>` |

## Queries (`src/tasklists/queries.ts`)

| Function | Definition |
|---|---|
| `formatTaskListPage(page)` | Formats a `TaskListPage` cleanly (`No task lists found.` when empty, otherwise count header + `- <title> (id: <id>)` lines + optional `nextPageToken: <token>`) (D10, D18) |
| `formatTaskListDetail(list)` | Formats one `TaskList` as `title:`, `id:`, and optional `updated:` / `selfLink:` lines without `undefined` fields (D10) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `list-task-lists [--max-results <n>] [--page-token <t>]` | domain | Validates request, fetches page from `gtasks` mock, formats cleanly |
| `get-task-list <taskListId>` | domain | Validates ID, fetches task list from `gtasks` mock, formats cleanly |
| `gtasks fail-next <400\|401\|403\|404\|429\|500\|timeout> [detail...]` | world | Injects an upstream failure on the next Google Tasks API call |
| `gtasks clear-lists` | world | Empties all task lists in the Google Tasks mock |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/tasklists/tasklists.test.ts`): `maxResults` defaults & bounds (`0`, `101`, `1.5`, `1`, `100`), blank `pageToken`, blank `taskListId`, upstream error mapping & Bearer/token redaction (`I6`), and `formatTaskListPage` / `formatTaskListDetail`.
- **Scenario:** `scenarios/task-lists/01-list-and-get-task-lists.txt`.
