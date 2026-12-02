# Authentication: Acceptance Criteria

How an **Operator** configures OAuth client credentials, how a **CLI User** logs in, checks Auth Status, and logs out,
and how headless CLI and MCP runs load and refresh OAuth Credentials without ever opening a browser. Built so far as
the harness ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Operator, CLI User, and Agent can do
and see; they cite rules rather than restate them. Each slice's [spec](specs/) names the criteria it covers.

Each criterion is one or more Gherkin scenarios tagged with its id (`@AU-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion. (Read-only mode criteria live in
[`docs/journeys/read-only-mode/acceptance-criteria.md`](../read-only-mode/acceptance-criteria.md) per `D30`.)

## Steps

1. **Resolve OAuth Client Config.** The system loads OAuth Client Config using strict precedence across OS Environment and Local Filesystem (`D6`, `D14`).
2. **Inspect Auth Status.** A CLI User or Operator checks Auth Status *(derived)* without exposing secrets (`D6`, `D13`, `I6`).
3. **Authenticate via Loopback.** A CLI User completes interactive localhost loopback login and saves OAuth Credentials with `0600` permissions (`D6`, `D13`, `D16`, `I2`, `I3`, `I6`).
4. **Load & Refresh Credentials.** A CLI or MCP invocation loads active OAuth Credentials, refreshes proactively when expiring, and persists merged tokens without clobbering `refreshToken` (`D6`, `D15`, `I2`, `I3`, `I6`).
5. **Logout.** A CLI User revokes and removes stored OAuth Credentials (`D13`).

## 1. Resolve OAuth Client Config

```gherkin
@AU-1 @D6 @D14 @I6
Scenario: Resolve inline OAuth Client Config from environment variables
  Given GTASKS_CLIENT_ID and GTASKS_CLIENT_SECRET are set in OS Environment
  When the Operator resolves OAuth Client Config
  Then OAuth Client Config loads from inline env without reading Local Filesystem
  And the output never includes clientSecret

@AU-1 @D6 @D14
Scenario: Resolve OAuth Client Config from explicit GTASKS_OAUTH_KEYS_PATH
  Given inline env client variables are unset
  And GTASKS_OAUTH_KEYS_PATH points to a valid installed or web Google OAuth JSON file
  When the Operator resolves OAuth Client Config
  Then OAuth Client Config loads from GTASKS_OAUTH_KEYS_PATH

@AU-1 @D6 @D14
Scenario: Resolve OAuth Client Config from default OS user config directory
  Given inline env client variables and GTASKS_OAUTH_KEYS_PATH are unset
  And gcp-oauth.keys.json exists in the OS user config directory (macOS/Linux XDG or Windows APPDATA)
  When the Operator resolves OAuth Client Config
  Then OAuth Client Config loads from the OS user config directory

@AU-1 @D6 @D14
Scenario: Refuse half-configured inline env or missing/malformed explicit keys file
  Given only GTASKS_CLIENT_ID is set without GTASKS_CLIENT_SECRET, or GTASKS_OAUTH_KEYS_PATH points to a missing or malformed file
  When the Operator resolves OAuth Client Config
  Then resolution is refused with a typed error (D14) without silently falling back to another source
```

## 2. Inspect Auth Status

```gherkin
@AU-3 @D6 @D13 @I6
Scenario: Inspect Auth Status across unconfigured, configured, authenticated, malformed, and expired states
  Given OAuth Client Config, optional OAuth Credentials, and Clock
  When a CLI User or Operator queries Auth Status
  Then Auth Status reports configuration source, credentials path, and authentication/expiry state
  And Auth Status never prints clientSecret, accessToken, or refreshToken (I6)
```

## 3. Authenticate via Loopback

```gherkin
@AU-4 @D6 @D13 @D16 @D30 @I2
Scenario: Complete loopback OAuth login
  Given valid OAuth Client Config
  When a CLI User runs authenticate (with optional --no-browser or --read-only)
  Then the consent URL uses 127.0.0.1 loopback redirect, CSRF state, PKCE S256, offline access, consent prompt, and the selected tasks or tasks.readonly scope (D13, D16, D30)
  And upon valid callback code exchange, OAuth Credentials are persisted with 0600 permissions (I2)

@AU-5 @D6 @D13 @D16 @I6
Scenario: Refuse loopback login on state mismatch, OAuth denial, or timeout
  Given an active loopback authentication attempt
  When Google OAuth 2.0 returns a mismatched state, an authorization error, or exceeds the 120s timeout (D16)
  Then authenticate fails with a typed, secret-redacted error (I6)
  And existing OAuth Credentials are not overwritten
```

## 4. Load & Refresh Credentials

```gherkin
@AU-6 @D6 @D15 @I3
Scenario: Load valid non-expiring OAuth Credentials headlessly
  Given stored OAuth Credentials whose expiryDate is more than 60s ahead of Clock
  When credentials are loaded for a CLI or MCP call
  Then the existing accessToken is returned without calling Google OAuth 2.0 or launching a browser (I3)

@AU-7 @D6 @D15 @I2
Scenario: Proactively refresh expiring credentials and preserve refreshToken
  Given stored OAuth Credentials within 60s of expiryDate (or missing accessToken with a refreshToken)
  And Google OAuth 2.0 returns a new accessToken without repeating refreshToken
  When refresh credentials runs
  Then the new accessToken and expiryDate are merged with the existing refreshToken and saved with 0600 permissions (D15, I2)

@AU-8 @D6 @D15 @I3 @I6
Scenario: Refuse missing credentials, invalid_grant, or persistence failure safely
  Given missing OAuth Credentials, malformed credentials, a Google OAuth 2.0 invalid_grant error, or a Local Filesystem write error
  When credentials are loaded or refreshed
  Then the verb fails with a typed, secret-redacted error (I6) without launching a browser (I3)
  And on invalid_grant the local credentials file is preserved while instructing the user to re-run gtasks auth login (D15)
```

## 5. Logout

```gherkin
@AU-9 @D13
Scenario: Logout revokes token best-effort and always removes local credentials
  Given stored OAuth Credentials
  When a CLI User runs logout (even if Google OAuth 2.0 revocation fails or is unreachable)
  Then local OAuth Credentials are deleted and logout succeeds (D13)

@AU-9 @D13
Scenario: Logout succeeds idempotently when already logged out
  Given no local OAuth Credentials file exists
  When a CLI User runs logout
  Then logout succeeds without error (D13)
```
