# Task Lists: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- [`REQUIREMENTS.md`](../../../REQUIREMENTS.md): system terminology, D2, D8, D10, D11, D18, D19, I4, I6.
- `github-archive/` issue `#3` and PRs `#21`, `#26`: task list discovery and full task list CRUD requirements.
- Google Tasks API v1 REST reference (`developers.google.com/workspace/tasks/reference/rest/v1/tasklists`): `list`, `get`, `insert`, `patch`, `delete`, `@default`, `maxResults` (`1`–`100`, default `20`), and `1,024`-character title limit.

## Shape

An **Agent** or **CLI User** lists, retrieves, creates, updates, and deletes **Task Lists**. Pure functions in
`src/tasklists/` validate every request (bounds `1`–`100`, trimmed `1`–`1,024`-char titles, non-blank IDs, local
`@default` delete guard per `I4`), parse/map upstream failures into typed secret-redacted errors (`D19`, `I6`), and
format outputs cleanly without `undefined` noise (`D10`). A shared in-memory mock (`src/integrations/gtasks/mock.ts`)
drives the harness, and a shared lightweight `fetch` REST adapter (`src/integrations/gtasks/client.ts`) talks to Google
Tasks API v1 (`D11`, `D19`).

## Contexts, verbs and queries

Where this journey lives in the code. Each noun is a type in the context's `nouns.ts`. Each verb is a pure function in
its `verbs.ts`, and each derived formatter/query is a pure function in its `queries.ts`.

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/tasklists/` | `TaskList`, `TaskListPage`, `ListTaskListsRequest`, `GetTaskListRequest`, `CreateTaskListRequest`, `UpdateTaskListRequest`, `DeleteTaskListRequest`, `TaskListError` | `validateListTaskListsRequest`, `validateGetTaskListRequest`, `validateCreateTaskListRequest`, `validateUpdateTaskListRequest`, `validateDeleteTaskListRequest`, `mapTaskListApiError` | `formatTaskListPage`, `formatTaskListDetail` | `list-task-lists`, `get-task-list`, `create-task-list`, `update-task-list`, `delete-task-list` |

## External systems

Every system outside ours is mocked in `src/integrations/<system>/`; world commands make it do what the journey needs.

| System | What we need from it | World commands |
|---|---|---|
| `gtasks` | Google Tasks API v1 `tasklists` (`list`, `get`, `insert`, `patch`, `delete`) with fixtures including `@default` and failure injection | `gtasks fail-next <400\|401\|403\|404\|429\|500\|timeout> [detail...]`, `gtasks clear-lists` |

## Slices

Each slice is one capability, wired through every part of the system (harness commands, verbs, ports, mocks) with
a scenario that runs it.

### Done

1. **01 — List & Get Task Lists (Tracer Bullet).** Nominal `TaskListId` in `src/shared/types.ts`, `src/tasklists/{nouns,ports,verbs,queries}.ts`, shared `src/integrations/gtasks/mock.ts`, and harness commands (`list-task-lists`, `get-task-list`, `gtasks`). Covers TL-1, TL-2, TL-6.
   ([spec](specs/01-list-and-get-task-lists/spec.md), `scenarios/task-lists/01-list-and-get-task-lists.txt`)
2. **02 — Create, Update & Delete Task Lists.** Added `validateCreateTaskListRequest`, `validateUpdateTaskListRequest`, `validateDeleteTaskListRequest` (`@default` guard `I4`, 1,024-char title guard `D18`), mock mutations, and harness commands (`create-task-list`, `update-task-list`, `delete-task-list`). Covers TL-3, TL-4, TL-5, TL-6.
   ([spec](specs/02-create-update-delete-task-lists/spec.md), `scenarios/task-lists/02-create-update-delete-task-lists.txt`)
3. **03 — Google Tasks REST Adapter (`tasklists`).** Implemented lightweight native-`fetch` `src/integrations/gtasks/client.ts` (`30s` single-attempt timeout, Zod edge response parsing, typed HTTP error mapping, secret redaction `I6`) for all 5 `tasklists` endpoints with real local `127.0.0.1` HTTP integration tests. Covers live REST conformance for TL-1–TL-6.
   ([spec](specs/03-google-tasks-rest-adapter/spec.md))

### Next

*(All planned slices for `task-lists` are complete.)*

## Deferred

- Read-only mode mutation refusal (`tasks.readonly`, `GTASKS_READ_ONLY`, `--read-only`): deferred to the final `read-only-mode` journey (D17).
- Full-replacement `PUT /users/@me/lists/{tasklist}`: partial `PATCH` satisfies all rename use cases safely (D2, D8).
