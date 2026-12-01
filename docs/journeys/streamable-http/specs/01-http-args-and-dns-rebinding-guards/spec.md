# Slice 01: HTTP Startup Flags & DNS-Rebinding Guard Core (Tracer Bullet)

Part of the [Streamable HTTP plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md).

Covers [acceptance criteria](../../acceptance-criteria.md) SH-1, SH-2, SH-3.

## Goal

Build the pure `src/http/` bounded context for parsing `gtasks-mcp` startup flags (`stdio` vs `--http [--host] [--port]`),
parsing `GTASKS_ALLOWED_HOSTS`/`GTASKS_ALLOWED_ORIGINS`, generating non-loopback startup warnings, and enforcing
`/mcp`-only `404`, `Host`/`Origin` DNS-rebinding `403` (`I5`), and `POST`-only `405 Allow: POST` (`D12`, `D26`). Expose
`parse-server-args` and `check-http-request` in the harness with unit tests and Slice 01 scenario.

**Done when:** the tests below pass, and `scenarios/streamable-http/01-http-args-and-dns-rebinding-guards.txt` replays
cleanly (`bun run harness run scenarios/streamable-http/01-http-args-and-dns-rebinding-guards.txt`).

## Scope

**In:** `src/http/{nouns,queries,verbs,http.test}.ts`, `cli/commands/http.ts`, and Slice 01 scenario.

**Out:** Live Node HTTP server + `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` + `src/index.ts` `--http`
wiring (Slice 02).

## Verbs (`src/http/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `parseServerArgs(argv)` | Defaults to `stdio`; parses `--http`, `--host <addr>` / `--host=<addr>`, `--port <1..65535>` / `--port=<1..65535>`; refuses `--host`/`--port` without `--http`, blank host, invalid port, or unknown flags (D12, D26) | `--host requires a value` / `Invalid --port "<v>": must be an integer between 1 and 65535` / `--host requires --http` / `--port requires --http` / `Unknown flag: <f>` |
| `validateHttpRequest(req, config)` | Checks path === `/mcp` (`404`), validates `Host` and optional `Origin` for loopback & non-loopback bindings (`403`; `I5`, `D26`), then checks method === `POST` (`405` with `Allow: POST`) | `404 Not Found` / `403 Forbidden Host header: "<h>"` / `403 Forbidden Origin header: "<o>"` / `405 Method Not Allowed` |

## Queries (`src/http/queries.ts`)

| Function | Definition |
|---|---|
| `normalizeHost(hostname)` | Strips brackets/trailing dots, lowercases, and canonicalizes IPv6 literals (`D26`) |
| `isLoopbackHost(host)` | Returns `true` iff normalized hostname is `127.0.0.1`, `localhost`, or canonical IPv6 `::1` (`D26`) |
| `nonLoopbackWarning(host)` | Returns a `stderr` warning string advising an authenticating reverse proxy when `!isLoopbackHost(host)`, or `undefined` for loopback (`D26`) |
| `parseAllowedList(raw)` | Splits comma-separated non-empty trimmed entries from `GTASKS_ALLOWED_HOSTS` / `GTASKS_ALLOWED_ORIGINS` (`D26`) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `parse-server-args [flags...]` | domain | Parses `gtasks-mcp` startup flags and prints resolved mode (and non-loopback warning if any) |
| `check-http-request <method> <path> [--bound-host <h>] [--bound-port <p>] [--host <h>] [--origin <o>] [--allowed-hosts <csv>] [--allowed-origins <csv>]` | domain | Evaluates `validateHttpRequest` and prints `allow` or `<status> <message>` |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/http/http.test.ts`): `parseServerArgs` defaults, `--http`, `--host`/`--port` (space and `=` forms), IPv6 `[::1]`, error cases; `validateHttpRequest` for loopback valid/evil `Host`/`Origin`, wrong port, missing `Host`, trailing-slash `Origin`, non-loopback `0.0.0.0` + `GTASKS_ALLOWED_HOSTS`/`GTASKS_ALLOWED_ORIGINS`, `/sse` `404`, and `GET /mcp` `405` with `Allow: POST`.
- **Scenario:** `scenarios/streamable-http/01-http-args-and-dns-rebinding-guards.txt`.
