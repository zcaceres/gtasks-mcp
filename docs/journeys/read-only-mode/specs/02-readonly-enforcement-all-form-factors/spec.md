# Slice 02: Defense-in-Depth Read-Only Enforcement Across MCP (`stdio` + `--http`) & CLI (`gtasks`)

Part of the [Read-Only Mode plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on
[slice 01](../01-access-mode-and-readonly-oauth/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) RO-3, RO-4.

## Goal

Enforce invariant **`I1`** across all three Form Factors (`cli`, `mcp-stdio`, `mcp-http`):
- Advertise only the 5 read-only tools in MCP `tools/list` when started with `--read-only` or `GTASKS_READ_ONLY=true` (`D30`).
- Locally refuse all 8 mutating operations (`tasklists_{create,update,delete}`, `tasks_{create,update,move,delete,clear}`) before calling Google Tasks API whenever effective **Access Mode** is `read-only` (from `--read-only`, `GTASKS_READ_ONLY=true`, or `tasks.readonly`-only stored credentials), while allowing all reads and MCP resources (`RO-3`, `RO-4`, `D30`, `I1`).

**Done when:** `scenarios/read-only-mode/02-readonly-enforcement-all-form-factors.txt` replays cleanly,
`src/integrations/mcp/readonly.test.ts` passes across MCP SDK, Streamable HTTP, and CLI, plus `bun run lint`,
`bun run typecheck`, `bun run verify:replay`, `bun test`, and `bun run harness run scenarios` are green.

## Scope

**In:** `mcpToolCatalog(options?)` & `isMutatingMcpTool` in `src/mcp/queries.ts`, read-only guards in
`src/app/mcp-service.ts` & `src/app/cli-runner.ts`, `--read-only` flag in `src/integrations/mcp/args.ts` &
`src/cli/verbs.ts`, `src/integrations/mcp/{server,http}.ts`, `src/index.ts`, `src/cli.ts`, harness updates in
`cli/commands/mcp.ts`, Slice 02 scenario, and `src/integrations/mcp/readonly.test.ts`.

## Queries (`src/mcp/queries.ts`)

| Function | Definition |
|---|---|
| `mcpToolCatalog(options?)` | Returns the 5 read-only tools when `options.readOnly === true`, or all 13 tools otherwise (`D8`, `D30`, `D32`) |
| `isMutatingMcpTool(name)` | Returns `true` iff `name` is one of the 8 mutating tools (`tasklists_{create,update,delete}`, `tasks_{create,update,move,delete,clear}`) (`D30`, `I1`) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `mcp-tool-catalog [--read-only]` | domain | Prints the derived **MCP Tool Catalog** (5 read-only tools with `--read-only`, 13 otherwise) (`D30`, `D32`) |
| `mcp-call-tool [--read-only] <name> [jsonArgs]` | domain | Evaluates effective Access Mode from `--read-only`, `GTASKS_READ_ONLY`, and stored credentials; refuses all 8 mutating tools locally when `read-only` (`I1`) |

## Placeholders

*(None.)*

## Tests

- **Integration tests** (`src/integrations/mcp/readonly.test.ts`): `--read-only` parsing in `stdio` and `--http` server args, 5-tool filtering & all 8 local mutation refusals across MCP SDK, live Streamable HTTP, and CLI (including `tasks.readonly` stored credentials and invalid `GTASKS_READ_ONLY` fail-fast), while allowing all 5 read-only tools and MCP resources (`RO-1..RO-4`, `D30`, `I1`).
- **Scenario:** `scenarios/read-only-mode/02-readonly-enforcement-all-form-factors.txt`.
