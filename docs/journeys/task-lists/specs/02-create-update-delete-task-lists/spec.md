# Slice 02: Create, Update & Delete Task Lists

Part of the [Task Lists plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on [slice 01](../01-list-and-get-task-lists/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) TL-3, TL-4, TL-5, TL-6.

## Goal

Add pure validation verbs, mock mutations, and harness commands for `create task list`, `update task list` (`PATCH`),
and `delete task list`, enforcing trimmed `1`–`1,024`-char titles (`D18`) and refusing `@default` deletion locally
before calling Google Tasks API (`I4`).

**Done when:** the tests below pass, and `scenarios/task-lists/02-create-update-delete-task-lists.txt` replays cleanly
(`bun run harness run scenarios/task-lists/02-create-update-delete-task-lists.txt`).

## Scope

**In:** `validateCreateTaskListRequest`, `validateUpdateTaskListRequest`, `validateDeleteTaskListRequest` in
`src/tasklists/verbs.ts`, request types & mutation ports in `src/tasklists/{nouns,ports}.ts`, mock mutations in
`src/integrations/gtasks/mock.ts`, harness commands `create-task-list`, `update-task-list`, `delete-task-list`, unit
tests, and Slice 02 scenario.

**Out:** Real `fetch`-based Google Tasks REST client (Slice 03).

## Vocabulary

- **Task List**
- **create task list**, **update task list**, **delete task list**

## Verbs (`src/tasklists/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `validateCreateTaskListRequest(input)` | Trims `title`; requires `1`–`1,024` chars (D18) | `Task list title must not be empty` / `Task list title must be at most 1024 characters` |
| `validateUpdateTaskListRequest(input)` | Validates non-blank `taskListId` and trimmed `1`–`1,024`-char `title` (D18) | `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D44) / `Task list title must not be empty` / `Task list title must be at most 1024 characters` |
| `validateDeleteTaskListRequest(input)` | Validates non-blank `taskListId` and refuses literal `@default` before calling API (D18, I4) | `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D44) / `Cannot delete the @default task list` |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `create-task-list <title...>` | domain | Validates title, creates task list in `gtasks` mock, prints `created <title> (id: <id>)` |
| `update-task-list <taskListId> <title...>` | domain | Validates ID & title, patches task list in `gtasks` mock, prints `updated <title> (id: <id>)` |
| `delete-task-list <taskListId>` | domain | Validates ID (guarding `@default`), deletes in `gtasks` mock, prints `deleted <taskListId>` |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/tasklists/tasklists.test.ts`): title trimming, empty title refusal, exact `1024`-char boundary vs `1025`-char refusal, blank `taskListId` refusal, `@default` delete refusal (`I4`).
- **Scenario:** `scenarios/task-lists/02-create-update-delete-task-lists.txt`.
