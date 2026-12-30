# MCP Interface: Acceptance Criteria

How an **Agent** connects to `gtasks-mcp` over MCP `stdio` (`2025-11-25`), discovers the 19 Terminology-aligned tools
and Task Resource Template, invokes tools, paginates and reads **Task Resources**, and receives cross-vendor-conformant
schemas, annotations, and error handling ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Agent can do and see; they cite
rules rather than restate them.

Each criterion is one or more Gherkin scenarios tagged with its id (`@MC-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Initialize & Discover Tools and Resource Template.** Connect over `stdio` without `stdout` pollution or browser auto-launch, list all 19 tools with annotations, and list the Task Resource Template.
2. **Invoke Task List Tools.** Execute Task List MCP tools with clean text plus **Structured Content** and `isError` on invalid input, `@default` deletion, or upstream failure.
3. **Invoke Task Tools.** Execute Task MCP tools with safe defaults, calendar **Due Dates** and **Deadlines**, **Structured Content**, field clearing, and lazy auth error handling.
4. **List Task Resources with Composite Cursor.** Enumerate active **Task Resources** across all lists using an opaque composite cursor, omitting the final cursor and rejecting malformed cursors.
5. **Read Task Resource in O(1).** Read a single **Task Resource** directly by URI while rejecting invalid URIs and missing tasks.
6. **Cross-Vendor MCP `2025-11-25` Conformance.** Advertise flat schemas and accurate tool annotations compatible across Claude, Gemini, and OpenAI, handling invalid calls cleanly without leaking secrets.
7. **Name Task Lists by Title.** Pass a Task List title in place of its ID on MCP tools, refusing unknown, ambiguous, or doubled-up arguments.
8. **Outline a Task List.** Retrieve a **Task Tree** for one list or every list as indented text and nested **Structured Content**.
9. **Orchestrate Subtasks & Restore Deleted Tasks.** Create tasks from a **Task Outline**, move or complete a task with its subtasks, and restore an unpurged deleted **Task**.
10. **Use Several Accounts.** List signed-in **Accounts** and target a named Account on MCP tool calls, defaulting to `default`.
11. **Stop a Long Tool Call.** Stop calling Google Tasks API once a tool call's time limit has passed and report progress made so far.

## 1. Initialize & Discover Tools and Resource Template

```gherkin
@MC-1 @D1 @D8 @D9 @D12 @D23 @I3
Scenario: Initialize over stdio without credentials, list 19 tools, and list Task Resource Template
  Given no OAuth Credentials are stored on disk
  When an Agent starts gtasks-mcp over stdio and sends initialize, tools/list, and resources/templates/list
  Then stdout emits only valid JSON-RPC frames and no interactive browser OAuth flow is launched
  And tools/list returns all 19 Terminology-aligned tools with MCP 2025-11-25 annotations
  And resources/templates/list returns gtasks:///lists/{taskListId}/tasks/{taskId}
```

## 2. Invoke Task List Tools

```gherkin
@MC-2 @D8 @D10 @D18 @D37
Scenario: Execute tasklists_* tools with clean text and Structured Content
  Given an authenticated MCP session
  When the Agent calls tasklists_list, tasklists_get, tasklists_create, tasklists_update, and tasklists_delete
  Then each tool returns clean structured text matching the domain formatters
  And Structured Content matching the tool's outputSchema

@MC-2 @D12 @D18 @D19 @I4 @I6
Scenario: Return isError on @default delete or invalid input for tasklists_* tools
  Given an authenticated MCP session
  When the Agent calls tasklists_delete with taskListId "@default" or passes unknown arguments
  Then the tool returns isError=true with a typed error message and no secrets leaked
```

## 3. Invoke Task Tools

```gherkin
@MC-3 @D7 @D8 @D10 @D20 @D21 @D22 @D24 @D37
Scenario: Execute tasks_* tools with safe defaults and flat-schema field clearing
  Given an authenticated MCP session
  When the Agent calls tasks_list, tasks_get, tasks_search, tasks_create, tasks_update, tasks_move, tasks_delete, and tasks_clear
  Then tasks_list and tasks_search honor safe @default defaults
  And tasks_update clears notes and due when passed "" or null

@MC-3 @D19 @D23 @I6
Scenario: Return redacted isError on missing credentials or upstream Bearer failures
  Given OAuth Credentials are missing or Google Tasks API fails with a Bearer token in the error
  When the Agent calls any tasks_* tool
  Then the tool returns isError=true with an actionable redacted message

@MC-3 @D10 @D41
Scenario: Set and clear a task's Deadline
  Given an authenticated MCP session
  When the Agent calls tasks_create with due "2026-04-01" and deadline "2026-04-15"
  Then tasks_get shows both dates
  When the Agent calls tasks_update with deadline ""
  Then the deadline is cleared and due is kept

@MC-3 @D41
Scenario: Refuse a non-calendar Deadline value
  Given an authenticated MCP session
  When the Agent passes a Deadline that is not a valid calendar date
  Then the tool returns isError=true refusing the invalid Deadline
```

## 4. List Task Resources with Composite Cursor

```gherkin
@MC-4 @D9 @D35 @I3
Scenario: Paginate Task Resources across lists with an opaque composite cursor and omit final nextCursor
  Given active tasks exist across multiple task lists
  When the Agent calls resources/list across pages until completion
  Then every resource URI has the form gtasks:///lists/<taskListId>/tasks/<taskId>
  And intermediate pages return an opaque nextCursor while the final page omits nextCursor completely
  And if the account has more than 20 pages of task lists, a truncation warning is emitted to stderr without polluting stdio stdout

@MC-4 @D9
Scenario: Reject a malformed resources/list cursor cleanly
  When the Agent calls resources/list with a malformed cursor
  Then resources/list rejects it cleanly
```

## 5. Read Task Resource in O(1)

```gherkin
@MC-5 @D9 @D10
Scenario: Read a single Task Resource directly by taskListId and taskId
  Given a task exists in a known task list
  When the Agent calls resources/read for gtasks:///lists/<taskListId>/tasks/<taskId>
  Then the server fetches only that task in O(1) and returns clean text/plain details

@MC-5 @D9 @D19 @D34
Scenario: Reject malformed, dot-segment, or nonexistent Task Resource URIs
  When the Agent calls resources/read with a malformed URI, a URI with a "." or ".." id, or a nonexistent task
  Then resources/read returns a typed error
```

## 6. Cross-Vendor MCP `2025-11-25` Conformance

```gherkin
@MC-6 @D12 @D24
Scenario: All 19 tool definitions satisfy Claude, Gemini, and OpenAI JSON Schema and annotation rules
  When an Agent lists the MCP Tool Catalog via tools/list
  Then every inputSchema is a flat object with additionalProperties=false, no $ref, and no nullable union types
  And every tool declares accurate readOnlyHint, destructiveHint, idempotentHint, and openWorldHint annotations

@MC-6 @D12 @D23 @I3 @I6
Scenario: Handle unknown tools, extra fields, and missing credentials cleanly without leaking secrets
  When an Agent invokes an unknown tool, passes extra arguments, or calls a tool without stored credentials
  Then the server responds with a typed, secret-redacted error without crashing or launching a browser
```

## 7. Name Task Lists by Title

```gherkin
@MC-7 @D35 @D38
Scenario: Resolve a Task List by exact case-insensitive title on MCP tools
  Given Task Lists "My Tasks", "Work" and "Groceries"
  When the Agent calls tasks_list with taskListTitle " work " or tasks_move with destinationTasklistTitle "groceries"
  Then the matching Task List is resolved case-insensitively after trimming
  And if more than 20 pages of task lists exist during title lookup, the response warns that the task list scan stopped at the 20-page limit

@MC-7 @D38
Scenario: Refuse partial, ambiguous, or doubled-up Task List titles
  Given Task Lists exist including duplicate titles
  When the Agent passes a partial title, a title two lists share, or a title together with its id
  Then the tool returns isError=true naming the available titles or the matching lists' ids

@MC-7 @D38 @I1
Scenario: Refuse read-only mutations before resolving Task List titles
  Given the server is running in read-only Access Mode
  When the Agent calls a mutating tool with taskListTitle
  Then the call is refused before any Google Tasks API request
```

## 8. Outline a Task List

```gherkin
@MC-8 @D7 @D30 @D37 @D39
Scenario: Read the default Task List as an outline hiding completed tasks
  Given "My Tasks" has "Buy milk" with subtask "Check pantry", and completed "Pay rent"
  When the Agent calls tasks_tree
  Then "Check pantry" is indented under "Buy milk" and "Pay rent" is hidden
  And Structured Content nests each task's subtasks under it
  And tasks_tree remains available in read-only Access Mode

@MC-8 @D35 @D37 @D39
Scenario: Outline a Task List with completed tasks or across all lists with a 20-page cap
  Given Task Lists contain active and completed tasks
  When the Agent calls tasks_tree with includeCompleted true or with allLists true
  Then completed tasks appear in place or every Task List gets its own section
  And a Task List whose pages keep naming a next page is read for at most 20 pages, saying it stopped early
  And an allLists=true tree over an account with more than 20 pages of task lists warns that the task list scan was truncated at the 20-page limit
```

## 9. Orchestrate Subtasks & Restore Deleted Tasks

```gherkin
@MC-9 @D40
Scenario: Create tasks and subtasks in order from a Task Outline
  Given Task List "Work" exists
  When the Agent calls tasks_create_many with an outline indenting "Book venue" and "Send invites" under "Plan offsite"
  Then they are created in order with "Book venue" and "Send invites" as subtasks of "Plan offsite"

@MC-9 @D40
Scenario: Move a task with its subtasks to another Task List in order
  Given "Work" has "Plan offsite" with subtasks "Book venue" and "Send invites"
  When the Agent calls tasks_move_tree for "Plan offsite" to "Groceries"
  Then it arrives in "Groceries" with its subtasks nested in order

@MC-9 @D40
Scenario: Complete a task and its open subtasks in one call
  Given "Plan offsite" has open subtasks
  When the Agent calls tasks_complete_tree for "Plan offsite"
  Then it and its subtasks are completed, and calling tasks_complete_tree again is refused

@MC-9 @D30 @D40 @I1
Scenario: Refuse multi-call subtask orchestration tools in read-only Access Mode
  Given effective Access Mode is read-only
  When the Agent calls tasks_create_many, tasks_move_tree, or tasks_complete_tree
  Then each call is refused locally before calling Google Tasks API

@MC-9 @D42
Scenario: Restore an unpurged deleted Task
  Given the Agent deleted "File taxes"
  When the Agent calls tasks_list with showDeleted true
  Then "File taxes" is listed and marked deleted
  When the Agent calls tasks_undelete for it
  Then it is listed again without showDeleted
  And restoring a task Google no longer has is refused as not found
```

## 10. Use Several Accounts

```gherkin
@MC-10 @D43 @D46
Scenario: List signed-in Accounts and refuse an unknown Account with login hint
  Given only the default account is signed in
  When the Agent calls accounts_list
  Then it lists "default"
  And a tool call with account "work" is refused, naming the login command
  And over gated Streamable HTTP, accounts_list and Task Resources scope to the Principal's granted Accounts and defaultAccount

@MC-10 @D30 @D43 @I1
Scenario: Target a named Account while enforcing malformed-name and read-only guards
  Given "work" and "default" Accounts are signed in
  When the Agent calls tasks_create with account "work"
  Then the task is created in work's "My Tasks", not default's
  And a malformed account name is refused, and read-only Access Mode refuses mutations for every Account
```

## 11. Stop a Long Tool Call

```gherkin
@MC-11 @D44
Scenario: Stop a read tool call once its 120s time limit has passed
  Given each Google Tasks API call takes 70 seconds
  When the Agent calls tasks_tree with allLists true
  Then the tool returns isError naming how many Google Tasks API calls it made

@MC-11 @D40 @D44
Scenario: Report partial progress when a multi-step tool hits its time limit and isolate the next call's time limit
  Given each Google Tasks API call takes 70 seconds
  When the Agent calls tasks_complete_tree for a task with an open subtask
  Then the subtask is completed, and the error says so and names the task still open
  And the next tool call starts with its own fresh 120s time limit
```
