# Slice 04: Real `google-auth-library` & Filesystem Adapters

Part of the [Authentication plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on [slice 03](../03-load-and-refresh-credentials/spec.md).

Covers real runtime adapters for [acceptance criteria](../../acceptance-criteria.md) AU-1, AU-3 through AU-9 (D6, D11, D13–D16, D30, I2, I3, I6).

## Goal

Implement the real edge adapters for OS Environment (`src/integrations/env/node.ts`), Local Filesystem
(`src/integrations/fs/store.ts`), and Google OAuth 2.0 (`src/integrations/oauth/client.ts` using `google-auth-library`
and a `127.0.0.1:0` loopback HTTP callback server), plus a typed `AuthRuntime` edge orchestrator
(`src/integrations/oauth/runtime.ts`) for reuse by CLI, MCP `stdio`, and Streamable HTTP callers.

**Done when:** `bun run lint`, `bun run typecheck`, `bun test` (including real filesystem `0600` permission tests and
local `127.0.0.1` loopback + token-endpoint integration tests), and `bun run harness run scenarios` all pass.

## Scope

**In:** `google-auth-library` dependency, `src/integrations/env/node.ts`, `src/integrations/fs/store.ts`,
`src/integrations/oauth/client.ts`, `src/integrations/oauth/runtime.ts`, and integration tests in
`src/integrations/fs/store.test.ts` and `src/integrations/oauth/client.test.ts`.

**Out:** CLI binary entrypoint (`gtasks`) and MCP server entrypoints (`gtasks-mcp`) — wired in the `mcp-interface`,
`streamable-http`, and `cli-and-verification` journeys.

## Vocabulary

- **OAuth Client Config**, **OAuth Credentials**, **Auth Status** *(derived)*
- **resolve client config**, **authenticate**, **refresh credentials**, **logout**

## Adapter Guarantees

| Adapter | File | Guarantees |
|---|---|---|
| Node Env | `src/integrations/env/node.ts` | Reads `process.platform`, `os.homedir()`, and `process.env` into `EnvSnapshot` (D14) |
| Node FS Store | `src/integrations/fs/store.ts` | Creates parent dirs with `0o700`, writes credentials atomically (temp file + `chmod 0o600` + `rename`) so no world-readable or partial credentials file exists (I2); `removeFile` treats `ENOENT` as `ok(false)` (D13) |
| Google OAuth Client | `src/integrations/oauth/client.ts` | Uses `google-auth-library` `OAuth2Client` (D11), generates crypto-random CSRF `state` & PKCE `S256` verifier/challenge, binds `127.0.0.1:0` ephemeral callback server with `120s` timeout (D16), passes `client_id`/`client_secret` on token refresh, classifies `invalid_grant` (D15), and supports best-effort revocation (D13) |
| Auth Runtime | `src/integrations/oauth/runtime.ts` | Composes pure `src/auth/` verbs & queries with injected ports (`readEnv`, `fs`, `oauth`, `now`) for headless `loadActiveSession` (`I3`), `getAccessMode` (`D30`), `getStatus`, `login`, and `logout` |

## Tests

- **Filesystem integration tests** (`src/integrations/fs/store.test.ts`): real temp-dir atomic write, `0o600` file permissions & `0o700` dir permissions (`I2`), missing file read (`undefined`), idempotent `removeFile` (`D13`).
- **OAuth & AuthRuntime integration tests** (`src/integrations/oauth/client.test.ts`): real `127.0.0.1:0` loopback callback (happy path, CSRF state mismatch, `access_denied`, timeout), PKCE `S256` generation, `OAuth2Client` code exchange & refresh (including omitted & rotated `refresh_token` and `invalid_grant`), best-effort revocation, and end-to-end `AuthRuntime` login → status → refresh → logout against a real temp dir.
