# Read-Only Mode: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- [`REQUIREMENTS.md`](../../../REQUIREMENTS.md): D17, D30, I1, I6.
- Google Tasks API v1 OAuth scopes (`https://www.googleapis.com/auth/tasks.readonly` vs `https://www.googleapis.com/auth/tasks`).

## Shape

Pure `AccessMode` (`'read-only' | 'read-write'`) parsing and scope detection live in `src/auth/` (`parseReadOnlyEnv`,
`resolveAccessMode`, `TASKS_READONLY_SCOPE`) so `authenticate` can request `tasks.readonly` and `authStatus`
can report `accessMode`. Pure MCP tool filtering (`listMcpTools(accessMode)`) and mutation guards in
`src/app/mcp-service.ts` and `src/app/cli-runner.ts` enforce `I1` locally before calling Google Tasks API across all
three Form Factors (`cli`, `mcp-stdio`, `mcp-http`), wired to `--read-only` and `GTASKS_READ_ONLY` in `src/http/`,
`src/cli/`, `src/index.ts`, and `src/cli.ts`.

## Contexts, verbs and queries

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/auth/` | `AccessMode` | `parseReadOnlyEnv`, `buildAuthorizationRequest(..., readOnly?)` | `resolveAccessMode`, `isReadOnlyScope`, `authStatus` (adds `accessMode`) | `resolve-access-mode`, `authenticate [--read-only]`, `auth-status` |
| `src/mcp/` | *(reuses `McpToolDefinition`)* | *(reuses `parseMcpToolCall`)* | `listMcpTools(accessMode?)`, `isMutatingMcpTool` | `mcp-list-tools [--read-only]`, `mcp-call-tool [--read-only] ...` |

## External systems

| System | What we need from it | World commands |
|---|---|---|
| `env` / `fs` / `oauth` / `gtasks` | Existing mocks (asserting mutating calls are refused locally before hitting `gtasks`) | Existing world commands |

## Slices

### Done

1. **01 — Access Mode Core & Read-Only OAuth Scope (Tracer Bullet).** Added `AccessMode`, `TASKS_READONLY_SCOPE`, `parseReadOnlyEnv`, `resolveAccessMode`, `isReadOnlyScope`, `--read-only` in `buildAuthorizationRequest` & `AuthRuntime.login`, `accessMode` in `AuthStatus`, harness commands (`resolve-access-mode`, `authenticate --read-only`), unit tests, and Slice 01 scenario. Covers RO-1, RO-2.
   ([spec](specs/01-access-mode-and-readonly-oauth/spec.md), `scenarios/read-only-mode/01-access-mode-and-readonly-oauth.txt`)
2. **02 — Defense-in-Depth Read-Only Enforcement Across MCP (`stdio` + `--http`) & CLI (`gtasks`).** Added `listMcpTools({ readOnly })`, `isMutatingMcpTool`, `--read-only` flag in `parseServerArgs` & `parseCliArgs`, local read-only mutation guard (`I1`) across `src/app/mcp-service.ts`, `src/integrations/mcp/{server,http}.ts`, `src/app/cli-runner.ts`, `src/index.ts`, and `src/cli.ts`, plus harness scenario and end-to-end tests across all 3 Form Factors. Covers RO-3, RO-4.
   ([spec](specs/02-readonly-enforcement-all-form-factors/spec.md), `scenarios/read-only-mode/02-readonly-enforcement-all-form-factors.txt`)

### Next

*(None — all slices complete and verified.)*

## Deferred

*(None — completes all planned journeys in `REQUIREMENTS.md`.)*
