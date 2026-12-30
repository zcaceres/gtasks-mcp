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
| `scenarios/streamable-http/01-http-args-and-dns-rebinding-guards.txt` | `validate-http-request` (`404` on `/sse`, `403` on evil `Host`/`Origin`, `405 Allow: POST` on `GET /mcp`, non-loopback `GTASKS_ALLOWED_ORIGINS` enforcement) [SH-2, SH-3] |

```bash
bun run harness run scenarios/streamable-http
```

## By hand

### 1. Live Streamable HTTP Smoke Check

1. Start `bun run src/index.ts --http --port 3000` and verify only `stderr` prints the listening URL (no `stdout` output, no browser launched). [SH-1, SH-4]
2. Run `curl -i http://127.0.0.1:3000/sse` (expect `404`), `curl -i http://127.0.0.1:3000/mcp` (expect `405` + `Allow: POST`), and `curl -i -H "Origin: https://evil.example" -X POST http://127.0.0.1:3000/mcp` (expect `403`). [SH-2, SH-3]
3. Connect MCP Inspector (`Streamable HTTP` → `http://127.0.0.1:3000/mcp`) and list tools + invoke `tasks_list`. [SH-4]

### 2. Live Access Policy Check (after Slices 03–05)

- [ ] Start `gtasks-mcp --http` without `access.json` and confirm existing open behavior is unchanged. [SH-5]
- [ ] Create an `access.json` granting your Tailscale login one Account, start `gtasks-mcp --http --socket <dir>/mcp.sock` with `GTASKS_ALLOWED_HOSTS` set to your tailnet hostname, and proxy with `tailscale serve --https=8443 unix:<dir>/mcp.sock`:
  - [ ] Confirm `accounts_list` from a tailnet user device shows only the granted Account. [SH-6]
  - [ ] Confirm a tagged device without user identity headers receives HTTP `401`. [SH-6]
- [ ] Configure an OAuth issuer (and optional `offlineAccess`) in `access.json`, connect an MCP client over `https://`, and verify discovery, sign-in, and redacted `stderr` `audit` lines for tool and Task Resource calls. [SH-7, SH-8]
