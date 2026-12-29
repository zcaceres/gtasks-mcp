# Runbook: MCP Interface

How a person, or an agent, walks the journey by hand: what needs eyes, a client, or a judgment call. Everything that
can be scripted is a scenario or automated test, listed below; the [acceptance criteria](acceptance-criteria.md) each
step shows are in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/mcp-interface/01-mcp-tools-and-resources-core.txt` | All 19 tool definitions + annotations, Task List & Task tool calls (including `@default` delete guard, `""` field clearing, secret redaction), composite-cursor `resources/list` omitting final `nextCursor`, and O(1) `resources/read` [MC-1, MC-2, MC-3, MC-4, MC-5] |
| `scenarios/mcp-interface/02-task-lists-by-title.txt` | Exact case-insensitive `taskListTitle` and `destinationTasklistTitle` resolution plus partial, ambiguous, and doubled-up refusals [MC-7] |
| `scenarios/mcp-interface/03-task-tree.txt` | `tasks_tree` outline for one list or all lists, `includeCompleted`, read-only availability, and 20-page cap [MC-8] |
| `scenarios/mcp-interface/04-subtask-tools.txt` | `tasks_create_many`, `tasks_move_tree`, `tasks_complete_tree`, Task `deadline`, and `tasks_undelete` [MC-3, MC-9] |
| `scenarios/mcp-interface/05-accounts.txt` | `accounts_list`, per-tool `account` targeting, malformed-name refusal, and read-only enforcement across accounts [MC-10] |
| `scenarios/mcp-interface/06-tool-call-time-limit.txt` | `120s` per-tool-call Google Tasks API time limit stopping reads and multi-step tools cleanly with progress reporting [MC-11] |

```bash
bun run harness run scenarios/mcp-interface
```

## By hand

### 1. MCP Inspector / Desktop Client Smoke Check

1. Start `bun run src/index.ts` (or `node dist/index.js`) from Claude Desktop, Cursor, Gemini CLI, or MCP Inspector with no credentials stored; verify `initialize`, `tools/list` (19 tools), and `resources/templates/list` succeed with zero non-JSON-RPC `stdout` output. [MC-1, MC-6]
2. Call `tasks_list` before logging in; verify `isError: true` instructs running `gtasks auth login`. [MC-3]
3. After authenticating via `gtasks auth login`, call `tasklists_list`, `tasks_create`, `tasks_update` (clearing `notes: ""`), `resources/list`, and `resources/read` on one returned `gtasks:///lists/<listId>/tasks/<taskId>` URI. [MC-2, MC-3, MC-4, MC-5]
