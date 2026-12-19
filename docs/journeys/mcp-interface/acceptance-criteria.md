# MCP Interface: Acceptance Criteria

How an **Agent** connects to `gtasks-mcp` over MCP `stdio` (`2025-11-25`), discovers the 14 Terminology-aligned tools
and Task Resource Template, invokes tools, paginates and reads **Task Resources**, and receives cross-vendor-conformant
schemas, annotations, and error handling. Built from pure `src/mcp/` plus the reusable SDK server (`plan.md`).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Agent can do and see; they cite
rules rather than restate them. Each slice's [spec](specs/) names the criteria it covers.

Each criterion is one or more Gherkin scenarios tagged with its id (`@MC-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Initialize & Discover Tools and Resource Template.** Connect over `stdio` without `stdout` pollution or browser auto-launch, list all 21 tools with annotations, and list the Task Resource Template (`D1`, `D8`, `D9`, `D12`, `D23`, `I3`).
2. **Invoke Task List Tools.** Execute `tasklists_{list,get,create,update,delete}` with clean text output plus Structured Content (`D34`) and `isError: true` on validation, `@default` deletion, or upstream failures (`D8`, `D10`, `D18`, `D19`, `I4`, `I6`).
3. **Invoke Task Tools.** Execute `tasks_{list,get,search,create,update,move,delete,clear}` with safe defaults, calendar due dates, Structured Content (`D34`), `""`/`null` field clearing, and `isError: true` on invalid inputs or auth/API errors (`D7`, `D8`, `D10`, `D19`, `D20`, `D21`, `D22`, `D23`, `D24`, `I6`).
4. **List Task Resources with Composite Cursor.** Enumerate active **Task Resources** across all lists using an opaque composite cursor, omitting `nextCursor` on the last page and rejecting malformed cursors (`D9`, `D25`).
5. **Read Task Resource in O(1).** Read a single `gtasks:///lists/<taskListId>/tasks/<taskId>` resource cleanly without scanning lists, rejecting invalid URIs and missing tasks (`D9`, `D10`, `D19`).
6. **Cross-Vendor MCP `2025-11-25` Conformance.** Verify flat `additionalProperties: false` schemas, accurate tool annotations, unknown-tool / invalid-argument handling, lazy auth errors, and `stdio` `stdout` JSON-RPC hygiene across Claude, Gemini, and OpenAI constraints (`D12`, `D23`, `D24`, `I3`, `I6`).
7. **Name Task Lists by Title.** Pass `taskListTitle` (or `destinationTasklistTitle` on `tasks_move`) in place of an id, with unknown, ambiguous and doubled-up arguments refused (`D35`, `I1`).
8. **Outline a Task List.** Call `tasks_tree` for one list or every list and get each top-level task with its subtasks under it, as text and Structured Content (`D34`, `D36`).
9. **Restructure Subtasks.** Indent and outdent a task, move a task with its subtasks to another list, complete a task with its subtasks, and create several tasks with subtasks from an outline (`D37`, `D38`, `D39`, `D40`), and restore a deleted task (`D42`).
10. **Use Several Accounts.** List the signed-in accounts and act on a named one with `account`, `default` otherwise (`D43`).
11. **Stop a Long Tool Call.** A tool call that keeps calling Google Tasks API past its deadline stops and says how far it got (`D45`).

## 1. Initialize & Discover Tools and Resource Template

```gherkin
@MC-1 @D1 @D8 @D9 @D12 @D23 @I3
Scenario: Initialize over stdio without credentials, list 21 tools, and list Task Resource Template
  Given no OAuth Credentials are stored on disk
  When an Agent starts gtasks-mcp over stdio and sends initialize, tools/list, and resources/templates/list
  Then stdout emits only valid JSON-RPC frames and no interactive browser OAuth flow is launched (I3)
  And tools/list returns all 14 Terminology-aligned tools with MCP 2025-11-25 annotations (D8, D12)
  And resources/templates/list returns gtasks:///lists/{taskListId}/tasks/{taskId} (D9)
```

## 2. Invoke Task List Tools

```gherkin
@MC-2 @D8 @D10 @D12 @D18 @D19 @D34 @I4 @I6
Scenario: Execute tasklists_* tools and return isError on @default delete or invalid input
  Given an authenticated MCP session
  When the Agent calls tasklists_list, tasklists_get, tasklists_create, tasklists_update, and tasklists_delete
  Then each tool returns clean structured text matching the domain formatters (D10)
  And Structured Content matching the tool's outputSchema (D34)
  When the Agent calls tasklists_delete with taskListId "@default" or passes unknown arguments
  Then the tool returns isError=true with a typed error message and no secrets leaked (D12, I4, I6)
```

## 3. Invoke Task Tools

```gherkin
@MC-3 @D7 @D8 @D10 @D19 @D20 @D21 @D22 @D23 @D24 @I6
Scenario: Execute tasks_* tools including flat-schema field clearing and lazy auth errors
  Given an authenticated MCP session
  When the Agent calls tasks_list, tasks_get, tasks_search, tasks_create, tasks_update, tasks_move, tasks_delete, and tasks_clear
  Then tasks_list and tasks_search honor safe @default defaults and tasks_update clears notes/due on "" or null (D7, D20, D21, D24)
  When OAuth Credentials are missing or Google Tasks API fails with a Bearer token in the error
  Then the tool returns isError=true with an actionable redacted message (D19, D23, I6)
```

## 4. List Task Resources with Composite Cursor

```gherkin
@MC-4 @D9 @D25
Scenario: Paginate Task Resources across lists with an opaque composite cursor and omit final nextCursor
  Given active tasks exist across multiple task lists
  When the Agent calls resources/list across pages until completion
  Then every resource URI has the form gtasks:///lists/<taskListId>/tasks/<taskId> (D9)
  And intermediate pages return an opaque base64url nextCursor while the final page omits nextCursor completely (D9, D25)
  When the Agent passes a malformed cursor
  Then resources/list rejects it cleanly (D25)
```

## 5. Read Task Resource in O(1)

```gherkin
@MC-5 @D9 @D10 @D19 @D44
Scenario: Read a single Task Resource directly by taskListId and taskId
  Given a task exists in a known task list
  When the Agent calls resources/read for gtasks:///lists/<taskListId>/tasks/<taskId>
  Then the server fetches only that task in O(1) and returns clean text/plain details (D9, D10)
  When the Agent requests a malformed URI, a URI with a "." or ".." id, or a nonexistent task
  Then resources/read returns a typed error (D9, D19, D44)
```

## 6. Cross-Vendor MCP `2025-11-25` Conformance

```gherkin
@MC-6 @D12 @D23 @D24 @I3 @I6
Scenario: All 14 tool definitions satisfy Claude, Gemini, and OpenAI JSON Schema and protocol rules
  When an automated conformance suite inspects every tool from tools/list and invokes unknown/invalid calls
  Then every inputSchema is a flat object with additionalProperties=false, no $ref, and no nullable union types (D12, D24)
  And every tool declares accurate readOnlyHint, destructiveHint, idempotentHint, and openWorldHint annotations (D12)
  And unknown tools, extra fields, and missing-credential calls never crash the server or leak secrets (D23, I3, I6)
```

## 7. Name Task Lists by Title

```gherkin
@MC-7 @D35 @I1
Scenario: Pass a task list title in place of its id
  Given Task Lists "My Tasks", "Work" and "Groceries"
  When the Agent calls tasks_list with taskListTitle " work "
  Then the tasks of "Work" are returned (D35)
  When the Agent calls tasks_move with destinationTasklistTitle "groceries"
  Then the task moves to "Groceries" (D35)
  When the Agent passes a partial title, a title two lists share, or a title together with its id
  Then the tool returns isError=true naming the available titles or the matching lists' ids (D35)
  When the server is read-only and the Agent calls a mutating tool with taskListTitle
  Then the call is refused before any Google Tasks API request (I1)
```

## 8. Outline a Task List

```gherkin
@MC-8 @D7 @D30 @D34 @D36
Scenario: Read a task list as an outline
  Given "My Tasks" has "Buy milk" with subtask "Check pantry", and completed "Pay rent"
  When the Agent calls tasks_tree
  Then "Check pantry" is indented under "Buy milk" and "Pay rent" is hidden (D7, D36)
  When the Agent calls tasks_tree with includeCompleted true, or with allLists true
  Then "Pay rent" is shown in place, or every task list gets its own section (D36)
  And Structured Content nests each task's subtasks under it (D34)
  And tasks_tree stays available in read-only mode (D30)
  And a task list whose pages keep naming a next page is read for at most 20 pages, saying it stopped early (D36)
```

```gherkin
@MC-9 @D30 @D37 @D38 @D39 @D40 @I1
Scenario: Restructure tasks and subtasks
  Given "Work" has top-level tasks "Plan offsite" and "Write report"
  When the Agent calls tasks_create_many with an outline indenting "Book venue" and "Send invites" under "Plan offsite"
  Then they are created in order as its subtasks (D40)
  When the Agent indents "Write report", then outdents it
  Then it becomes the last subtask of "Plan offsite", then a top-level task right after it (D37)
  And indenting "Plan offsite", which has subtasks, or a subtask, is refused (D37)
  When the Agent calls tasks_move_tree for "Plan offsite" to "Groceries"
  Then it arrives with its subtasks nested in order (D38)
  When the Agent calls tasks_complete_tree for "Plan offsite"
  Then it and its subtasks are completed, and a second call is refused (D39)
  And every one of these tools is refused in read-only mode (D30, I1)
```

```gherkin
@MC-3 @D10 @D41
Scenario: Set and clear a task's deadline
  When the Agent calls tasks_create with due "2026-04-01" and deadline "2026-04-15"
  Then tasks_get shows both dates (D41)
  When the Agent calls tasks_update with deadline ""
  Then the deadline is cleared and due is kept (D10, D41)
  And a deadline that is not a calendar date is refused (D41)
```

```gherkin
@MC-9 @D42
Scenario: Restore a deleted task
  Given the Agent deleted "File taxes"
  When the Agent calls tasks_list with showDeleted true
  Then "File taxes" is listed and marked deleted (D42)
  When the Agent calls tasks_undelete for it
  Then it is listed again without showDeleted (D42)
  And restoring a task Google no longer has is refused as not found (D42)
```

```gherkin
@MC-10 @D30 @D43 @I1
Scenario: Act on another signed-in account
  Given only the default account is signed in
  When the Agent calls accounts_list
  Then it lists "default" (D43)
  And a tool call with account "work" is refused, naming the login command (D43)
  When "work" signs in and the Agent calls tasks_create with account "work"
  Then the task is created in work's "My Tasks", not default's (D43)
  And a malformed account name is refused, and read-only mode refuses mutations for every account (D30, D43, I1)
```

```gherkin
@MC-11 @D39 @D45
Scenario: A tool call stops calling Google Tasks API once its deadline has passed
  Given each Google Tasks API call takes 70 seconds
  When the Agent calls tasks_tree with allLists true
  Then the tool returns isError naming how many Google Tasks API calls it made (D45)
  When the Agent calls tasks_complete_tree for a task with an open subtask
  Then the subtask is completed, and the error says so and names the task still open (D39, D45)
  And the next tool call has its own deadline (D45)
```
