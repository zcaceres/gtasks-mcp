# Slice 02: Search & Clear Completed Tasks

Part of the [Tasks plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on [slice 01](../01-list-and-get-tasks/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) TK-3, TK-7 (clear).

## Goal

Add `search tasks` (default `@default`, opt-in `allLists`, `includeCompleted: false`, `maxResults: 20`, case-insensitive
`title`/`notes` matching, exact matched count fixing `#33`; `D8`, `D20`) and `clear completed tasks` (`tasks.clear`,
default `@default`; `D2`, `D8`).

**Done when:** the tests below pass, and `scenarios/tasks/02-search-and-clear-tasks.txt` replays cleanly
(`bun run harness run scenarios/tasks/02-search-and-clear-tasks.txt`).

## Scope

**In:** `validateSearchTasksRequest` and `validateClearTasksRequest` in `src/tasks/verbs.ts`,
`filterTasksByQuery` and `formatSearchResult` in `src/tasks/queries.ts`, `ClearTasksPort` + mock implementation, harness commands
`search-tasks` and `clear-completed-tasks`, unit tests, and Slice 02 scenario.

**Out:** Create/update/move/delete tasks (Slice 03); REST `tasks` endpoints (Slice 04).

## Verbs (`src/tasks/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `validateSearchTasksRequest(input)` | Requires non-blank `query`, defaults to `@default`, `includeCompleted: false`, `maxResults: 20` (`1`–`100`); refuses `allLists: true` with explicit `taskListId` (D20) | `Search query must not be blank` / `Cannot combine allLists with taskListId` / `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D34) / `maxResults must be an integer between 1 and 100` |
| `validateClearTasksRequest(input)` | Defaults `taskListId` to `@default`, rejects blank `taskListId` (D2, D8) | `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D34) |

## Queries (`src/tasks/queries.ts`)

| Function | Definition |
|---|---|
| `filterTasksByQuery(tasks, query, maxResults)` | Case-insensitive substring match against `title` or `notes`, capped at `maxResults` (D8, D20) |
| `formatSearchResult(result, options?)` | Formats matched tasks with exact matched count (`No tasks matching "<query>".` or `Found N matching task(s) for "<query>":`) and appends a truncation note when `result.truncated` is `'scan-cap'` (after `MAX_SEARCH_SCAN_PAGES = 20` pages per list) or `'max-results'` (when `maxResults` stopped search with unread tasks/lists remaining) (D8, D10, D20, D35) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `search-tasks <query> [--list <id>] [--all-lists] [--include-completed] [--max-results <n>]` | domain | Searches tasks in `@default`, explicit list, or all lists and prints exact match count |
| `clear-completed-tasks [--list <id>]` | domain | Clears completed tasks from the specified task list (default `@default`) |

## Tests

- **Example tests** (`src/tasks/tasks.test.ts`): blank query refusal, `allLists` + `taskListId` refusal, case-insensitive `title`/`notes` filtering, `maxResults` cap, exact matched count formatting (`#33`), `validateClearTasksRequest`.
- **Scenario:** `scenarios/tasks/02-search-and-clear-tasks.txt`.
