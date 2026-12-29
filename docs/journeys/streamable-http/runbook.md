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
| `scenarios/streamable-http/03-access-gate.txt` | `http-access-startup` (open without an Access Policy, gated with one, `--no-auth` refused beside one), `authenticate-tailscale` (socket only), `check-request-size` (`413`, `411`) [SH-5, SH-6, SH-7] |

```bash
bun run harness run scenarios/streamable-http
```

## By hand

### 1. Live Streamable HTTP Smoke Check

1. Start `bun run src/index.ts --http --port 3000` and verify only `stderr` prints the listening URL (no `stdout` output, no browser launched). [SH-1, SH-4]
2. Run `curl -i http://127.0.0.1:3000/sse` (expect `404`), `curl -i http://127.0.0.1:3000/mcp` (expect `405` + `Allow: POST`), and `curl -i -H "Origin: https://evil.example" -X POST http://127.0.0.1:3000/mcp` (expect `403`). [SH-2, SH-3]
3. Connect MCP Inspector (`Streamable HTTP` → `http://127.0.0.1:3000/mcp`) and list tools + invoke `tasks_list`. [SH-4]

### 2. Live Access Policy Check

Needs a tailnet and an OAuth issuer, so it can't be scripted.

1. Without `access.json`, repeat check 1: nothing differs. [SH-5]
2. Write an `access.json` granting your Tailscale login one Account, start `gtasks-mcp --http --socket <dir>/mcp.sock`,
   run `tailscale serve --https=8443 unix:<dir>/mcp.sock`, and list the tailnet hostname in `GTASKS_ALLOWED_HOSTS`.
   From another tailnet device, `accounts_list` shows only the granted Account; a tagged device gets `401`. [SH-6]
3. Add an OAuth issuer, connect an MCP client to the `https://` URL, and check it finds the Protected Resource
   Metadata, signs in at the issuer, and its calls appear in the `audit` lines on `stderr`. [SH-7]

