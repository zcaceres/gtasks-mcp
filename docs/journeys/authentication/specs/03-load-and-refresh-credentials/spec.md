# Slice 03: Credential Loading, Proactive Refresh & Non-Clobbering Persistence

Part of the [Authentication plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on [slice 02](../02-loopback-authenticate-and-logout/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) AU-6, AU-7, AU-8.

## Goal

Add the pure domain verbs for headless credential loading and proactive token refresh (`60s` expiry buffer or missing
`accessToken` with `refreshToken`), merging refreshed tokens onto stored credentials without clobbering `refreshToken`
(`I2`), preserving the local credentials file on `invalid_grant` (`D15`), refusing disk write failures explicitly
(`D15`), redacting secrets from OAuth error bodies (`I6`), and never opening a browser (`I3`).

**Done when:** the tests below pass, and `scenarios/authentication/03-load-and-refresh-credentials.txt` replays cleanly
(`bun run harness run scenarios/authentication/03-load-and-refresh-credentials.txt`).

## Scope

**In:** `decideCredentialAction`, `mergeRefreshedCredentials`, `mapRefreshError` in `src/auth/verbs.ts`,
`CredentialAction` in `src/auth/nouns.ts`, `refresh-credentials` command in `cli/commands/auth.ts`, unit tests, and
Slice 03 scenario.

**Out:** Real `google-auth-library` loopback & filesystem adapters (Slice 04).

## Vocabulary

- **OAuth Client Config**, **OAuth Credentials**, **Clock**
- **refresh credentials**

## What it reads and writes

| Payload | Shape |
|---|---|
| `CredentialAction` | `{ kind: 'use', credentials: OAuthCredentials } \| { kind: 'refresh', refreshToken: string }` |
| `OAuthCredentials` | Merged snake_case JSON written back with `mode = 0o600` (I2) |

## Verbs (`src/auth/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `decideCredentialAction(creds, now)` | Uses existing `accessToken` when present and `expiryDate - now > 60_000ms`; refreshes when missing `accessToken` or within `60s` of expiry (D15); never opens a browser (I3) | `Not authenticated: OAuth credentials not found. Run \`gtasks auth login\` first.` / `OAuth access token is expired and no refresh token is available. Run \`gtasks auth login\` to re-authenticate.` |
| `mergeRefreshedCredentials(existing, refreshed)` | Validates non-empty `accessToken`; preserves `existing.refreshToken` when omitted by Google and adopts rotated `refreshToken` when provided; preserves `scope` and `tokenType` (D15, I2) | `OAuth token refresh returned no access token` |
| `mapRefreshError(failure, secrets?)` | Maps `invalid_grant` to actionable re-auth message (caller preserves file; D15) and redacts secrets from all other errors (I6) | `OAuth refresh token expired or revoked (invalid_grant). Run \`gtasks auth login\` to re-authenticate.` / `Failed to refresh OAuth token: <redacted>` |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `refresh-credentials` | domain | Loads config & credentials headlessly, calls `decideCredentialAction`, refreshes + merges + saves `0600` when needed, prints secret-free summary including `browserOpens` |
| `oauth omit-refresh-next` / `oauth rotate-refresh-next <token>` / `oauth fail-refresh <invalid_grant\|network> [reason...]` | world | Controls how the mocked Google OAuth 2.0 refresh endpoint responds |
| `fs fail-next-write <reason...>` | world | Simulates a filesystem write error on the next `writeFile` call |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/auth/auth.test.ts`): valid token reuse beyond `60s`, boundary at exactly `60s`, missing `accessToken` with `refreshToken`, expired without `refreshToken`, non-clobbering merge when Google omits `refreshToken`, rotated `refreshToken` adoption, `invalid_grant` vs redacted network error mapping.
- **Scenario:** `scenarios/authentication/03-load-and-refresh-credentials.txt`.
