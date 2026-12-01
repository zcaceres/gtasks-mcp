# Authentication: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- [`REQUIREMENTS.md`](../../../REQUIREMENTS.md): system terminology, D5, D6, D11, D12, D13–D17, I2, I3, I6.
- [legacy/src/Auth.ts](../../../legacy/src/Auth.ts) & [legacy/src/index.ts](../../../legacy/src/index.ts): original OAuth client and file lookup logic.
- `github-archive/` issues `#7`, `#11`, `#18`, `#30` and PRs `#5`, `#12`, `#19`, `#20`, `#22`, `#27`, `#34`, `#35`, `#37`: Windows/URL path resolution bugs, env var overrides, token refresh persistence, and OAuth loopback patterns.
- Google Tasks API v1 OAuth scope (`https://www.googleapis.com/auth/tasks`) & Google OAuth 2.0 Desktop/Loopback flow (`127.0.0.1:0`, CSRF `state`, PKCE `S256`).

## Shape

An **Operator** configures **OAuth Client Config** (inline env vars, `GTASKS_OAUTH_KEYS_PATH`, or OS user config dir).
A **CLI User** inspects **Auth Status** *(derived)*, runs `authenticate` over a `127.0.0.1:0` loopback callback (with
CSRF `state`, PKCE `S256`, and `120s` timeout) to save `0600` **OAuth Credentials**, and can `logout` (best-effort
Google revocation + local delete). Every headless CLI and MCP call loads credentials, proactively refreshes tokens
within `60s` of expiry without clobbering `refreshToken`, fails explicitly on `invalid_grant` or disk write errors, and
redacts secrets from all errors and outputs.

## Contexts, verbs and queries

Where this journey lives in the code. Each noun is a type in the context's `nouns.ts`. Each verb is a pure function in
its `verbs.ts`, and each derived noun a function in its `queries.ts`.

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/auth/` | `OAuthClientConfig`, `OAuthCredentials`, `AuthorizationRequest`, `LoopbackCallbackResult`, `CredentialAction`, `AuthStatus`, `AuthError` | `planClientConfigLookup`, `resolveClientConfig`, `resolveCredentialsPath`, `parseCredentialsFile`, `redactSecrets`, `buildAuthorizationRequest`, `validateLoopbackCallback`, `finalizeAuthenticatedCredentials`, `serializeCredentialsFile`, `selectRevocationToken`, `decideCredentialAction`, `mergeRefreshedCredentials`, `mapRefreshError` | `authStatus` | `resolve-client-config`, `auth-status`, `authenticate`, `refresh-credentials`, `logout` |

## External systems

Every system outside ours is mocked in `src/integrations/<system>/`; world commands make it do what the journey needs.

| System | What we need from it | World commands |
|---|---|---|
| `clock` | Current time for expiry checks and `60s` refresh buffer | `clock`, `clock advance <duration>`, `clock set <ISO>` |
| `env` | Operator env vars (`GTASKS_*`, `XDG_CONFIG_HOME`, `APPDATA`, `HOME`) and OS platform | `env set <key> <value>`, `env unset <key>`, `env platform <darwin\|linux\|win32>` |
| `fs` | Reading client keys/credentials, writing credentials with `0600` permissions, removing files, simulating write errors | `fs write <path> <content>`, `fs remove <path>`, `fs stat <path>`, `fs fail-next-write <reason>` |
| `oauth` | Generating consent URLs, exchanging loopback auth codes, refreshing tokens, revoking tokens, simulating failures | `oauth fail-callback <state-mismatch\|access_denied\|timeout>`, `oauth fail-exchange <reason>`, `oauth fail-revoke-next`, `oauth fail-refresh <invalid_grant\|network> [reason]`, `oauth omit-refresh-next`, `oauth rotate-refresh-next <token>` |

## Slices

Each slice is one capability, wired through every part of the system (harness commands, verbs, ports, mocks) with
a scenario that runs it. The first is the **tracer bullet**: the narrowest path a user would recognize, and nothing
else. Each later slice adds one capability, chosen from the criteria not yet met or from what running the journey
turned up. Each has a [spec](specs/) and a scenario in `scenarios/authentication/`.

### Done

1. **01 — Config & Auth Status (Tracer Bullet).** Pure `src/auth/` nouns, `planClientConfigLookup`, `resolveClientConfig`, `resolveCredentialsPath`, `parseCredentialsFile`, `redactSecrets`, and `authStatus` *(derived)*, plus `env` and `fs` mocks and harness commands. Covers AU-1, AU-3.
   ([spec](specs/01-config-access-mode-and-status/spec.md), `scenarios/authentication/01-config-access-mode-and-status.txt`)
2. **02 — Loopback Authenticate & Logout.** Added `authenticate` (loopback consent URL with `state` + PKCE `S256`, callback validation, `0600` credential write, `--no-browser`) and `logout` (best-effort revoke + local delete), plus `oauth` mock and harness commands. Covers AU-4, AU-5, AU-9.
   ([spec](specs/02-loopback-authenticate-and-logout/spec.md), `scenarios/authentication/02-loopback-authenticate-and-logout.txt`)
3. **03 — Credential Loading, Proactive Refresh & Non-Clobbering Persistence.** Added `decideCredentialAction`, `mergeRefreshedCredentials`, `mapRefreshError`, and `refresh-credentials` (`60s` expiry buffer, non-clobbering `refreshToken` merge, `invalid_grant` file preservation, disk write failure refusal, headless guard). Covers AU-6, AU-7, AU-8.
   ([spec](specs/03-load-and-refresh-credentials/spec.md), `scenarios/authentication/03-load-and-refresh-credentials.txt`)
4. **04 — Real `google-auth-library` & Filesystem Adapters.** Added `src/integrations/env/node.ts`, `src/integrations/fs/store.ts` (`0700` dir, `0600` atomic write), `src/integrations/oauth/client.ts` (`127.0.0.1:0` loopback server, `google-auth-library` `OAuth2Client`, `120s` timeout, PKCE `S256`, best-effort revocation), and `src/integrations/oauth/runtime.ts` with real loopback/FS integration tests. Covers live runtime conformance for AU-1, AU-3–AU-9.
   ([spec](specs/04-real-oauth-and-fs-adapters/spec.md))

### Next

*(All planned slices for `authentication` are complete.)*

## Deferred

- Read-only OAuth mode (`tasks.readonly`, `GTASKS_READ_ONLY`, `--read-only`, Access Mode enforcement): deferred to a dedicated final `read-only-mode` journey (D17).
- Multi-account profile switching (e.g., `--profile work`): single active credential file per `GTASKS_CREDENTIALS_PATH` or OS config dir is sufficient for v2.0.0 (D6).
- Service account / domain-wide delegation auth: Google Tasks MCP targets personal/Workspace desktop OAuth users (D2, D6).
