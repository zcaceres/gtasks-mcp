# Task Lists: Acceptance Criteria

How an **Agent** or **CLI User** lists, retrieves, creates, updates, and deletes Google **Task Lists** ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Agent and CLI User can do and see;
they cite rules rather than restate them.

Each criterion is one or more Gherkin scenarios tagged with its id (`@TL-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **List Task Lists.** Fetch a bounded **Page** of **Task Lists** with validated page size and cursor.
2. **Get Task List.** Fetch a single **Task List** by ID, including `@default`.
3. **Create Task List.** Validate and trim the title and create a new **Task List**.
4. **Update Task List.** Validate the ID and title and rename an existing **Task List**.
5. **Delete Task List.** Guard `@default` locally and delete a non-default **Task List**.
6. **Handle Upstream Failures Safely.** Apply bounded retries and timeouts to upstream failures and return typed, secret-redacted errors.

## 1. List Task Lists

```gherkin
@TL-1 @D2 @D10 @D18
Scenario: List task lists with pagination and clean formatting
  Given three task lists exist in Google Tasks
  When the actor lists task lists with maxResults=2
  Then two task lists and a nextPageToken are returned with clean text formatting
  When the actor lists the next page with that pageToken
  Then the remaining task list is returned and nextPageToken is omitted

@TL-1 @D18
Scenario: Refuse out-of-range maxResults or blank pageToken
  When the actor lists task lists with maxResults=0, maxResults=101, non-integer maxResults, or blank pageToken
  Then the verb refuses with a typed validation error before calling Google Tasks API
```

## 2. Get Task List

```gherkin
@TL-2 @D2 @D10 @D18
Scenario: Get a task list by explicit ID or @default
  Given a default task list and named task lists exist
  When the actor gets "@default" or an explicit taskListId
  Then the task list details are returned cleanly without undefined fields

@TL-2 @D18 @D34
Scenario: Refuse blank or dot-segment taskListId locally
  When the actor gets a blank taskListId or a "." or ".." taskListId
  Then the verb refuses locally before calling Google Tasks API

@TL-2 @D19
Scenario: Return not_found for an unknown taskListId
  When the actor gets an unknown taskListId
  Then a typed not_found error is returned
```

## 3. Create Task List

```gherkin
@TL-3 @D2 @D18
Scenario: Create a task list with trimmed title
  When the actor creates a task list with title "  Reading List  "
  Then a task list titled "Reading List" is created and returned

@TL-3 @D18
Scenario: Refuse empty or over-length task list titles locally
  When the actor creates a task list with a blank title or a title longer than 1024 characters
  Then the verb refuses with a typed validation error before calling Google Tasks API
```

## 4. Update Task List

```gherkin
@TL-4 @D2 @D18
Scenario: Rename an existing task list via PATCH
  Given an existing task list
  When the actor updates its title to "  Deep Work  "
  Then the task list title is updated to "Deep Work"

@TL-4 @D18 @D34
Scenario: Refuse invalid taskListId or title locally on update
  When the actor updates with a blank or dot-segment taskListId, or a blank or over-length title
  Then validation fails locally before calling Google Tasks API

@TL-4 @D19
Scenario: Return not_found when updating an unknown task list
  When the actor updates an unknown taskListId with a valid title
  Then a typed not_found error is returned
```

## 5. Delete Task List

```gherkin
@TL-5 @D2 @D18 @I4
Scenario: Refuse deleting @default locally
  When the actor deletes "@default"
  Then deletion is refused locally before calling Google Tasks API

@TL-5 @D2 @D18 @D19
Scenario: Delete a non-default task list
  Given a non-default task list exists
  When the actor deletes the non-default task list
  Then the task list is deleted and subsequent gets return not_found
```

## 6. Handle Upstream Failures Safely

```gherkin
@TL-6 @D19 @D36 @I6
Scenario: Map Google Tasks API HTTP errors and timeouts to typed, secret-redacted errors
  Given Google Tasks API responds with 401, 403, 404, 429, 500, or times out after 30s
  When any task-list verb runs
  Then a typed domain error is returned after bounded retries of transient failures are exhausted, preserving specific non-generic 404 details
  And any Bearer tokens or secrets are redacted
```
