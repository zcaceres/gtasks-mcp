# Read-Only Mode: Acceptance Criteria

How an **Operator**, **CLI User**, or **Agent** operates Google Tasks MCP in `read-only` **Access Mode** via
`GTASKS_READ_ONLY`, `--read-only`, or `tasks.readonly`-scoped **OAuth Credentials**, hiding mutating MCP tools and
refusing all mutations locally before calling Google Tasks API ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what actors can do and see; they cite rules
rather than restate them.

Each criterion is one or more Gherkin scenarios tagged with its id (`@RO-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Resolve Access Mode Strictly.** Derive effective **Access Mode** from `--read-only`, `GTASKS_READ_ONLY`, and stored credential scopes, failing fast on invalid values.
2. **Authenticate with Least-Privilege `tasks.readonly` Scope.** Request `tasks.readonly` during read-only login and surface **Access Mode** in **Auth Status** without leaking secrets.
3. **Hide Mutating MCP Tools & Refuse All Mutations Locally.** Advertise only the 7 read-only tools when started read-only and refuse all 12 mutating operations locally across every **Form Factor**.
4. **Allow All Read Operations & MCP Resources.** Permit all read commands, read tools, and **Task Resource** operations unchanged in `read-only` **Access Mode**.

## 1. Resolve Access Mode Strictly

```gherkin
@RO-1 @D30
Scenario: Derive read-only Access Mode from flag, env var, or tasks.readonly credentials
  When GTASKS_READ_ONLY is "true" or "1", or --read-only is passed, or stored credentials have only tasks.readonly scope
  Then effective Access Mode resolves to "read-only"

@RO-1 @D30
Scenario: Fail fast on invalid non-boolean GTASKS_READ_ONLY values
  When GTASKS_READ_ONLY is "maybe" or another non-boolean value
  Then parsing fails fast with a typed configuration error
```

## 2. Authenticate with Least-Privilege `tasks.readonly` Scope

```gherkin
@RO-2 @D13 @D30 @I6
Scenario: Request tasks.readonly scope on read-only login and surface accessMode in Auth Status
  When a CLI User runs authenticate with --read-only or GTASKS_READ_ONLY=true
  Then the OAuth authorization URL requests https://www.googleapis.com/auth/tasks.readonly
  And Auth Status reports accessMode "read-only" without exposing secrets
```

## 3. Hide Mutating MCP Tools & Refuse All Mutations Locally

```gherkin
@RO-3 @D30 @D46
Scenario: Advertise only the 7 read-only tools on tools/list when read-only applies to all available Accounts
  Given gtasks-mcp is started with --read-only or GTASKS_READ_ONLY=true, or a gated HTTP Principal's granted Accounts are all read-only
  When an Agent calls tools/list
  Then only the 7 read-only tools are advertised

@RO-3 @D30 @D46 @I1 @I7
Scenario: Refuse all 12 mutating operations locally before calling Google Tasks API
  Given effective Access Mode for the target Account is read-only (via --read-only, GTASKS_READ_ONLY=true, tasks.readonly-only credentials, or a read-only Grant)
  When an Agent or CLI User invokes any of the 12 mutating operations across cli, mcp-stdio, or mcp-http
  Then the operation is refused locally before calling Google Tasks API
```

## 4. Allow All Read Operations & MCP Resources

```gherkin
@RO-4 @D30
Scenario: Permit all read operations and MCP resources in read-only mode
  Given Access Mode is read-only
  When an Agent or CLI User runs list, get, search, or tree operations or MCP resources/list and resources/read
  Then every read operation succeeds normally
```
