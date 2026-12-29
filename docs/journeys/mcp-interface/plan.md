# MCP Interface: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- Model Context Protocol `2025-11-25` specification (`modelcontextprotocol.io`): `stdio` transport, tool schemas/annotations, `outputSchema` / Structured Content, Resources, and Resource Templates.

## Shape

An **Agent** connects to `gtasks-mcp` over `stdio` (`2025-11-25`). Pure protocol primitives in `src/mcp/` define the
19 tool catalog entries (flat `additionalProperties: false` schemas + MCP `2025-11-25` annotations; `D8`, `D12`, `D24`),
strict argument parsing, **Task Resource** URI parsing/formatting (`gtasks:///lists/<taskListId>/tasks/<taskId>`; `D9`),
and composite cursor encode/decode (`D9`). An app-level dispatcher (`src/app/mcp-service.ts`) links `src/mcp/`,
`src/tasklists/`, and `src/tasks/` over port interfaces — shared by the harness (`cli/commands/mcp.ts`), the reusable
MCP SDK server (`src/integrations/mcp/server.ts`), and Streamable HTTP (`streamable-http`). `src/index.ts` wires
the `stdio` and `--http` entrypoints with lazy `AuthRuntime` (`D23`, `D26`, `D30`, `I3`).

## Contexts, verbs and queries

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/mcp/` | `TaskResourceUri`, `TaskResourceTemplate`, `ResourceCursor`, `McpToolName`, `McpToolDefinition`, `McpToolAnnotations`, `McpToolResult`, `TaskResourceItem`, `TaskResourcePage`, `TaskResourceContent`, `McpError` | `parseTaskResourceUri`, `decodeResourceCursor`, `parseMcpToolCall` | `mcpToolCatalog`, `isMutatingMcpTool`, `taskResourceTemplate`, `formatTaskResourceUri`, `encodeResourceCursor` | `mcp-tool-catalog`, `mcp-call-tool`, `list-task-resources`, `read-task-resource` |

*(App-level composition in `src/app/mcp-service.ts` links `src/mcp/`, `src/tasklists/`, and `src/tasks/` without bounded contexts importing each other.)*

## External systems

| System | What we need from it | World commands |
|---|---|---|
| `gtasks` | Existing mock & REST client for all 5 `tasklists` and 7 `tasks` endpoints | `gtasks fail-next <status> [detail...]`, `gtasks clear-lists`, `gtasks endless-pages` (D20, D39), `gtasks slow <seconds>s` (D44) |
| `mcp` | `@modelcontextprotocol/sdk` `Server` + `StdioServerTransport` (reusable in `streamable-http`) | *(tested via SDK in-memory transport & real `stdio` subprocess)* |

## Slices

### Done

1. **01 — MCP Tools & Resources Core (Tracer Bullet).** Pure `src/mcp/{nouns,queries,verbs,ports}.ts`, app-level `src/app/mcp-service.ts` linking `src/mcp/`, `src/tasklists/`, and `src/tasks/`, harness commands (`mcp-tool-catalog`, `mcp-call-tool`, `list-task-resources`, `read-task-resource`), unit tests, and Slice 01 scenario. Covers MC-1 (catalog/template), MC-2, MC-3, MC-4, MC-5.
   (`scenarios/mcp-interface/01-mcp-tools-and-resources-core.txt`)
2. **02 — MCP SDK Server & `stdio` Entrypoint (`gtasks-mcp`).** Installed `@modelcontextprotocol/sdk@^1.32.2`, implemented reusable `createGTasksMcpServer()` in `src/integrations/mcp/server.ts` and `stdio` entrypoint `src/index.ts` with lazy `AuthRuntime` (`D23`, `I3`), plus SDK in-memory and real `stdio` subprocess integration tests. Covers MC-1, MC-2, MC-3, MC-4, MC-5 (over real MCP protocol).
3. **03 — Cross-Vendor MCP `2025-11-25` Conformance Suite.** Added automated conformance tests verifying flat JSON Schema (`additionalProperties: false`, no `$ref`, no union types), MCP `2025-11-25` annotations, unknown-tool/extra-arg refusal, lazy auth error redaction, and `resources/list` cursor compliance across Claude, Gemini, and OpenAI constraints. Covers MC-6.
4. **04 — Subtask orchestration, Deadline & Undelete.** `tasks_tree`, `tasks_move_tree`, `tasks_complete_tree`, `tasks_create_many`, `tasks_undelete`, and Task `deadline`: pure plans in `src/tasks/verbs.ts` (`planMoveTree`, `planCompleteTree`, `parseTaskOutline`, `validateUndeleteTaskRequest`, `parseDeadline`), wired in `src/app/mcp-service.ts` and CLI `--deadline`. Covers MC-3, MC-8, and MC-9 (`D39`–`D42`).
   (`scenarios/mcp-interface/02-task-lists-by-title.txt`, `scenarios/mcp-interface/03-task-tree.txt`, `scenarios/mcp-interface/04-subtask-tools.txt`)
5. **05 — Several accounts.** `accounts_list`, the `account` argument on every tool (`src/app/mcp-service.ts`), Account names and strict `GTASKS_CREDENTIALS_PATH` isolation in `src/auth/`, `--account` on the CLI, and account-aware `401` hints. Covers MC-10 (`D43`).
   (`scenarios/mcp-interface/05-accounts.txt`)
6. **06 — Tool call time limit.** `MCP_TOOL_CALL_TIME_LIMIT_MS` and `toolCallTimeLimitPassed` / `toolCallTimeLimitMessage` in `src/mcp/`, checked before each Google Tasks API call by `beforeEachGoogleCall` in `src/app/mcp-service.ts` and threaded into `src/integrations/gtasks/client.ts` retries via `src/shared/time-limit.ts`; world command `gtasks slow <seconds>s`. Covers MC-11 (`D44`).
   (`scenarios/mcp-interface/06-tool-call-time-limit.txt`)

### Next

_All planned slices for `mcp-interface` are complete._

## Deferred

- MCP Prompts / Sampling / Subscriptions: not requested (`D2`).
