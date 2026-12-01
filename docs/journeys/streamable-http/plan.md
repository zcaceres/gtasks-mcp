# Streamable HTTP: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- [`REQUIREMENTS.md`](../../../REQUIREMENTS.md): D1, D12, D23, D26, I3, I5, I6.
- Sibling `~/fetch-mcp/src/mcp/http.ts` (`D32`) and `~/markdownify-mcp/REQUIREMENTS.md` (`D33`): loopback/non-loopback `Host`/`Origin` DNS-rebinding guards, stateless `StreamableHTTPServerTransport` with `enableJsonResponse: true`, `403`/`404`/`405` (`Allow: POST`) routing, and non-loopback `stderr` warning.
- MCP `2025-11-25` Streamable HTTP transport specification (`@modelcontextprotocol/sdk@1.32.2` `StreamableHTTPServerTransport`).

## Shape

Pure `src/http/` validates startup CLI flags (`parseServerArgs`) and HTTP transport guards (`validateHttpRequest`
checking path `/mcp`, `Host`/`Origin` DNS-rebinding rules for loopback & non-loopback bindings, and `POST` method).
`src/integrations/mcp/http.ts` wraps Node's `http.createServer` with `StreamableHTTPServerTransport` (stateless per
request, `enableJsonResponse: true`) backed by `createGTasksMcpServer(service)`, and `src/index.ts` wires `--http`
mode while keeping `stdio` as default and writing startup logs/warnings only to `stderr`.

## Contexts, verbs and queries

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/http/` | `ServerMode`, `HttpAllowlist`, `HttpGuardError`, `HttpRequestMeta` | `parseServerArgs`, `validateHttpRequest` | `normalizeHost`, `isLoopbackHost`, `nonLoopbackWarning`, `parseAllowedList` | `parse-server-args`, `check-http-request` |

## External systems

| System | What we need from it | World commands |
|---|---|---|
| `mcp` (HTTP) | Node `http.createServer` + `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` | *(tested via real `127.0.0.1:0` HTTP server with `fetch` and `StreamableHTTPClientTransport`)* |

## Slices

### Done

1. **01 — HTTP Startup Flags & DNS-Rebinding Guard Core (Tracer Bullet).** Pure `src/http/{nouns,queries,verbs}.ts`, harness commands (`parse-server-args`, `check-http-request`), unit tests, and Slice 01 scenario. Covers SH-1, SH-2, SH-3.
   ([spec](specs/01-http-args-and-dns-rebinding-guards/spec.md), `scenarios/streamable-http/01-http-args-and-dns-rebinding-guards.txt`)
2. **02 — Stateless Streamable HTTP Server & `--http` Wiring.** Implemented `startStreamableHttpServer()` in `src/integrations/mcp/http.ts`, wired `--http`/`--host`/`--port` + `GTASKS_ALLOWED_HOSTS`/`GTASKS_ALLOWED_ORIGINS` in `src/index.ts`, and added live loopback HTTP (`403`/`404`/`405`/redaction) + MCP SDK `StreamableHTTPClientTransport` integration tests. Covers SH-1, SH-2, SH-3, SH-4.
   ([spec](specs/02-stateless-http-server-and-wiring/spec.md))

### Next

_All planned slices for `streamable-http` are complete._

## Deferred

- Built-in HTTP bearer auth / multi-tenant OAuth: out of scope; operators place non-loopback HTTP behind an authenticating reverse proxy (`D2`, `D26`).
- Legacy HTTP+SSE (`/sse`): intentionally returns `404` (`D2`, `I5`).
- Read-only `--read-only` startup flag: final journey `read-only-mode` (`D17`).
