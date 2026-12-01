# Runbook: Tasks

How a person, or an agent, walks the journey by hand: what needs eyes, a browser, a real sandbox or a judgment
call. Everything that can be scripted is a scenario, listed below; the [acceptance criteria](acceptance-criteria.md)
each step shows are in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

Every external system is mocked in memory and starts from its fixtures; `reset` starts again.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/tasks/01-list-and-get-tasks.txt` | Scoped `@default` list defaults, `includeCompleted` (`showCompleted` + `showHidden`), `showAssigned`, `dueMin`/`dueMax`, `allLists` + conflicts, `get-task` with `webViewLink` & `assignmentInfo` [TK-1, TK-2, TK-8] |
| `scenarios/tasks/02-search-and-clear-tasks.txt` | Scoped & cross-list case-insensitive search with accurate match counts (`#33`) and `clear completed tasks` [TK-3, TK-7] |
| `scenarios/tasks/03-create-update-move-delete-tasks.txt` | Creating tasks/subtasks with calendar Due Date, partial PATCH updates with field clearing & status transitions, moving across lists & nesting, and deleting tasks [TK-4, TK-5, TK-6, TK-7] |

```bash
bun run harness run scenarios/tasks
```

## By hand

### 1. Live Google Tasks CRUD, Move & Clear (after `cli-and-verification` wires `gtasks`)

1. Run `gtasks tasks list` and verify only active tasks from `@default` appear cleanly. [TK-1]
2. Run `gtasks tasks create "DD Smoke Task" --due 2026-12-31 --notes "hello"`, then `gtasks tasks get <id>` and verify the calendar due date and `webViewLink`. [TK-2, TK-4]
3. Run `gtasks tasks update <id> --notes "" --due "" --status completed` and verify fields clear cleanly via `PATCH`. [TK-5]
4. Run `gtasks tasks move <id> --destination-list <otherListId>`, then `gtasks tasks delete <id> --list <otherListId>`. [TK-6, TK-7]
