# Tasks: Acceptance Criteria

How an **Agent** or **CLI User** lists, retrieves, searches, creates, updates, moves, deletes, and clears Google
**Tasks** (including 1-level subtasks, cross-list moves, server-side filters, calendar **Due Dates**, and
`webViewLink`/`assignmentInfo`) through the pure `src/tasks/` bounded context and shared Google Tasks API v1 REST
client ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Agent and CLI User can do and see;
they cite rules rather than restate them. Each slice's [spec](specs/) names the criteria it covers.

Each criterion is one or more Gherkin scenarios tagged with its id (`@TK-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **List Tasks.** Fetch a bounded **Page** of **Tasks** with safe defaults (`@default`, `includeCompleted: false`, `maxResults: 20`), server-side filters, and opt-in `allLists` (`D2`, `D7`, `D10`, `D22`).
2. **Get Task.** Fetch one **Task** cleanly with `webViewLink` and `assignmentInfo` (`D2`, `D8`, `D10`).
3. **Search Tasks.** Search tasks case-insensitively across `title` and `notes` with accurate match count (`D8`, `D20`).
4. **Create Task.** Validate title/notes limits, calendar **Due Date**, and optional `parent`/`previous` (`D2`, `D10`, `D21`).
5. **Update Task.** Partial `PATCH` without legacy `uri`, supporting explicit field clearing and status transitions (`D8`, `D10`, `D21`).
6. **Move Task.** Reposition, nest, un-nest, or transfer tasks across lists (`D2`, `D19`, `D22`).
7. **Delete & Clear Completed Tasks.** Delete an individual task or clear completed tasks from a list (`D2`, `D8`).
8. **Handle Upstream Errors Safely.** `30s` timeout per attempt, bounded retries of transient failures, Zod edge parsing, typed HTTP error mapping, and secret redaction (`D19`, `D36`, `I6`).

## 1. List Tasks

```gherkin
@TK-1 @D2 @D7 @D10
Scenario: List tasks with safe defaults and accurate completion/assigned filtering
  Given a default task list containing active, completed+hidden, subtask, and externally assigned tasks
  When the actor lists tasks with no options
  Then only active non-assigned tasks in @default are returned up to maxResults=20 (D7)
  When the actor lists tasks with includeCompleted=true
  Then both showCompleted and showHidden are enabled so completed tasks are returned (D7)
  When the actor lists tasks with showAssigned=true
  Then externally assigned tasks are returned with Assignment Info (D2)

@TK-1 @D7 @D22 @D35
Scenario: List tasks across all lists via opt-in allLists and refuse conflicting flags
  When the actor lists tasks with allLists=true
  Then active tasks across all task lists are returned up to maxResults (D7)
  And a nextPageToken is returned whenever any task is left unread (D35)
  When the actor pages on with that token and the same filters until there is none
  Then every task of every list has been returned once (D35)
  When the actor combines allLists=true with an explicit taskListId, or a page token with another read or other filters
  Then the verb refuses locally with a typed validation error (D22, D35)
```

## 2. Get Task

```gherkin
@TK-2 @D2 @D8 @D10 @D19
Scenario: Get a single task surfacing webViewLink and assignmentInfo cleanly
  Given a task with webViewLink and Assignment Info exists
  When the actor gets that task by taskListId and taskId
  Then all set fields are formatted cleanly without undefined or [object Object] (D10)
  And missing tasks return a typed not_found error (D19)

@TK-2 @D34
Scenario: Refuse "." and ".." as ids
  When the actor passes "." or ".." as taskListId, taskId, parent, previous, or destinationTasklist to any task verb
  Then the verb refuses locally before calling Google Tasks API (D34)
```

## 3. Search Tasks

```gherkin
@TK-3 @D8 @D20 @D35
Scenario: Search tasks with default @default scope, opt-in allLists, and accurate match count
  Given matching tasks exist in @default and in other task lists
  When the actor searches with a query without taskListId
  Then only matching tasks in @default are returned with the exact matched count (D8, D20)
  When the actor searches with allLists=true
  Then matching tasks across all lists (by title or notes, case-insensitive) are returned up to maxResults (D20)
  And if a list exceeds the 20-page (2,000-task) scan cap with more pages remaining, a truncation note is appended (D20)
  And if maxResults matches stop the search with tasks or lists left unsearched, it reports truncated and says so (D35)
  When the actor searches with a blank query or allLists=true + taskListId
  Then the verb refuses locally with a typed validation error (D20)
```

## 4. Create Task

```gherkin
@TK-4 @D2 @D10 @D21
Scenario: Create a task or subtask with calendar Due Date normalization
  When the actor creates a task with title, notes, due "2026-03-19T21:00:00", and optional parent/previous
  Then Due Date normalizes to "2026-03-19T00:00:00.000Z" without local-timezone drift (D10)
  And the created task is returned cleanly

@TK-4 @D10 @D21
Scenario: Refuse invalid title, over-length notes, or invalid calendar Due Date locally
  When the actor creates a task with a blank title, title > 1024 chars, notes > 8192 chars, or invalid due "2026-02-30"
  Then creation is refused locally with a typed validation error (D10, D21)
```

## 5. Update Task

```gherkin
@TK-5 @D8 @D10 @D21
Scenario: Partially update a task, clear optional fields, and toggle completion status
  Given an existing task with notes, due date, and completed status
  When the actor updates only the title without supplying uri
  Then unmodified fields are preserved via PATCH (D8)
  When the actor clears notes and due (with "" or null) and sets status="needsAction"
  Then notes, due, and completed are cleared via null in PATCH (D21)

@TK-5 @D21
Scenario: Refuse empty update payloads with no fields to modify
  When the actor calls update task with only taskId and no mutable fields
  Then update is refused locally with a typed validation error (D21)
```

## 6. Move Task

```gherkin
@TK-6 @D2 @D19 @D22
Scenario: Move a task to another list, under a parent, after a sibling, or to top-level first
  Given existing tasks and task lists
  When the actor moves a task with parent, previous, destinationTasklist, or no target params
  Then the task is repositioned or transferred accordingly (D22)
  When the actor passes parent equal to taskId or a blank target ID
  Then move is refused locally before calling Google Tasks API (D22)
```

## 7. Delete & Clear Completed Tasks

```gherkin
@TK-7 @D2 @D8
Scenario: Delete an individual task and clear completed tasks from a task list
  Given active and completed tasks exist in a task list
  When the actor deletes an individual task
  Then subsequent get returns not_found
  When the actor clears completed tasks from the list
  Then completed tasks are hidden/cleared while active tasks remain (D2, D8)
```

## 8. Handle Upstream Errors Safely

```gherkin
@TK-8 @D19 @D36 @I6
Scenario: Map Google Tasks API HTTP errors, parse errors, and timeouts with secret redaction
  Given Google Tasks API returns 400, 401, 403, 404, 429, 500, malformed JSON, or times out after 30s
  When any task verb runs
  Then a typed error is returned, after the retries D36 allows, with Bearer tokens and secrets redacted (D19, D36, I6)
```
