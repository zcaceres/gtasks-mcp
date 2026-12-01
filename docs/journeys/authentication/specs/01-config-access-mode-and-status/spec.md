# Slice 01: Config & Auth Status

Part of the [Authentication plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md).

Covers [acceptance criteria](../../acceptance-criteria.md) AU-1, AU-3.

## Goal

Establish the pure `src/auth/` bounded context for resolving **OAuth Client Config** with strict precedence (`D14`),
redacting secrets (`I6`), and computing **Auth Status** *(derived)* (`D13`), wired into in-memory `env` and `fs` mocks
and the DD harness.

**Done when:** the tests below pass, and `scenarios/authentication/01-config-access-mode-and-status.txt` replays cleanly
(`bun run harness run scenarios/authentication/01-config-access-mode-and-status.txt`).

## Scope

**In:** `src/auth/{nouns,verbs,queries,ports}.ts`, `src/integrations/env/mock.ts`, `src/integrations/fs/mock.ts`,
`cli/commands/{auth,env,fs}.ts`, unit tests, and Slice 01 scenario.

**Out:** Read-only mode (deferred to the final `read-only-mode` journey per `D17`), loopback OAuth login & logout
(Slice 02), token refresh & non-clobbering persistence (Slice 03), real `google-auth-library` / OS filesystem adapters
(Slice 04).

## Vocabulary

- **OAuth Client Config**, **OAuth Credentials**, **Auth Status** *(derived)*, **Operator**, **CLI User**
- **resolve client config**

## What it reads and writes

| Payload | Shape |
|---|---|
| `EnvSnapshot` | `{ platform: 'darwin' \| 'linux' \| 'win32', homeDir: string, vars: Readonly<Record<string, string \| undefined>> }` |
| `OAuthClientConfig` | `{ clientId: string, clientSecret: string, redirectUri?: string, source: 'env-inline' \| 'env-path' \| 'default-config-dir', path?: string }` |
| `OAuthCredentials` | `{ accessToken?: string, refreshToken?: string, expiryDate?: number, scope?: string, tokenType?: string }` |
| `AuthStatus` | `{ configured: boolean, configSource?: OAuthClientConfigSource, configPath?: string, configError?: string, authenticated: boolean, credentialsPath: string, credentialsError?: string, expired?: boolean, expiresAt?: string }` |

## Verbs (`src/auth/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `planClientConfigLookup(env)` | Strict precedence (D14): (1) inline `GTASKS_CLIENT_ID` + `GTASKS_CLIENT_SECRET`, (2) `GTASKS_OAUTH_KEYS_PATH`, (3) OS config dir (`$XDG_CONFIG_HOME/gtasks-mcp` or `<home>/.config/gtasks-mcp` on macOS/Linux; `%APPDATA%\gtasks-mcp` on Windows) + `gcp-oauth.keys.json` | `Both GTASKS_CLIENT_ID and GTASKS_CLIENT_SECRET must be non-empty when using inline OAuth credentials` / `GTASKS_OAUTH_KEYS_PATH must not be blank` |
| `resolveClientConfig(lookup, fileText)` | Validates inline config or parses `{ installed }` / `{ web }` JSON with non-empty `client_id` and `client_secret` (D6, D14, I6); never falls back when explicit path fails | `OAuth client keys file not found at <path>` / `OAuth client keys file not found at <path> (set GTASKS_OAUTH_KEYS_PATH or GTASKS_CLIENT_ID and GTASKS_CLIENT_SECRET)` / `Invalid OAuth client keys file at <path>: expected installed or web client with non-empty client_id and client_secret` |
| `resolveCredentialsPath(env)` | Resolves `GTASKS_CREDENTIALS_PATH` or `<configDir>/credentials.json` (D6, D14) | `GTASKS_CREDENTIALS_PATH must not be blank` |
| `parseCredentialsFile(raw, path)` | Edge-parses stored `credentials.json` (`access_token`, `refresh_token`, `expiry_date`, `scope`, `token_type`) via Zod without leaking secrets (D6, I6) | `Invalid OAuth credentials file at <path>: malformed JSON or schema` |
| `redactSecrets(text, secrets?)` | Replaces known secret strings and `Bearer <token>` / token values with `[REDACTED]` (I6) | *(pure helper — infallible)* |

## Queries (`src/auth/queries.ts`)

The derived nouns this slice computes. Never stored, never refused.

| Function | Definition |
|---|---|
| `authStatus(input)` | Computes `AuthStatus` from client config result, credentials path/parse result, and `now` (`expired` is `true` when `expiryDate !== undefined && now.getTime() >= expiryDate`), redacting all error strings and omitting secrets (D6, D13, I6) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `resolve-client-config` | domain | Reads env + file via mocks, calls `planClientConfigLookup` + `resolveClientConfig`, prints `source=<source> clientId=<id> path=<path\|inline>` (no `clientSecret`) |
| `auth-status` | domain | Reads env + files + clock, computes `authStatus`, prints clean key: value summary lines without secrets |
| `env set <key> <value>` / `env unset <key>` / `env platform <darwin\|linux\|win32>` | world | Mutates the in-memory OS Environment mock |
| `fs write <path> <content...>` / `fs remove <path>` / `fs stat <path>` | world | Mutates or inspects the in-memory Local Filesystem mock |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/auth/auth.test.ts`): config precedence (inline > env path > OS config dir across macOS/Linux XDG/Windows APPDATA), half-configured inline refusal, missing/malformed explicit path non-fallback, `installed` & `web` JSON parsing, `authStatus` expiry via `Clock`, and secret redaction (`I6`).
- **Scenario:** `scenarios/authentication/01-config-access-mode-and-status.txt`.
