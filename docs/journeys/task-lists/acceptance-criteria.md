# Task Lists: Acceptance Criteria

How an **Agent** or **CLI User** lists, retrieves, creates, updates, and deletes Google **Task Lists** through the pure
`src/tasklists/` bounded context and the shared Google Tasks API v1 REST client ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Agent and CLI User can do and see;
they cite rules rather than restate them. Each slice's [spec](specs/) names the criteria it covers.

Each criterion is one or more Gherkin scenarios tagged with its id (`@TL-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **List Task Lists.** Fetch a paginated **Page** of **Task Lists** with validated `maxResults` and optional `pageToken` (`D2`, `D10`, `D18`).
2. **Get Task List.** Fetch a single **Task List** by ID, including `@default` (`D2`, `D10`, `D18`).
3. **Create Task List.** Validate and trim `title` (≤ 1,024 chars) and create a new **Task List** (`D2`, `D18`).
4. **Update Task List.** Validate `taskListId` and `title` and patch an existing **Task List** (`D2`, `D18`).
5. **Delete Task List.** Guard `@default` locally (`I4`) and delete a non-default **Task List** (`D2`, `D18`).
6. **Handle Upstream Failures Safely.** Enforce `30s` timeouts per attempt, bounded retries of transient failures, edge Zod parsing, typed HTTP error mapping, and secret redaction (`D19`, `D33`, `I6`).

## 1. List Task Lists

```gherkin
@TL-1 @D2 @D10 @D18
Scenario: List task lists with pagination and clean formatting
  Given three task lists exist in Google Tasks
  When the actor lists task lists with maxResults=2
  Then two task lists and a nextPageToken are returned with clean text formatting (D10, D18)
  When the actor lists the next page with that pageToken
  Then the remaining task list is returned and nextPageToken is omitted (D18)

@TL-1 @D18
Scenario: Refuse out-of-range maxResults or blank pageToken
  When the actor lists task lists with maxResults=0, maxResults=101, non-integer maxResults, or blank pageToken
  Then the verb refuses with a typed validation error before calling Google Tasks API (D18)
```

## 2. Get Task List

```gherkin
@TL-2 @D2 @D10 @D18
Scenario: Get a task list by explicit ID or @default
  Given a default task list and named task lists exist
  When the actor gets "@default" or an explicit taskListId
  Then the task list details are returned cleanly without undefined fields (D10)

@TL-2 @D18 @D19 @D44
Scenario: Refuse blank taskListId or missing task list
  When the actor gets a blank taskListId, a "." or ".." taskListId, or an unknown taskListId
  Then a blank taskListId (D18) or a "." or ".." one (D44) is refused locally, and an unknown taskListId returns a typed not_found error (D19)
```

## 3. Create Task List

```gherkin
@TL-3 @D2 @D18
Scenario: Create a task list with trimmed title
  When the actor creates a task list with title "  Reading List  "
  Then a task list titled "Reading List" is created and returned (D18)

@TL-3 @D18
Scenario: Refuse empty or over-length task list titles locally
  When the actor creates a task list with a blank title or a title longer than 1024 characters
  Then the verb refuses with a typed validation error before calling Google Tasks API (D18)
```

## 4. Update Task List

```gherkin
@TL-4 @D2 @D18
Scenario: Rename an existing task list via PATCH
  Given an existing task list
  When the actor updates its title to "  Deep Work  "
  Then the task list title is updated to "Deep Work" (D18)

@TL-4 @D18 @D19
Scenario: Refuse invalid taskListId, invalid title, or unknown task list on update
  When the actor updates with a blank taskListId, blank/over-length title, or unknown taskListId
  Then local validation errors fail before calling Google Tasks API (D18) and unknown IDs return not_found (D19)
```

## 5. Delete Task List

```gherkin
@TL-5 @D2 @D18 @I4
Scenario: Delete a non-default task list and refuse deleting @default locally
  Given a non-default task list exists
  When the actor deletes "@default"
  Then deletion is refused locally before calling Google Tasks API (I4)
  When the actor deletes the non-default task list
  Then the task list is deleted and subsequent gets return not_found (D18)
```

## 6. Handle Upstream Failures Safely

```gherkin
@TL-6 @D19 @D33 @I6
Scenario: Map Google Tasks API HTTP errors and timeouts to typed, secret-redacted errors
  Given Google Tasks API responds with 401, 403, 404, 429, 500, or times out after 30s
  When any task-list verb runs
  Then a typed domain error is returned once the retries D33 allows are used up (D19, D33) and any Bearer tokens or secrets are redacted (I6)
```
