# Slice 01: Access Mode Core & Read-Only OAuth Scope (Tracer Bullet)

Part of the [Read-Only Mode plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md).

Covers [acceptance criteria](../../acceptance-criteria.md) RO-1, RO-2.

## Goal

Add `AccessMode` (`'read-only' | 'read-write'`), `TASKS_READONLY_SCOPE`, strict `parseReadOnlyEnv`,
`isReadOnlyScope`, `resolveAccessMode`, optional `readOnly` scope selection in `buildAuthorizationRequest` and
`AuthRuntime.login`, and `accessMode` in `AuthStatus`, exposed via `resolve-access-mode` and `authenticate --read-only`
in the harness with unit tests and Slice 01 scenario.

**Done when:** unit tests pass and `scenarios/read-only-mode/01-access-mode-and-readonly-oauth.txt` replays cleanly
alongside updated `auth-status` output in existing scenarios (`D30`).

## Scope

**In:** `src/auth/{nouns,queries,verbs,auth.test}.ts`, `src/integrations/oauth/runtime.ts`, `cli/commands/auth.ts`,
`cli/commands/index.ts`, Slice 01 scenario, and `D30` `accessMode` propagation to existing `auth-status` scenario lines.

**Out:** MCP `tools/list` filtering and CLI/MCP/HTTP runtime mutation blocking (Slice 02).

## Verbs (`src/auth/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `parseReadOnlyEnv(env)` | Parses `GTASKS_READ_ONLY`: unset/`""`/`"false"`/`"0"` → `false`, `"true"`/`"1"` (case-insensitive) → `true`, anything else fails fast (`D30`) | `Invalid GTASKS_READ_ONLY "<raw>": expected true, false, 1, or 0` |
| `buildAuthorizationRequest(config, params)` | Requests `https://www.googleapis.com/auth/tasks.readonly` when `params.readOnly === true`, else `https://www.googleapis.com/auth/tasks` (`D13`, `D30`) | Existing loopback/PKCE errors |

## Queries (`src/auth/queries.ts`)

| Function | Definition |
|---|---|
| `isReadOnlyScope(scope)` | Returns `true` iff `scope` contains `https://www.googleapis.com/auth/tasks.readonly` and NOT `https://www.googleapis.com/auth/tasks` (`D30`) |
| `resolveAccessMode(input)` | Returns `'read-only'` if `flagReadOnly || envReadOnly || isReadOnlyScope(credentials?.scope)`, else `'read-write'` (`D30`) |
| `authStatus(input)` | Computes `AuthStatus` including `accessMode` (`'read-only' \| 'read-write'`) (`D13`, `D30`) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `resolve-access-mode [--read-only]` | domain | Parses `GTASKS_READ_ONLY`, loads stored credentials, prints `accessMode=<read-only\|read-write>` or error |
| `authenticate [--read-only]` | domain | Requests `tasks.readonly` scope when `--read-only` or `GTASKS_READ_ONLY=true` is set |
| `auth-status` | domain | Prints `AuthStatus` including `accessMode: <read-only\|read-write>` |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/auth/auth.test.ts`): `parseReadOnlyEnv` (`true`/`1`/`false`/`0`/unset/invalid), `isReadOnlyScope`, `resolveAccessMode` (flag, env, readonly-only scope, rw+readonly dual scope), `buildAuthorizationRequest(..., readOnly: true)`, and `authStatus` `accessMode`.
- **Scenario:** `scenarios/read-only-mode/01-access-mode-and-readonly-oauth.txt`.
