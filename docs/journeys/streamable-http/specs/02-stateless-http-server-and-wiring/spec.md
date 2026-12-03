# Slice 02: Stateless Streamable HTTP Server & `--http` Wiring

Part of the [Streamable HTTP plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on
[slice 01](../01-http-args-and-dns-rebinding-guards/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) SH-1, SH-2, SH-3, SH-4 over live HTTP.

## Goal

Implement `startStreamableHttpServer()` in `src/integrations/mcp/http.ts` using Node's `http.createServer`, pure
`validateHttpRequest`, and `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` (stateless,
`enableJsonResponse: true`), wire `--http`/`--host`/`--port`/`--read-only` + `GTASKS_ALLOWED_HOSTS`/`GTASKS_ALLOWED_ORIGINS`
in `src/index.ts` (logging only to `stderr`), and verify end-to-end with raw HTTP (`403`/`404`/`405`) and MCP SDK
`StreamableHTTPClientTransport`.

**Done when:** all tests in `src/integrations/mcp/http.test.ts` pass alongside `bun run lint`, `bun run typecheck`,
`bun test`, and `bun run harness run scenarios`.

## Scope

**In:** `src/integrations/mcp/http.ts`, `src/integrations/mcp/http.test.ts`, and `--http` mode wiring in `src/index.ts`.

**Out:** Local `gtasks` CLI & binary build (`cli-and-verification` journey).

## Behavior (`src/integrations/mcp/http.ts` & `src/index.ts`)

| Component | Behavior |
|---|---|
| `startStreamableHttpServer(options)` | Binds `http.createServer` to `host:port`, checks every request with `validateHttpRequest` (`404` on non-`/mcp`, `403` on disallowed `Host`/`Origin`, `405` + `Allow: POST` on non-`POST`), creates a fresh `createGTasksMcpServer(service, options)` + stateless `StreamableHTTPServerTransport({ enableJsonResponse: true })` per request, closes both on response `close`, and redacts secrets on `500` errors (`D12`, `D26`, `D30`, `I5`, `I6`). |
| `src/index.ts` | Calls `parseServerArgs(process.argv.slice(2))`; on error prints message to `stderr` and exits `1`; validates `GTASKS_API_BASE_URL` (`D28`) and `GTASKS_READ_ONLY` (`D30`); in `stdio` mode runs `StdioServerTransport` (zero `stdout` pollution, `I3`); in `http` mode reads `GTASKS_ALLOWED_HOSTS`/`GTASKS_ALLOWED_ORIGINS`, emits `nonLoopbackWarning` (if any) and listening URL to `stderr`, and handles `SIGINT`/`SIGTERM` cleanly (`D1`, `D12`, `D23`, `D26`, `D30`). |

## Tests

- **Live loopback HTTP tests** (`src/integrations/mcp/http.test.ts`): raw HTTP checks for `404` (`/sse`), `405` +
  `Allow: POST` (`GET /mcp`), `403` (evil `Origin` and raw evil `Host` header), plus full MCP SDK
  `StreamableHTTPClientTransport` `Client` handshake (`tools/list`, `tools/call`, `resources/templates/list`,
  `resources/list`, `resources/read`, secret redaction) and CLI `--port 3000` fail-fast subprocess check.
