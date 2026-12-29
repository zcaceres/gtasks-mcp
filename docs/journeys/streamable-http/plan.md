# Streamable HTTP: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- MCP `2025-11-25` Streamable HTTP transport specification (`modelcontextprotocol.io`).

## Shape

Pure `src/http/` validates HTTP transport guards (`validateHttpRequest` checking path `/mcp`, `Host`/`Origin`
DNS-rebinding rules for loopback & non-loopback bindings, and `POST` method), while `src/integrations/mcp/args.ts`
parses startup CLI flags (`parseServerArgs`). `src/integrations/mcp/http.ts` wraps Node's `http.createServer` with
`StreamableHTTPServerTransport` (stateless per request, `enableJsonResponse: true`) backed by
`createGTasksMcpServer(service, options)`, and `src/index.ts` wires `--http` mode while keeping `stdio` as default and
writing startup logs/warnings only to `stderr`.

## Contexts, verbs and queries

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/http/` | `HttpAllowlist`, `HttpGuardError`, `HttpRequestMeta`, `HttpSizeError`, `PublicStartupFacts` | `validateHttpRequest`, `httpAccessStartup`, `checkRequestSize`, `allowPublicStartup` | `normalizeHost`, `isLoopbackHost`, `nonLoopbackWarning`, `parseAllowedList` | `validate-http-request`, `http-access-startup`, `check-request-size` |
| `src/access/` | `Principal`, `AuthRequest`, `AuthOutcome`, `AccessPolicy`, `Grant`, `OAuthResourceConfig`, `RateLimit` | `authenticateTailscale`, `firstAuthOutcome`, `parseAccessPolicy`, `grantFor`, `authorizeAccount`, `takeRequest` | `grantedAccounts`, `auditLine` | `authenticate-tailscale` |

## External systems

| System | What we need from it | World commands |
|---|---|---|
| `mcp` (HTTP) | Node `http.createServer` + `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` | *(tested via real `127.0.0.1:0` HTTP server with `fetch` and `StreamableHTTPClientTransport`)* |
| `oauth-resource` | OAuth issuers' JWKS, discovery metadata, Google tokeninfo and RFC 7662 introspection (`src/integrations/oauth-resource/`, with `mock.ts` serving a signing issuer) | *(tested via a mock issuer on `127.0.0.1:0` and an injected `fetch`)* |

## Slices

### Done

1. **01 — HTTP Startup Flags & DNS-Rebinding Guard Core (Tracer Bullet).** Pure `src/http/{nouns,queries,verbs}.ts`, edge flag parser `src/integrations/mcp/args.ts`, harness command (`validate-http-request`), unit tests, and Slice 01 scenario. Covers SH-1, SH-2, SH-3.
   (`scenarios/streamable-http/01-http-args-and-dns-rebinding-guards.txt`)
2. **02 — Stateless Streamable HTTP Server & `--http` Wiring.** Implemented `startStreamableHttpServer()` in `src/integrations/mcp/http.ts`, wired `--http`/`--host`/`--port` + `GTASKS_ALLOWED_HOSTS`/`GTASKS_ALLOWED_ORIGINS` in `src/index.ts`, and added live loopback HTTP (`403`/`404`/`405`/redaction) + MCP SDK `StreamableHTTPClientTransport` integration tests. Covers SH-1, SH-2, SH-3, SH-4.
3. **03 — Optional Access Policy Gate.** `src/access/` (Auth Providers, Access Policy, Grants, rate windows), `src/app/http-access.ts` (the gate, audit lines, limits), `src/integrations/oauth-resource/` (JWT, Google tokeninfo and introspection providers, Protected Resource Metadata), `--socket`/`--no-auth`/`--public` and `GTASKS_ACCESS_FILE` wiring, unit and unix-socket integration tests, and Slice 03 scenario. Covers SH-5, SH-6, SH-7.
   (`scenarios/streamable-http/03-access-gate.txt`)

### Next

_All planned slices for `streamable-http` are complete._

## Deferred

- Issuing OAuth tokens / multi-tenant OAuth: out of scope; the optional Access Policy checks tokens from an external issuer (`D49`), and without one operators place non-loopback HTTP behind an authenticating reverse proxy (`D2`, `D26`).
- Legacy HTTP+SSE (`/sse`): intentionally returns `404` (`D2`, `I5`).
