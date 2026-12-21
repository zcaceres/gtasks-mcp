# Slice 02: MCP SDK Server & `stdio` Entrypoint (`gtasks-mcp`)

Part of the [MCP Interface plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on
[slice 01](../01-mcp-tools-and-resources-core/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) MC-1, MC-2, MC-3, MC-4, MC-5 over real MCP protocol & `stdio`.

## Goal

Install latest stable `@modelcontextprotocol/sdk` (`D4`, `D11`), implement the reusable MCP `2025-11-25` server factory
`createGTasksMcpServer(service, options?)` in `src/integrations/mcp/server.ts` (shared by `stdio` and Streamable HTTP),
and build `src/index.ts` (`gtasks-mcp` entrypoint) wired to lazy `AuthRuntime` + `createGTasksRestClient` (`D23`, `D30`, `I3`, `I6`).

**Done when:** all SDK in-memory transport tests and real `stdio` child-process tests pass, plus `bun run lint`,
`bun run typecheck`, `bun test`, and `bun run harness run scenarios` are green.

## Scope

**In:** `@modelcontextprotocol/sdk` dependency, `src/integrations/mcp/server.ts`, `src/index.ts` (`stdio` transport +
lazy auth wiring), `src/integrations/mcp/server.test.ts` (in-memory `InMemoryTransport` + real `stdio` subprocess
tests verifying `stdout` JSON-RPC hygiene and lazy unauthenticated startup).

**Out:** Cross-vendor JSON Schema / annotation conformance assertions (Slice 03); `--http` Streamable HTTP transport
(`streamable-http` journey).

## Behavior (`src/integrations/mcp/server.ts` & `src/index.ts`)

| Component | Behavior |
|---|---|
| `createGTasksMcpServer(service, options?)` | Registers MCP `Server` (`name: "gtasks-mcp"`, `version: APP_VERSION`, capabilities `{ tools: {}, resources: {} }`) handling `tools/list` (filtering to 7 read-only tools when `options.readOnly === true`; `D30`, `D32`, `D45`), `tools/call`, `resources/list`, `resources/templates/list`, and `resources/read` via `McpService` (`D8`, `D9`, `D12`, `D25`). |
| `resources/list` & `resources/read` errors | Throws `McpError` with `ErrorCode.InvalidParams` on invalid cursor/URI or `ErrorCode.InternalError` on missing/auth/upstream failures with redacted messages (`I6`). Omits `nextCursor` when undefined (never `null`; `D9`). |
| `tools/call` results | Returns `{ content: [{ type: 'text', text }], isError: true }` on domain, validation, unknown-tool, lazy-auth, and upstream errors (`D10`, `D23`, `I6`). |
| `src/index.ts` | Dispatches `stdio` (default) or `--http` (`D26`) with `--read-only` / `GTASKS_READ_ONLY` (`D30`) and `GTASKS_API_BASE_URL` (`D28`); never blocks on credentials (`D23`), never launches a browser (`I3`), never writes non-JSON-RPC bytes to `stdout` (`I3`), and resolves/refreshes OAuth access tokens lazily per call via `AuthRuntime` + `createGTasksRestClient` (`D15`, `D19`). |

## Tests

- **In-memory SDK transport tests** (`src/integrations/mcp/server.test.ts`): full `Client` ↔ `Server` handshake over
  `InMemoryTransport` covering `tools/list` (19 tools), `resources/templates/list`, `tools/call` (tasklists, tasks,
  `isError` on `@default` delete & unknown tool & lazy auth failure), `resources/list` composite pagination omitting
  final `nextCursor`, and O(1) `resources/read`.
- **Real `stdio` subprocess test** (`src/integrations/mcp/server.test.ts`): spawns `bun run src/index.ts` with an empty
  temp config directory (`XDG_CONFIG_HOME`), performs `initialize` → `tools/list` → `resources/templates/list` →
  `tools/call` (`tasks_list`), verifying pure JSON-RPC on `stdout` (`I3`) and actionable `isError: true` missing
  credentials guidance (`D23`, `I6`).
