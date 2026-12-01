# Runbook: Streamable HTTP

How a person, or an agent, walks the journey by hand. Everything that can be scripted is a scenario or automated test,
listed below; the [acceptance criteria](acceptance-criteria.md) each step shows are in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/streamable-http/01-http-args-and-dns-rebinding-guards.txt` | `parse-server-args` (`stdio`/`--http`/`--host`/`--port`/errors) and `check-http-request` (`404` on `/sse`, `403` on evil `Host`/`Origin`, `405 Allow: POST` on `GET /mcp`, non-loopback `GTASKS_ALLOWED_ORIGINS` enforcement) [SH-1, SH-2, SH-3] |

```bash
bun run harness run scenarios/streamable-http
```

## By hand

### 1. Live Streamable HTTP Smoke Check (after Slice 02)

1. Start `bun run src/index.ts --http --port 3000` and verify only `stderr` prints the listening URL (no `stdout` output, no browser launched). [SH-1, SH-4]
2. Run `curl -i http://127.0.0.1:3000/sse` (expect `404`), `curl -i http://127.0.0.1:3000/mcp` (expect `405` + `Allow: POST`), and `curl -i -H "Origin: https://evil.example" -X POST http://127.0.0.1:3000/mcp` (expect `403`). [SH-2, SH-3]
3. Connect MCP Inspector (`Streamable HTTP` → `http://127.0.0.1:3000/mcp`) and list tools + invoke `tasks_list`. [SH-4]
