# Tasks: Acceptance Criteria

How an **Agent** or **CLI User** lists, retrieves, searches, creates, updates, moves, deletes, and clears Google
**Tasks**, including 1-level subtasks, cross-list moves, server-side filters, calendar **Due Dates**, and
read-only **Assignment Info** ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Agent and CLI User can do and see;
they cite rules rather than restate them.

Each criterion is one or more Gherkin scenarios tagged with its id (`@TK-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **List Tasks.** Fetch a bounded **Page** of **Tasks** with safe defaults, server-side filters, and opt-in cross-list paging.
2. **Get Task.** Fetch one **Task** cleanly with links and **Assignment Info**.
3. **Search Tasks.** Search **Tasks** case-insensitively across title and notes with accurate match count and truncation reporting.
4. **Create Task.** Validate title and notes limits, calendar **Due Date**, and optional subtask placement.
5. **Update Task.** Apply partial updates with explicit field clearing and status transitions.
6. **Move Task.** Reposition, nest, un-nest, or transfer **Tasks** across **Task Lists**.
7. **Delete & Clear Completed Tasks.** Delete an individual **Task** or clear completed **Tasks** from a **Task List**.
8. **Handle Upstream Errors Safely.** Apply bounded retries and timeouts to upstream failures and return typed, secret-redacted errors.

## 1. List Tasks

```gherkin
@TK-1 @D2 @D7 @D10
Scenario: List tasks with safe defaults
  Given a default task list containing active, completed+hidden, subtask, and externally assigned tasks
  When the actor lists tasks with no options
  Then only active non-assigned tasks in @default are returned up to maxResults=20

@TK-1 @D7
Scenario: Include completed and hidden tasks when includeCompleted is true
  Given a default task list containing active and completed+hidden tasks
  When the actor lists tasks with includeCompleted=true
  Then both showCompleted and showHidden are enabled so completed tasks are returned

@TK-1 @D2
Scenario: Include externally assigned tasks when showAssigned is true
  Given a default task list containing an externally assigned task
  When the actor lists tasks with showAssigned=true
  Then externally assigned tasks are returned with Assignment Info

@TK-1 @D7 @D35
Scenario: Page across all task lists via opt-in allLists without stopping silently
  Given tasks exist across multiple task lists
  When the actor lists tasks with allLists=true and follows each nextPageToken with the same filters until none is returned
  Then active tasks across all task lists are returned up to maxResults per page
  And every active task of every list has been returned once
  And if the account has more than 20 pages of task lists, a warning notes that the task list scan was truncated at the 20-page limit

@TK-1 @D22 @D35
Scenario: Refuse conflicting allLists flags or mismatched page tokens locally
  When the actor combines allLists=true with an explicit taskListId, or reuses a page token across another read or changed filters
  Then the verb refuses locally with a typed validation error
```

## 2. Get Task

```gherkin
@TK-2 @D2 @D8 @D10 @D19
Scenario: Get a single task surfacing webViewLink and Assignment Info cleanly
  Given a task with webViewLink and Assignment Info exists
  When the actor gets that task by taskListId and taskId
  Then all set fields are formatted cleanly without undefined or [object Object]
  And requesting a missing task returns a typed not_found error

@TK-2 @D34
Scenario: Refuse "." and ".." as ids
  When the actor passes "." or ".." as taskListId, taskId, parent, previous, or destinationTasklist to any task verb
  Then the verb refuses locally before calling Google Tasks API
```

## 3. Search Tasks

```gherkin
@TK-3 @D8 @D20
Scenario: Search tasks scoped to @default with exact match count
  Given matching tasks exist in @default and in other task lists
  When the actor searches with a query without taskListId
  Then only matching tasks in @default are returned with the exact matched count

@TK-3 @D20 @D35
Scenario: Search tasks across all lists and report truncation when stopped early
  Given matching tasks exist across multiple task lists
  When the actor searches with allLists=true
  Then matching tasks across all lists (by title or notes, case-insensitive) are returned up to maxResults
  And if a list exceeds the 20-page (2,000-task) scan cap, the account exceeds the 20-page task-list scan cap, or maxResults stops the search with unread tasks or lists remaining, truncated is reported with the reason and a text note

@TK-3 @D20
Scenario: Refuse blank search query or conflicting allLists flags locally
  When the actor searches with a blank query or combines allLists=true with taskListId
  Then the verb refuses locally with a typed validation error
```

## 4. Create Task

```gherkin
@TK-4 @D2 @D10 @D21
Scenario: Create a task or subtask with calendar Due Date normalization
  When the actor creates a task with title, notes, due "2026-03-19T21:00:00", and optional parent or previous
  Then Due Date normalizes to "2026-03-19T00:00:00.000Z" without local-timezone drift
  And the created task is returned cleanly

@TK-4 @D10 @D21
Scenario: Refuse invalid title, over-length notes, or invalid calendar Due Date locally
  When the actor creates a task with a blank title, title > 1024 chars, notes > 8192 chars, or invalid due "2026-02-30"
  Then creation is refused locally with a typed validation error
```

## 5. Update Task

```gherkin
@TK-5 @D8 @D10
Scenario: Partially update a task without supplying legacy uri
  Given an existing task with notes, due date, and completed status
  When the actor updates only the title without supplying uri
  Then unmodified fields are preserved via PATCH

@TK-5 @D21
Scenario: Clear optional fields and reset completed when toggling status to needsAction
  Given an existing completed task with notes and a due date
  When the actor clears notes and due (with "" or null) and sets status="needsAction"
  Then notes, due, and completed are cleared via null in PATCH

@TK-5 @D21
Scenario: Refuse empty update payloads with no fields to modify
  When the actor calls update task with only taskId and no mutable fields
  Then update is refused locally with a typed validation error
```

## 6. Move Task

```gherkin
@TK-6 @D2 @D22
Scenario: Move a task to another list, under a parent, after a sibling, or to top-level first
  Given existing tasks and task lists
  When the actor moves a task with parent, previous, destinationTasklist, or no target params
  Then the task is repositioned or transferred accordingly

@TK-6 @D19 @D22
Scenario: Refuse self-parenting or blank target IDs locally on move
  When the actor passes parent equal to taskId or a blank target ID
  Then move is refused locally before calling Google Tasks API
```

## 7. Delete & Clear Completed Tasks

```gherkin
@TK-7 @D2 @D8 @D19
Scenario: Delete an individual task
  Given an existing task in a task list
  When the actor deletes the task
  Then subsequent get returns not_found

@TK-7 @D2 @D8
Scenario: Clear completed tasks from a task list
  Given active and completed tasks exist in a task list
  When the actor clears completed tasks from the list
  Then completed tasks are hidden and cleared while active tasks remain
```

## 8. Handle Upstream Errors Safely

```gherkin
@TK-8 @D19 @D36 @I6
Scenario: Map Google Tasks API HTTP errors, parse errors, and timeouts with secret redaction
  Given Google Tasks API returns 400, 401, 403, 404, 429, 500, malformed JSON, or times out after 30s
  When any task verb runs
  Then a typed error is returned after bounded retries of transient failures are exhausted
  And Bearer tokens and secrets are redacted
```
