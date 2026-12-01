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
| `scenarios/mcp-interface/01-mcp-tools-and-resources-core.txt` | All 13 tool definitions + annotations, Task List & Task tool calls (including `@default` delete guard, `""` field clearing, secret redaction), composite-cursor `resources/list` omitting final `nextCursor`, and O(1) `resources/read` [MC-1, MC-2, MC-3, MC-4, MC-5] |

```bash
bun run harness run scenarios/mcp-interface
```

## By hand

### 1. MCP Inspector / Desktop Client Smoke Check (after Slice 02 & `cli-and-verification` build `dist/index.js`)

1. Start `bun run src/index.ts` (or `node dist/index.js`) from Claude Desktop, Cursor, Gemini CLI, or MCP Inspector with no credentials stored; verify `initialize`, `tools/list` (13 tools), and `resources/templates/list` succeed with zero non-JSON-RPC `stdout` output. [MC-1, MC-6]
2. Call `tasks_list` before logging in; verify `isError: true` instructs running `gtasks auth login`. [MC-3]
3. After authenticating via `gtasks auth login`, call `tasklists_list`, `tasks_create`, `tasks_update` (clearing `notes: ""`), `resources/list`, and `resources/read` on one returned `gtasks:///lists/<listId>/tasks/<taskId>` URI. [MC-2, MC-3, MC-4, MC-5]
