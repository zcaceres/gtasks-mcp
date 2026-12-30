# Streamable HTTP: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- MCP `2025-11-25` Streamable HTTP transport and authorization specification (`modelcontextprotocol.io`).
- RFC 9728 (Protected Resource Metadata), RFC 8414 (Authorization Server Metadata), RFC 7662 (Token Introspection), RFC 7519 / RFC 9068 (JWT access tokens), and Tailscale `serve` / Funnel documentation.
- GitHub PR #51 (`github.com/zcaceres/gtasks-mcp/pull/51`).

## Shape

Pure `src/http/` validates HTTP transport guards (`validateHttpRequest` checking `/mcp` and enabled `/.well-known/*`
routes, `Host`/`Origin` DNS-rebinding rules for loopback, unix-socket `X-Forwarded-Host`, and non-loopback bindings,
method guards, startup mode, `--public` preconditions, and body-size checks), while pure `src/access/` models
**Auth Providers**, **Principals**, **Access Policies**, **Grants**, rate windows, and `stderr` audit lines.
`src/integrations/mcp/args.ts` parses startup CLI flags (`parseServerArgs`), `src/integrations/oauth-resource/` verifies
JWTs (JWKS via `node:crypto`), Google `tokeninfo`, and RFC 7662 introspection with zero new runtime dependencies,
`src/app/http-access.ts` composes the per-request access gate, and `src/integrations/mcp/http.ts` wraps Node's
`http.createServer` (TCP or `0700`/`0600` unix `--socket`) with `StreamableHTTPServerTransport` (stateless per request,
`enableJsonResponse: true`) backed by `createGTasksMcpServer(service, options)`. `src/index.ts` wires `--http` mode while
keeping `stdio` as default and writing startup logs, warnings, and audit lines only to `stderr`.

## Contexts, verbs and queries

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/http/` | `HttpAllowlist`, `HttpGuardError`, `HttpRequestMeta`, `HttpSizeError`, `PublicStartupFacts` | `validateHttpRequest`, `httpAccessStartup`, `checkRequestSize`, `allowPublicStartup` | `normalizeHost`, `isLoopbackHost`, `nonLoopbackWarning`, `parseAllowedList` | `validate-http-request`, `http-access-startup` |
| `src/access/` | `Principal`, `AuthProviderName`, `Listener`, `AuthRequest`, `AuthOutcome`, `AccessPolicy`, `Grant`, `OAuthResourceConfig`, `RateLimit`, `RateWindow`, `AccessError` | `authenticateTailscale`, `firstAuthOutcome`, `authenticateRequest`, `parseAccessPolicy`, `grantFor`, `authorizeAccount`, `takeRequest` | `grantedAccounts`, `auditLine` | `authenticate-request`, `authorize-account` |

## External systems

| System | What we need from it | World commands |
|---|---|---|
| `mcp` (HTTP) | Node `http.createServer` (TCP & unix `--socket`) + `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` | *(tested via real `127.0.0.1:0` and unix-socket HTTP servers with `fetch` and `StreamableHTTPClientTransport`)* |
| `oauth-resource` | OAuth issuers' JWKS, RFC 8414 / OpenID discovery metadata, Google `tokeninfo`, and RFC 7662 introspection (`src/integrations/oauth-resource/`, with `mock.ts` serving a local signing issuer) | *(tested via a mock issuer on `127.0.0.1:0` and an injected `fetch`)* |

## Slices

### Done

1. **01 — HTTP Startup Flags & DNS-Rebinding Guard Core (Tracer Bullet).** Pure `src/http/{nouns,queries,verbs}.ts`, edge flag parser `src/integrations/mcp/args.ts`, harness command (`validate-http-request`), unit tests, and Slice 01 scenario. Covers SH-1, SH-2, SH-3.
   (`scenarios/streamable-http/01-http-args-and-dns-rebinding-guards.txt`)
2. **02 — Stateless Streamable HTTP Server & `--http` Wiring.** Implemented `startStreamableHttpServer()` in `src/integrations/mcp/http.ts`, wired `--http`/`--host`/`--port` + `GTASKS_ALLOWED_HOSTS`/`GTASKS_ALLOWED_ORIGINS` in `src/index.ts`, and added live loopback HTTP (`403`/`404`/`405`/redaction) + MCP SDK `StreamableHTTPClientTransport` integration tests. Covers SH-1, SH-2, SH-3, SH-4.
3. **03 — Access Policy Core, Grants & Startup Guards.** Added shared `AccessMode` in `src/shared/types.ts`, pure `src/access/{nouns,ports,queries,verbs,access.test}.ts` (forbidding `"local"`, case-insensitive email matching, `allowUnverifiedEmail` opt-in, `AuthProvider` port, `authenticateRequest` & `authorizeAccount` verbs), fail-closed `resolveAccessPolicyPath` (`src/auth/verbs.ts`), unix-socket `X-Forwarded-Host` & guarded `GET /.well-known/*` + startup/size/`--public` (`--socket`-only) rules in `src/http/`, harness commands, and `scenarios/streamable-http/03-access-policy-core.txt`. Covers SH-2, SH-3, SH-5, SH-6, SH-8 (`D26`, `D46`, `D47`, `D48`, `D50`, `D51`, `D52`, `I5`, `I7`).
   (`scenarios/streamable-http/03-access-policy-core.txt`)
4. **04 — Unix Socket, Tailscale Gate, Per-Principal Grants & Audit Logging.** Wired `--socket`, `--no-auth`, and `--public` in `src/integrations/mcp/args.ts` and `gtasks --help` (`src/cli/queries.ts`), added fail-closed `0700`/`0600` unix-socket lifecycle, guarded `/.well-known/*` routing, and streamed `1 MiB` body cap in `src/integrations/mcp/http.ts`, implemented `src/app/http-access.ts` (rate limits with IPv4-mapped IPv6 isolation, bad-credential lockout excluding missing-auth discovery probes, redacted `stderr` audit logging for tool calls + Task Resources + throttled refusals with effective Access Mode), and updated `src/app/mcp-service.ts` (`accountReadOnly`, Grant-scoped `accounts_list` & `defaultAccount` Resources). Covers SH-1, SH-2, SH-3, SH-5, SH-6, SH-8 (`D29`, `D30`, `D43`, `D46`, `D47`, `D50`–`D52`, `I1`, `I5`–`I7`).
5. **05 — OAuth 2.1 Resource Server, `offlineAccess` Proxy & Docs Propagation.** Added zero-dependency `src/integrations/oauth-resource/{jwt,opaque,provider,mock}.ts` + tests (`RS256`/`ES256` JWKS, `google-tokeninfo`, RFC 7662 introspection, `redirect: 'error'` & byte-bounded streaming fetch, strict `email_verified` with explicit `allowUnverifiedEmail` opt-out, `--public` 1-hour lifetime cap on JWT & opaque, bounded positive/negative caches & issuer rate/concurrency caps, guarded RFC 9728 + deduplicated/backed-off `offlineAccess` RFC 8414 metadata), wired fail-closed `loadAccessGate` in `src/app/mcp-server.ts`, isolated `verify:replay` from any local `access.json`, rebuilt `dist/`, and propagated user-facing docs to `README.md`, `site/index.html`, and `site/llms.txt`. Covers SH-3, SH-7, SH-8 (`D46`–`D52`, `I5`–`I7`).

### Next

_All planned slices for `streamable-http` are complete._

## Deferred

- Issuing OAuth tokens / multi-tenant hosted authorization server: out of scope; the optional Access Policy checks external issuers' tokens as a resource server (`D48`, `D49`), and without one operators place non-loopback HTTP behind an authenticating reverse proxy (`D2`, `D26`).
- Legacy HTTP+SSE (`/sse`): intentionally returns `404` (`D2`, `I5`).
