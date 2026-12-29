# Streamable HTTP: Acceptance Criteria

How an **Operator** configures and starts `gtasks-mcp --http` and how an **Agent** connects over MCP `2025-11-25`
Streamable HTTP (`POST /mcp`), guarded against DNS rebinding (`Host`/`Origin` `403`) over the same shared MCP tool
and resource core ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Operator and Agent can do and see;
they cite rules rather than restate them.

Each criterion is one or more Gherkin scenarios tagged with its id (`@SH-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Parse Server Startup Flags.** Select `stdio` by default or `--http` with optional bind address and port, rejecting invalid combinations and unknown flags.
2. **Enforce `Host` & `Origin` DNS-Rebinding Guards.** Reject missing or disallowed `Host` and `Origin` headers with `403 Forbidden` under loopback and non-loopback rules.
3. **Enforce Path & Method Routing.** Return `404 Not Found` for unknown paths and `405 Method Not Allowed` with `Allow: POST` for non-`POST` methods on `/mcp`.
4. **Serve Stateless MCP Requests on `POST /mcp`.** Handle MCP initialization, tools, and **Task Resources** statelessly with JSON responses, lazy auth, and secret redaction.

## 1. Parse Server Startup Flags

```gherkin
@SH-1 @D1 @D26
Scenario: Default to stdio mode when no transport flags are passed
  When an Operator passes no flags to gtasks-mcp
  Then startup mode resolves to stdio

@SH-1 @D12 @D26
Scenario: Enable Streamable HTTP mode with --http and optional --host and --port
  When an Operator passes --http with optional --host and --port (1..65535)
  Then startup mode resolves to http defaulting to 127.0.0.1:3000

@SH-1 @D26
Scenario: Refuse --host or --port without --http, invalid ports, or unknown flags
  When an Operator passes --host or --port without --http, an invalid port, or an unknown flag
  Then parsing fails fast with a typed error
```

## 2. Enforce `Host` & `Origin` DNS-Rebinding Guards

```gherkin
@SH-2 @D12 @D26 @I5
Scenario: Allow valid loopback Host and Origin headers on a loopback bind
  Given the server is bound to 127.0.0.1:3000
  When an incoming request has Host "127.0.0.1:3000" or "localhost:3000" with no Origin or a loopback Origin
  Then the guard allows the request

@SH-2 @D12 @D26 @I5
Scenario: Reject missing or disallowed Host and Origin headers on a loopback bind
  Given the server is bound to 127.0.0.1:3000
  When an incoming request has a missing Host, wrong port, evil Host "evil.example:3000", or evil Origin "https://evil.example"
  Then the guard rejects the request with HTTP 403

@SH-2 @D12 @D26 @I5
Scenario: Reject unlisted browser Origins on a non-loopback bind
  Given the server is bound to non-loopback 0.0.0.0:3000
  When a browser sends an Origin not in GTASKS_ALLOWED_ORIGINS
  Then the guard rejects the request with HTTP 403

@SH-2 @D26 @I5
Scenario: Accept allowlisted proxy Host and Origin alongside loopback values on a loopback bind
  Given the server is bound to 127.0.0.1:3000 with GTASKS_ALLOWED_HOSTS "box.tail.ts.net" and GTASKS_ALLOWED_ORIGINS "https://box.tail.ts.net"
  When a request has Host "box.tail.ts.net" and Origin "https://box.tail.ts.net"
  Then the guard allows it, and loopback Host and Origin values remain allowed

@SH-2 @D26 @I5
Scenario: Reject unlisted non-loopback Host or Origin on an allowlisted loopback bind
  Given the server is bound to 127.0.0.1:3000 with GTASKS_ALLOWED_HOSTS "box.tail.ts.net" and GTASKS_ALLOWED_ORIGINS "https://box.tail.ts.net"
  When a request has a Host or Origin that is neither loopback nor listed
  Then the guard rejects it with HTTP 403
```

## 3. Enforce Path & Method Routing

```gherkin
@SH-3 @D12 @D26 @I5
Scenario: Reject unknown paths including legacy /sse with 404
  When a client sends a request to /sse or /unknown
  Then the server responds with HTTP 404

@SH-3 @D12 @D26
Scenario: Reject non-POST methods on /mcp with 405 and Allow: POST
  When a client sends GET or DELETE to /mcp with a valid Host header
  Then the server responds with HTTP 405 and header Allow: POST
```

## 4. Serve Stateless MCP Requests on `POST /mcp`

```gherkin
@SH-4 @D1 @D12 @D23 @D26 @I3 @I6
Scenario: Execute MCP 2025-11-25 initialize, tools, and resources statelessly over Streamable HTTP
  Given gtasks-mcp is running in --http mode on a loopback port
  When an Agent connects over Streamable HTTP to POST /mcp
  Then initialize, tools/list (19 tools), tools/call, resources/templates/list, resources/list, and resources/read all succeed with application/json responses and zero stdout pollution
  And lazy auth or upstream errors return redacted isError results without crashing or launching a browser
```
