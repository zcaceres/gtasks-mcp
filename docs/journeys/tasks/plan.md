# Tasks: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- [`REQUIREMENTS.md`](../../../REQUIREMENTS.md): system terminology, D2, D7, D8, D10, D11, D19, D20–D22, I6.
- [legacy/src/Tasks.ts](../../../legacy/src/Tasks.ts) & `github-archive/` issues `#2`, `#13` and PRs `#21`, `#25`, `#33`, `#36`: partial `patch` updates, `list` scoping, `search` match count bug, `webViewLink`, and due date normalization.
- Google Tasks API v1 REST reference (`developers.google.com/workspace/tasks/reference/rest/v1/tasks`): `list` filters (`showCompleted`, `showHidden`, `showDeleted`, `showAssigned`, `dueMin`, `dueMax`, `completedMin`, `completedMax`, `updatedMin`), `insert`/`move` (`parent`, `previous`, `destinationTasklist`), `patch`, `delete`, `clear`, `webViewLink`, `assignmentInfo`, and field limits (`title` ≤ 1,024; `notes` ≤ 8,192).

## Shape

An **Agent** or **CLI User** lists, gets, searches, creates, updates, moves, deletes, and clears Google **Tasks**.
Pure functions in `src/tasks/` validate every request, parse calendar-date **Due Dates** without local-timezone drift
(`D10`), enforce safe defaults (`@default`, `includeCompleted: false`, `maxResults: 20`; `D7`, `D20`), handle explicit
field clearing (`""`/`null` → `null` in `PATCH`; `D21`), guard `move` & `allLists` combinations (`D22`), map upstream
failures with secret redaction (`D19`, `I6`), and format tasks cleanly with `webViewLink` & `assignmentInfo` (`D10`).
The shared `src/integrations/gtasks/{mock,client}.ts` backs both the harness and live REST execution.

## Contexts, verbs and queries

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/tasks/` | `Task`, `TaskStatus`, `DueDate`, `AssignmentInfo`, `TaskPage`, `TaskSearchResult`, `TaskError`, request types | `parseDueDate`, `validateListTasksRequest`, `validateGetTaskRequest`, `validateSearchTasksRequest`, `validateCreateTaskRequest`, `validateUpdateTaskRequest`, `validateMoveTaskRequest`, `validateDeleteTaskRequest`, `validateClearTasksRequest`, `mapTaskApiError` | `filterTasksByQuery`, `formatTaskPage`, `formatTaskDetail`, `formatSearchResult` | `list-tasks`, `get-task`, `search-tasks`, `create-task`, `update-task`, `move-task`, `delete-task`, `clear-completed-tasks` |

## External systems

| System | What we need from it | World commands |
|---|---|---|
| `gtasks` | Google Tasks API v1 `tasks` (`list`, `get`, `insert`, `patch`, `move`, `delete`, `clear`) plus `tasklists.list` for `allLists` | `gtasks fail-next <400\|401\|403\|404\|429\|500\|timeout> [detail...]`, `gtasks clear-lists` |

## Slices

### Done

1. **01 — List & Get Tasks + Calendar Due Date (Tracer Bullet).** `src/tasks/{nouns,ports,verbs,queries}.ts`, calendar `parseDueDate` (`D10`), `list tasks` (`@default`, `includeCompleted`, `maxResults`, server-side filters, `allLists`) & `get task`, rich fixtures in `src/integrations/gtasks/mock.ts`, and harness commands (`list-tasks`, `get-task`). Covers TK-1, TK-2, TK-8.
   ([spec](specs/01-list-and-get-tasks/spec.md), `scenarios/tasks/01-list-and-get-tasks.txt`)
2. **02 — Search & Clear Completed Tasks.** Added `validateSearchTasksRequest`, `filterTasksByQuery` (`D20`, `#33`), `validateClearTasksRequest`, `clearTasks` mock method, and harness commands (`search-tasks`, `clear-completed-tasks`). Covers TK-3, TK-7.
   ([spec](specs/02-search-and-clear-tasks/spec.md), `scenarios/tasks/02-search-and-clear-tasks.txt`)
3. **03 — Create, Update, Move & Delete Tasks.** Added `validateCreateTaskRequest`, `validateUpdateTaskRequest` (`PATCH` + `null`/`""` field clearing + `needsAction` clears `completed`, `D21`), `validateMoveTaskRequest` (`destinationTasklist`/`parent`/`previous`, self-parent guard `D22`), `validateDeleteTaskRequest`, mock mutations, and harness commands (`create-task`, `update-task`, `move-task`, `delete-task`). Covers TK-4, TK-5, TK-6, TK-7.
   ([spec](specs/03-create-update-move-delete-tasks/spec.md), `scenarios/tasks/03-create-update-move-delete-tasks.txt`)
4. **04 — Google Tasks REST Adapter (`tasks`).** Extended `src/integrations/gtasks/client.ts` with all 7 Google Tasks API v1 `tasks` endpoints (`list`, `get`, `insert`, `patch`, `move`, `delete`, `clear`), strict Zod wire schemas for `webViewLink`, `assignmentInfo`, and `links`, and real local `127.0.0.1` HTTP integration tests. Covers D11, D19, TK-1–TK-8.
   ([spec](specs/04-google-tasks-rest-tasks-adapter/spec.md))

### Next

_All planned slices for `tasks` are complete._

## Deferred

- Read-only mode mutation refusal: deferred to the final `read-only-mode` journey (D17).
- Full-replacement `PUT` task update: partial `PATCH` preserves unmodified fields safely (D8).
