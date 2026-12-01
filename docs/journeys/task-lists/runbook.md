# Runbook: Task Lists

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
| `scenarios/task-lists/01-list-and-get-task-lists.txt` | Listing task lists with pagination, getting `@default` and explicit IDs, validation refusals, and upstream error mapping [TL-1, TL-2, TL-6] |
| `scenarios/task-lists/02-create-update-delete-task-lists.txt` | Creating, renaming via patch, deleting non-default lists, refusing `@default` delete (`I4`), and 1,024-char title validation [TL-3, TL-4, TL-5, TL-6] |

```bash
bun run harness run scenarios/task-lists
```

## By hand

### 1. Live Google Tasks List CRUD (after `cli-and-verification` wires `gtasks`)

1. Run `gtasks lists list` and confirm your real Google Task Lists print cleanly without `undefined` fields. [TL-1]
2. Run `gtasks lists create "DD Smoke List"`, note its ID, run `gtasks lists update <id> "DD Smoke List Renamed"`, and verify via `gtasks lists get <id>`. [TL-2, TL-3, TL-4]
3. Run `gtasks lists delete @default` and verify it is refused locally. [TL-5, I4]
4. Run `gtasks lists delete <id>` to clean up the test list. [TL-5]
