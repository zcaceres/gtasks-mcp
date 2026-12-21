# Slice 03: Create, Update, Move & Delete Tasks

Part of the [Tasks plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on [slice 02](../02-search-and-clear-tasks/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) TK-4, TK-5, TK-6, TK-7 (delete).

## Goal

Add pure validation verbs, mock mutations, and harness commands for `create task` (title/notes limits, calendar Due
Date, `parent`/`previous`), `update task` (partial `PATCH` without legacy `uri`, explicit `null`/`""` clearing of
`notes` and `due`, `needsAction` clearing `completed`, refusing empty updates; `D8`, `D10`, `D21`), `move task`
(`destinationTasklist`, `parent`, `previous`, top-level first default, self-parent guard; `D22`), and `delete task`.

**Done when:** the tests below pass, and `scenarios/tasks/03-create-update-move-delete-tasks.txt` replays cleanly
(`bun run harness run scenarios/tasks/03-create-update-move-delete-tasks.txt`).

## Scope

**In:** `validateCreateTaskRequest`, `validateUpdateTaskRequest`, `validateMoveTaskRequest`,
`validateDeleteTaskRequest` in `src/tasks/verbs.ts`, request types & mutation ports in `src/tasks/{nouns,ports}.ts`,
mock mutations in `src/integrations/gtasks/mock.ts`, harness commands `create-task`, `update-task`, `move-task`,
`delete-task`, unit tests, and Slice 03 scenario.

**Out:** Real Google Tasks REST `tasks` endpoints (Slice 04).

## Verbs (`src/tasks/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `validateCreateTaskRequest(input)` | Defaults `taskListId` to `@default`, trims `title` (`1`–`1,024`), validates `notes` (`≤ 8,192`), normalizes `due` (`D10`) and `deadline` (`D41`), checks non-blank `parent`/`previous` (D21) | `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D34) / `Task title must not be empty` / `Task title must be at most 1024 characters` / `Task notes must be at most 8192 characters` / `Invalid due date ...` / `Invalid deadline ...` / `parent must not be blank` / `parent must not be "<. or ..>"` (D34) / `previous must not be blank` / `previous must not be "<. or ..>"` (D34) |
| `validateUpdateTaskRequest(input)` | Partial `PATCH` without `uri`; `notes`/`due`/`deadline` `null` or `""` clears (`null`); `status: "needsAction"` sets `completed: null`; refuses empty update (D8, D21, D41) | `At least one field (title, notes, due, deadline, or status) must be provided to update a task` / field validation errors |
| `validateMoveTaskRequest(input)` | Accepts optional `destinationTasklist`, `parent`, `previous`; rejects blank IDs and `parent === taskId` (D22) | `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D34) / `taskId must not be blank` / `taskId must not be "<. or ..>"` (D34) / `destinationTasklist must not be blank` / `destinationTasklist must not be "<. or ..>"` (D34) / `parent must not be blank` / `parent must not be "<. or ..>"` (D34) / `previous must not be blank` / `previous must not be "<. or ..>"` (D34) / `Cannot move a task under itself as parent` |
| `validateDeleteTaskRequest(input)` | Defaults `taskListId` to `@default`, rejects blank `taskListId` or `taskId` | `taskListId must not be blank` / `taskListId must not be "<. or ..>"` (D34) / `taskId must not be blank` / `taskId must not be "<. or ..>"` (D34) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `create-task <title> [--list <id>] [--notes <text>] [--due <date>] [--parent <id>] [--previous <id>]` | domain | Creates task/subtask and prints `created <title> (id: <id>)` |
| `update-task <taskId> [--list <id>] [--title <t>] [--notes <t>] [--clear-notes] [--due <d>] [--clear-due] [--status <needsAction\|completed>]` | domain | Partially updates task via PATCH and prints `updated <title> (id: <id>)` |
| `move-task <taskId> [--list <id>] [--destination-list <id>] [--parent <id>] [--previous <id>]` | domain | Moves task and prints `moved <id> list=<listId> parent=<parent\|none>` |
| `delete-task <taskId> [--list <id>]` | domain | Deletes task and prints `deleted <taskId>` |

## Tests

- **Example tests** (`src/tasks/tasks.test.ts`): title/notes limits, due date normalization, partial PATCH + clearing (`""` and `null`), `needsAction` clearing `completed`, empty update refusal, move combinations & self-parent guard, delete validation.
- **Scenario:** `scenarios/tasks/03-create-update-move-delete-tasks.txt`.
