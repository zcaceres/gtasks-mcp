# Slice 01: MCP Tools & Resources Core (Tracer Bullet)

Part of the [MCP Interface plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md).

Covers [acceptance criteria](../../acceptance-criteria.md) MC-1 (catalog/template), MC-2, MC-3, MC-4, MC-5.

## Goal

Build the pure `src/mcp/` protocol bounded context (19 Terminology-aligned tool definitions with flat
`additionalProperties: false` JSON Schemas and MCP `2025-11-25` annotations, strict argument parsing, Task Resource URI
formatting/parsing, and composite cursor encode/decode), wire the app-level `src/app/mcp-service.ts` dispatcher linking
`src/mcp/`, `src/tasklists/`, and `src/tasks/`, and expose harness commands (`mcp-tool-catalog`, `mcp-call-tool`,
`list-task-resources`, `read-task-resource`) verified by unit tests and Slice 01 scenario.

**Done when:** the tests below pass, and `scenarios/mcp-interface/01-mcp-tools-and-resources-core.txt` replays cleanly
(`bun run harness run scenarios/mcp-interface/01-mcp-tools-and-resources-core.txt`).

## Scope

**In:** `src/mcp/{nouns,queries,verbs,ports}.ts`, `src/app/mcp-service.ts`, `cli/commands/mcp.ts`, unit tests in
`src/mcp/mcp.test.ts`, and Slice 01 scenario.

**Out:** `@modelcontextprotocol/sdk` transport & `stdio` entrypoint (Slice 02); cross-vendor conformance suite
(Slice 03); Streamable HTTP transport (`streamable-http` journey).

## Vocabulary

- **Agent**, **Task List**, **Task**, **Task Status**, **Due Date**, **Assignment Info**, **Task Resource**, **MCP Tool Catalog** *(derived)*, **Page**
- **list/get/create/update/delete task list**, **list/get/search/create/update/move/delete/clear tasks**, **list task resources**, **read task resource**

## Verbs (`src/mcp/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `parseTaskResourceUri(uri)` | Parses `gtasks:///lists/<taskListId>/tasks/<taskId>` (URL-decoding segments, rejecting empty or `.`/`..` ids, extra path segments, query/hash, or wrong scheme) (D9, D34) | `Invalid Task Resource URI "<uri>": expected gtasks:///lists/<taskListId>/tasks/<taskId>` |
| `decodeResourceCursor(raw)` | Decodes base64url JSON `{ l: nonNegativeInt, t?: nonEmptyString }` (D9, D25) | `Invalid resource cursor` |
| `parseMcpToolCall(name, rawArgs)` | Validates tool name is one of the 19 canonical tools (`D8`) and parses `rawArgs` strictly (rejecting unknown keys per `additionalProperties: false`; accepting `""` or `null` for `tasks_update` `notes`/`due`/`deadline` per `D24`, `D41`) | `Unknown tool: <name>` / `Invalid arguments for <name>: <detail>` |

## Queries (`src/mcp/queries.ts`)

| Function | Definition |
|---|---|
| `mcpToolCatalog(options?)` | Returns the derived **MCP Tool Catalog** — 7 read-only `McpToolDefinition` objects when `options.readOnly === true`, all 19 otherwise — with flat `additionalProperties: false` JSON Schemas and MCP `2025-11-25` annotations (`D8`, `D12`, `D24`, `D30`, `D32`, `D43`) |
| `isMutatingMcpTool(name)` | Returns `true` iff the MCP tool mutates Google Tasks state (`D30`, `I1`) |
| `taskResourceTemplate()` | Returns the MCP Resource Template for `gtasks:///lists/{taskListId}/tasks/{taskId}` (`D9`) |
| `formatTaskResourceUri(taskListId, taskId)` | Formats `gtasks:///lists/<encodedTaskListId>/tasks/<encodedTaskId>` (`D9`) |
| `encodeResourceCursor(cursor)` | Encodes `{ l, t? }` as opaque base64url JSON (`D25`) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `mcp-tool-catalog [--read-only]` | domain | Prints the derived **MCP Tool Catalog** (7 tools with `--read-only`, 19 otherwise) with annotations (`ro`, `dest`, `idem`, `open`) (`D30`, `D32`) |
| `mcp-call-tool [--read-only] <name> [jsonArgs]` | domain | Parses & dispatches an MCP tool call against the world's `gtasks` mock, printing `[ok]` or `[isError]` followed by clean text |
| `list-task-resources [--cursor <c>] [--page-size <n>]` | domain | Calls `listTaskResources` across lists with composite cursor pagination, printing URIs and optional `nextCursor:` |
| `read-task-resource <uri>` | domain | Parses `gtasks:///lists/<taskListId>/tasks/<taskId>` and reads that single task in O(1), printing `uri:` + clean detail |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/mcp/mcp.test.ts`): all 19 tool definitions, flat `additionalProperties: false` schemas,
  `tasks_update` flat `string` schema accepting both `""` and `null` at runtime, unknown tool & extra-key rejection,
  `parseTaskResourceUri` / `formatTaskResourceUri` round-trip & malformed URIs, `encodeResourceCursor` /
  `decodeResourceCursor` round-trip & malformed cursors, and `createMcpService` dispatch including `resources/list`
  composite pagination across lists omitting final `nextCursor`.
- **Scenario:** `scenarios/mcp-interface/01-mcp-tools-and-resources-core.txt`.
