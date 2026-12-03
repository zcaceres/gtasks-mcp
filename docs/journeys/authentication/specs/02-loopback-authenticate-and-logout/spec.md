# Slice 02: Loopback Authenticate & Logout

Part of the [Authentication plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on [slice 01](../01-config-access-mode-and-status/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) AU-4, AU-5, AU-9.

## Goal

Add the pure domain verbs and OAuth mock for interactive localhost loopback `authenticate` (`127.0.0.1` redirect, CSRF
`state`, PKCE `S256`, `access_type=offline`, `prompt=consent`, `120s` timeout, `--no-browser`, `0600` credential
persistence) and `logout` (best-effort Google token revocation plus unconditional idempotent local credential deletion).

**Done when:** the tests below pass, and `scenarios/authentication/02-loopback-authenticate-and-logout.txt` replays
cleanly (`bun run harness run scenarios/authentication/02-loopback-authenticate-and-logout.txt`).

## Scope

**In:** Pure loopback URL/callback/credential serialization & logout verbs in `src/auth/`, `src/integrations/oauth/mock.ts`,
`cli/commands/oauth.ts`, `authenticate` and `logout` commands in `cli/commands/auth.ts`, unit tests, and Slice 02 scenario.

**Out:** Proactive token refresh & non-clobbering merge (Slice 03), real `google-auth-library` HTTP server & OS filesystem store (Slice 04). (Read-only login scope criteria and enforcement are detailed in `docs/journeys/read-only-mode/` per `D30`.)

## Vocabulary

- **OAuth Client Config**, **OAuth Credentials**, **CLI User**
- **authenticate**, **logout**

## What it reads and writes

| Payload | Shape |
|---|---|
| `AuthorizationRequest` | `{ authUrl: string, redirectUri: string, scope: string, state: string, codeChallenge: string }` |
| `LoopbackCallbackResult` | `{ kind: 'code', code: string, state: string \| undefined } \| { kind: 'error', error: string, description?: string } \| { kind: 'timeout' }` |
| `OAuthCredentials` | Written as Google snake_case JSON with `mode = 0o600` (I2) |

## Verbs (`src/auth/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `buildAuthorizationRequest(config, params)` | Validates `127.0.0.1` loopback `redirectUri`, non-empty `state` and `codeChallenge`, builds Google OAuth 2.0 URL with `S256`, `access_type=offline`, `prompt=consent`, and `tasks` (or `tasks.readonly` when `readOnly: true`) scope (D13, D16, D30) | `Loopback redirect URI must use http://127.0.0.1:<port>` / `OAuth state and PKCE code challenge must be non-empty` |
| `validateLoopbackCallback(expectedState, callback, secrets?)` | Validates callback CSRF `state`, authorization denial, or `120s` timeout, redacting secrets (D16, I6) | `OAuth login timed out after 120s without receiving a callback` / `OAuth callback state mismatch: possible CSRF attempt` / `OAuth authorization failed: <redacted>` / `OAuth callback missing authorization code` |
| `finalizeAuthenticatedCredentials(exchanged, requestedScope)` | Ensures non-empty `accessToken`, attaches `requestedScope` when omitted (D6, D13) | `OAuth token exchange returned no access token` |
| `serializeCredentialsFile(creds)` | Formats `OAuthCredentials` as clean snake_case JSON for `0600` persistence (D6, I2) | *(pure serializer)* |
| `selectRevocationToken(creds)` | Chooses `refreshToken ?? accessToken` for best-effort revocation on `logout` (D13) | *(pure selector)* |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `authenticate [--no-browser] [--read-only]` | domain | Resolves config/path, runs loopback flow + code exchange via `oauth` mock (using `tasks` or `tasks.readonly` scope per `D30`), persists `0600` credentials via `fs` mock, prints secret-free confirmation |
| `logout` | domain | Reads stored creds, attempts best-effort revocation via `oauth` mock, always deletes local credentials file via `fs` mock |
| `oauth fail-callback <state-mismatch\|access_denied\|timeout>` | world | Configures the next loopback callback to fail |
| `oauth fail-exchange <reason...>` | world | Configures the next token exchange to fail |
| `oauth fail-revoke-next` | world | Configures the next revocation call to fail |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/auth/auth.test.ts`): loopback URL construction (`127.0.0.1`, `S256`, `offline`, `consent`, `tasks` scope), non-loopback refusal, state mismatch / denial / timeout / missing-code refusals, secret redaction in OAuth errors, `0600` serialization round-trip, revocation token selection.
- **Scenario:** `scenarios/authentication/02-loopback-authenticate-and-logout.txt`.
