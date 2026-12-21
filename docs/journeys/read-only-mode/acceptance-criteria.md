# Read-Only Mode: Acceptance Criteria

How an **Operator**, **CLI User**, or **Agent** operates Google Tasks MCP in `read-only` **Access Mode** via
`GTASKS_READ_ONLY`, `--read-only`, or `tasks.readonly`-scoped **OAuth Credentials**, hiding mutating MCP tools and
refusing all mutations locally before calling Google Tasks API (`D30`, `I1`).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what actors can do and see; they cite rules
rather than restate them. Each slice's [spec](specs/) names the criteria it covers.

Each criterion is one or more Gherkin scenarios tagged with its id (`@RO-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Resolve Access Mode Strictly.** Parse `GTASKS_READ_ONLY` (`true`/`1`/`false`/`0`/unset; invalid values fail fast), `--read-only`, and stored credential scopes (`tasks.readonly` vs `tasks`) into effective **Access Mode** (`D30`).
2. **Authenticate with Least-Privilege `tasks.readonly` Scope.** Request `https://www.googleapis.com/auth/tasks.readonly` during `gtasks auth login --read-only` (or `GTASKS_READ_ONLY=true`) and report `accessMode` in `auth status` without leaking secrets (`D13`, `D30`, `I6`).
3. **Hide Mutating MCP Tools & Refuse All Mutations Locally.** In `read-only` mode, `tools/list` advertises only the 7 read-only tools when configured read-only, and all 12 mutating operations are refused locally before calling Google Tasks API across `cli`, `mcp-stdio`, and `mcp-http` (`D30`, `I1`).
4. **Allow All Read Operations & MCP Resources.** Read tools/commands (`lists list/get`, `tasks list/get/search`) and MCP `resources/list` + `resources/read` succeed identically in `read-only` mode (`D30`).

## 1. Resolve Access Mode Strictly

```gherkin
@RO-1 @D30
Scenario: Parse GTASKS_READ_ONLY strictly and derive Access Mode from flag, env, and credential scope
  When GTASKS_READ_ONLY is "true" or "1", or --read-only is passed, or stored credentials have only tasks.readonly scope
  Then effective Access Mode resolves to "read-only" (D30)
  When GTASKS_READ_ONLY is "maybe" or another non-boolean value
  Then parsing fails fast with a typed configuration error (D30)
```

## 2. Authenticate with Least-Privilege `tasks.readonly` Scope

```gherkin
@RO-2 @D13 @D30 @I6
Scenario: Request tasks.readonly scope on read-only login and surface accessMode in Auth Status
  When a CLI User runs authenticate with --read-only or GTASKS_READ_ONLY=true
  Then the OAuth authorization URL requests https://www.googleapis.com/auth/tasks.readonly (D13, D30)
  And auth status reports accessMode "read-only" without exposing secrets (D30, I6)
```

## 3. Hide Mutating MCP Tools & Refuse All Mutations Locally

```gherkin
@RO-3 @D30 @I1
Scenario: Hide mutating tools on tools/list and block all 12 mutations locally before API calls
  Given gtasks-mcp is started with --read-only or GTASKS_READ_ONLY=true
  When an Agent calls tools/list
  Then only the 7 read-only tools are advertised (D30)
  When an Agent or CLI User invokes any of the 12 mutating operations under read-only Access Mode (including tasks.readonly-only credentials)
  Then the operation is refused locally before calling Google Tasks API (D30, I1)
```

## 4. Allow All Read Operations & MCP Resources

```gherkin
@RO-4 @D30
Scenario: Permit all read operations and MCP resources in read-only mode
  Given Access Mode is read-only
  When an Agent or CLI User runs list/get/search operations or MCP resources/list and resources/read
  Then every read operation succeeds normally (D30)
```
