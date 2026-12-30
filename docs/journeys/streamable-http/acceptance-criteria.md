# Streamable HTTP: Acceptance Criteria

How an **Operator** configures and starts `gtasks-mcp --http` (over TCP or `--socket`) and how an **Agent** connects
over MCP `2025-11-25` Streamable HTTP (`POST /mcp`), guarded against DNS rebinding (`Host`/`Origin` `403`) and an
optional **Access Policy** over the same shared MCP tool and resource core ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Operator and Agent can do and see;
they cite rules rather than restate them.

Each criterion is one or more Gherkin scenarios tagged with its id (`@SH-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Parse Server Startup Flags.** Select `stdio` by default or `--http` with optional TCP bind, unix `--socket`, `--no-auth`, or `--public`, rejecting invalid combinations and unknown flags.
2. **Enforce `Host` & `Origin` DNS-Rebinding Guards.** Reject missing or disallowed `Host` and `Origin` headers with `403 Forbidden` under loopback, unix-socket, and non-loopback rules.
3. **Enforce Path & Method Routing.** Return `404 Not Found` for unknown paths, `405 Method Not Allowed` with `Allow: POST` for non-`POST` methods on `/mcp`, and serve enabled OAuth `/.well-known/*` metadata routes on `GET`.
4. **Serve Stateless MCP Requests on `POST /mcp`.** Handle MCP initialization, tools, and **Task Resources** statelessly with JSON responses, lazy auth, and secret redaction.
5. **Gate Callers with an Optional Access Policy.** Serve openly without an **Access Policy**, or authenticate callers through pluggable **Auth Providers**, enforce per-**Principal** **Grants**, serve OAuth metadata, enforce `--public` and rate/size limits, and emit redacted `stderr` audit lines.

## 1. Parse Server Startup Flags

```gherkin
@SH-1 @D1 @D26
Scenario: Default to stdio mode when no transport flags are passed
  When an Operator passes no flags to gtasks-mcp
  Then startup mode resolves to stdio

@SH-1 @D12 @D26 @D47 @D50
Scenario: Enable Streamable HTTP mode with --http, optional TCP bind or --socket, and optional --no-auth or --public
  When an Operator passes --http with optional --host and --port (1..65535) or an absolute --socket path, and optional --no-auth or --public
  Then startup mode resolves to http defaulting to 127.0.0.1:3000

@SH-1 @D26 @D46 @D47 @D50
Scenario: Refuse invalid HTTP flag combinations or unknown flags
  When an Operator passes --host, --port, --socket, --no-auth, or --public without --http, combines --socket with --host or --port, passes a relative --socket path or invalid port, or passes an unknown flag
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

@SH-2 @D26 @D47 @I5
Scenario: Validate X-Forwarded-Host on a unix socket listener
  Given the server listens on a unix socket with GTASKS_ALLOWED_HOSTS "box.tail.ts.net:8443"
  When a proxied request arrives with Host "localhost" and X-Forwarded-Host "box.tail.ts.net:8443"
  Then the guard allows it, and an unlisted X-Forwarded-Host is rejected with HTTP 403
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

@SH-3 @D26 @D48 @D49 @I5
Scenario: Guard enabled OAuth /.well-known/* metadata routes with Host and Origin checks
  Given an Access Policy enables an OAuth issuer
  When a client sends GET to the Protected Resource Metadata path or enabled Authorization Server Metadata path with a disallowed Host or Origin
  Then the guard rejects the request with HTTP 403
  And when OAuth is not enabled those metadata paths return HTTP 404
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

## 5. Gate Callers with an Optional Access Policy

```gherkin
@SH-5 @D46
Scenario: Serve openly when no Access Policy is configured
  Given GTASKS_ACCESS_FILE is unset and no default access.json exists
  When an Operator starts gtasks-mcp --http with or without --no-auth
  Then requests passing Host and Origin guards are served without authentication, audit lines, or rate and size limits

@SH-5 @D46
Scenario: Gate startup with an Access Policy and fail fast on invalid configuration or conflicts
  Given an Access Policy exists
  When an Operator starts gtasks-mcp --http
  Then the server starts gated
  And starting with --no-auth beside an Access Policy fails fast at startup

@SH-5 @D46
Scenario: Fail fast when GTASKS_ACCESS_FILE is explicitly blank or missing, or policy is malformed
  When an Operator sets GTASKS_ACCESS_FILE to a blank or missing path, or supplies a malformed policy, duplicate Principal, unsupported provider, or unknown defaultAccount
  Then startup fails fast with a typed error instead of starting open

@SH-6 @D47 @I7
Scenario: Trust Tailscale identity on an owner-only unix socket
  Given the server listens on --socket with Tailscale identity enabled
  When a request carries Tailscale-User-Login over the unix socket
  Then the caller is authenticated as tailscale:<login>
  And the created socket directory has mode 0700 and the socket has mode 0600, while an existing group- or world-accessible directory is refused without changing its mode

@SH-6 @D47 @I7
Scenario: Reject Tailscale identity headers received on a TCP listener
  Given the server listens on TCP with an Access Policy
  When a request carries Tailscale-User-Login over TCP
  Then the server rejects the request with HTTP 401

@SH-6 @D30 @D43 @D46 @I1 @I7
Scenario: Enforce per-Principal Account Grants, scoped Resources, and read-only tool hiding
  Given a Principal is granted "default" read-write and "work" read-only
  When the Principal calls tools or reads Task Resources
  Then accounts_list shows only its signed-in granted Accounts with its defaultAccount marked isDefault
  And Task Resources operate on its defaultAccount
  And mutating "work" or targeting an ungranted Account is refused locally before calling Google Tasks API
  And a Principal whose granted Accounts are all read-only sees only the 7 read-only tools in tools/list

@SH-6 @D52 @I3 @I6
Scenario: Emit redacted stderr audit lines for gated tool calls and Task Resource operations
  Given the server is gated by an Access Policy
  When an authenticated Principal calls a tool or reads Task Resources
  Then each operation writes one quoted audit line to stderr with effective Access Mode and without arguments, task content, or secrets

@SH-6 @D46 @D47 @D52 @I6
Scenario: Refuse unauthenticated callers with 401 and unmapped Principals with 403
  Given the server is gated by an Access Policy
  When a request has no accepted credentials or authenticates as a Principal with no rule in the policy
  Then the server returns HTTP 401 or HTTP 403 respectively and writes a throttled credential-free refusal line to stderr

@SH-7 @D48 @D51 @I6
Scenario: Verify OAuth bearer tokens across JWT, Google tokeninfo, and RFC 7662 introspection issuers
  Given an Access Policy configures one or more OAuth issuers sharing one resource URL
  When an Agent sends an Authorization Bearer token
  Then each token is verified only by its matching issuer using JWKS, Google tokeninfo POST, or RFC 7662 introspection POST with file-loaded client secret
  And email subjects require explicit email_verified=true unless an issuer explicitly opts out and match case-insensitively
  And an invalid token returns HTTP 401 with WWW-Authenticate error="invalid_token", while an unreachable or saturated issuer returns HTTP 503 with Retry-After

@SH-7 @D26 @D48 @I5
Scenario: Serve guarded RFC 9728 Protected Resource Metadata
  Given an Access Policy enables one or more OAuth issuers
  When an Agent sends GET to the Protected Resource Metadata path with an allowed Host
  Then the server returns RFC 9728 JSON with scopes_supported without authentication

@SH-7 @D26 @D49 @I5
Scenario: Serve guarded opt-in offlineAccess Authorization Server Metadata
  Given an Access Policy enables offlineAccess on one OAuth issuer
  When an Agent sends GET to /.well-known/oauth-authorization-server with an allowed Host
  Then the server returns cached, deduplicated issuer metadata with this server's origin as issuer and offline consent parameters on authorization_endpoint

@SH-8 @D51
Scenario: Enforce gated rate limits, bad-credential lockouts, and streamed 1 MiB body limits
  Given the server is gated by an Access Policy
  When a client exceeds per-address or per-Principal request rates, sends repeated rejected credentials, or sends a body exceeding 1 MiB via Content-Length or chunked streaming
  Then the server returns HTTP 429 with Retry-After or HTTP 413
  And missing-auth discovery 401 probes do not trigger bad-credential lockouts

@SH-8 @D50
Scenario: Enforce --public startup, Content-Length, and 1-hour token lifetime hardening
  Given an Operator starts gtasks-mcp --http --public
  When startup validates preconditions and serves requests
  Then startup succeeds only on --socket with an https-only OAuth Access Policy and no --no-auth, disables Tailscale identity, returns HTTP 411 when Content-Length is missing, and enforces the 1-hour maximum token lifetime
```
