# Streamable HTTP: Acceptance Criteria

How an **Operator** configures and starts `gtasks-mcp --http` and how an **Agent** connects over MCP `2025-11-25`
Streamable HTTP (`POST /mcp`), guarded against DNS rebinding (`Host`/`Origin` `403`) and sharing the exact same
`McpService` and `createGTasksMcpServer` core.

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Operator and Agent can do and see;
they cite rules rather than restate them. Each slice's [spec](specs/) names the criteria it covers.

Each criterion is one or more Gherkin scenarios tagged with its id (`@SH-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Parse Server Startup Flags.** Select `stdio` (default) or `--http [--host <addr>] [--port <n>]`, rejecting `--host`/`--port` without `--http`, invalid ports, and unknown flags (`D1`, `D12`, `D26`).
2. **Enforce `Host` & `Origin` DNS-Rebinding Guards.** Reject missing/disallowed `Host` and disallowed `Origin` headers with `403 Forbidden` under loopback and non-loopback rules (`D12`, `D26`, `D46`, `I5`).
3. **Enforce Path & Method Routing.** Return `404 Not Found` for unknown paths (including legacy `/sse`) and `405 Method Not Allowed` with `Allow: POST` for non-`POST` methods on `/mcp` (`D12`, `D26`, `I5`).
4. **Serve Stateless MCP Requests on `POST /mcp`.** Handle `initialize`, `tools/list`, `tools/call`, `resources/templates/list`, `resources/list`, and `resources/read` statelessly with `application/json` responses, lazy auth, and secret redaction (`D1`, `D12`, `D23`, `D26`, `I3`, `I6`).

## 1. Parse Server Startup Flags

```gherkin
@SH-1 @D1 @D12 @D26
Scenario: Parse stdio default and --http [--host] [--port] flags while rejecting invalid combinations
  When an Operator passes no flags to gtasks-mcp
  Then startup mode resolves to stdio (D1, D26)
  When an Operator passes --http with optional --host and --port (1..65535)
  Then startup mode resolves to http defaulting to 127.0.0.1:3000 (D12, D26)
  When an Operator passes --host or --port without --http, an invalid port, or an unknown flag
  Then parsing fails fast with a typed error (D26)
```

## 2. Enforce `Host` & `Origin` DNS-Rebinding Guards

```gherkin
@SH-2 @D12 @D26 @I5
Scenario: Reject DNS-rebinding Host and Origin headers with 403 while permitting valid loopback and configured origins
  Given the server is bound to 127.0.0.1:3000
  When an incoming request has Host "127.0.0.1:3000" or "localhost:3000" with no Origin or a loopback Origin
  Then the guard allows the request (D26, I5)
  When an incoming request has a missing Host, wrong port, evil Host "evil.example:3000", or evil Origin "https://evil.example"
  Then the guard rejects the request with HTTP 403 (D26, I5)
  Given the server is bound to non-loopback 0.0.0.0:3000
  When a browser sends an Origin not in GTASKS_ALLOWED_ORIGINS
  Then the guard rejects the request with HTTP 403 (D26, I5)
```

```gherkin
@SH-2 @D26 @D46 @I5
Scenario: A loopback bind behind a local reverse proxy accepts the proxy's listed Host and Origin
  Given the server is bound to 127.0.0.1:3000 with GTASKS_ALLOWED_HOSTS "box.tail.ts.net" and GTASKS_ALLOWED_ORIGINS "https://box.tail.ts.net"
  When a request has Host "box.tail.ts.net" and Origin "https://box.tail.ts.net"
  Then the guard allows it, and loopback Host and Origin values are still allowed (D46)
  When a request has a Host or Origin that is neither loopback nor listed
  Then the guard rejects it with HTTP 403 (D26, D46, I5)
```

## 3. Enforce Path & Method Routing

```gherkin
@SH-3 @D12 @D26 @I5
Scenario: Reject unknown paths with 404 and non-POST methods on /mcp with 405 Allow: POST
  When a client sends a request to /sse or /unknown
  Then the server responds with HTTP 404 (D26, I5)
  When a client sends GET or DELETE to /mcp with a valid Host header
  Then the server responds with HTTP 405 and header Allow: POST (D12, D26)
```

## 4. Serve Stateless MCP Requests on `POST /mcp`

```gherkin
@SH-4 @D1 @D12 @D23 @D26 @I3 @I6
Scenario: Execute MCP 2025-11-25 initialize, tools, and resources statelessly over Streamable HTTP
  Given gtasks-mcp is running in --http mode on a loopback port
  When an Agent connects via MCP StreamableHTTPClientTransport to POST /mcp
  Then initialize, tools/list (14 tools), tools/call, resources/templates/list, resources/list, and resources/read all succeed with application/json responses and zero stdout pollution (D1, D12, D26, I3)
  And lazy auth or upstream errors return redacted isError results without crashing or launching a browser (D23, I3, I6)
```
