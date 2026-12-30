# Authentication: Acceptance Criteria

How an **Operator** configures OAuth client credentials, how a **CLI User** logs in, checks Auth Status, and logs out,
and how headless CLI and MCP runs load and refresh OAuth Credentials without ever opening a browser ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the Operator, CLI User, and Agent can do
and see; they cite rules rather than restate them.

Each criterion is one or more Gherkin scenarios tagged with its id (`@AU-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion. (Read-only mode criteria live in
[`docs/journeys/read-only-mode/acceptance-criteria.md`](../read-only-mode/acceptance-criteria.md) per `D30`.)

## Steps

1. **Resolve OAuth Client Config.** Load **OAuth Client Config** using strict precedence across OS Environment and Local Filesystem.
2. **Inspect Auth Status.** Report **Auth Status** *(derived)* for a **CLI User** or **Operator** without exposing secrets.
3. **Authenticate via Loopback.** Complete interactive localhost loopback login for a **CLI User** and persist **OAuth Credentials** with owner-only permissions.
4. **Load & Refresh Credentials.** Load active **OAuth Credentials** headlessly, refresh proactively when expiring, and persist merged tokens safely.
5. **Logout.** Revoke stored **OAuth Credentials** best-effort and remove the local credentials file.

## 1. Resolve OAuth Client Config

```gherkin
@AU-1 @D6 @D14 @I6
Scenario: Resolve inline OAuth Client Config from environment variables
  Given GTASKS_CLIENT_ID and GTASKS_CLIENT_SECRET are set in OS Environment
  When the Operator resolves OAuth Client Config
  Then OAuth Client Config loads from inline env without reading Local Filesystem
  And the output never includes client secrets

@AU-1 @D6 @D14
Scenario: Resolve OAuth Client Config from explicit GTASKS_OAUTH_KEYS_PATH
  Given inline env client variables are unset
  And GTASKS_OAUTH_KEYS_PATH points to a valid installed or web Google OAuth JSON file
  When the Operator resolves OAuth Client Config
  Then OAuth Client Config loads from GTASKS_OAUTH_KEYS_PATH

@AU-1 @D6 @D14
Scenario: Resolve OAuth Client Config from default OS user config directory
  Given inline env client variables and GTASKS_OAUTH_KEYS_PATH are unset
  And gcp-oauth.keys.json exists in the OS user config directory
  When the Operator resolves OAuth Client Config
  Then OAuth Client Config loads from the OS user config directory

@AU-1 @D6 @D14
Scenario: Refuse half-configured inline OAuth environment variables
  Given only GTASKS_CLIENT_ID is set without GTASKS_CLIENT_SECRET
  When the Operator resolves OAuth Client Config
  Then resolution is refused with a typed error without falling back to another source

@AU-1 @D6 @D14
Scenario: Refuse a missing or malformed explicit keys file without fallback
  Given GTASKS_OAUTH_KEYS_PATH points to a missing or malformed file
  When the Operator resolves OAuth Client Config
  Then resolution is refused with a typed error without falling back to the OS user config directory
```

## 2. Inspect Auth Status

```gherkin
@AU-3 @D6 @D13 @I6
Scenario: Inspect Auth Status across unconfigured, configured, authenticated, malformed, and expired states
  Given OAuth Client Config, optional OAuth Credentials, and Clock
  When a CLI User or Operator queries Auth Status
  Then Auth Status reports configuration source, configuration file path when loaded from a file, credentials path, and authentication and expiry state
  And Auth Status never prints OAuth client secrets or tokens
```

## 3. Authenticate via Loopback

```gherkin
@AU-4 @D6 @D13 @D16 @D30 @I2
Scenario: Complete loopback OAuth login
  Given valid OAuth Client Config
  When a CLI User runs authenticate with optional --no-browser or --read-only
  Then the consent URL uses 127.0.0.1 loopback redirect, CSRF state, PKCE S256, offline access, consent prompt, and the selected tasks or tasks.readonly scope
  And upon valid callback code exchange, OAuth Credentials are persisted with 0600 permissions

@AU-5 @D6 @D13 @D16 @I6
Scenario: Refuse loopback login on state mismatch, OAuth denial, or timeout
  Given an active loopback authentication attempt
  When Google OAuth 2.0 returns a mismatched state, an authorization error, or exceeds the 120s timeout
  Then authenticate fails with a typed, secret-redacted error
  And existing OAuth Credentials are not overwritten
```

## 4. Load & Refresh Credentials

```gherkin
@AU-6 @D6 @D15 @I3
Scenario: Load valid non-expiring OAuth Credentials headlessly
  Given stored OAuth Credentials expiring more than 60s ahead of Clock
  When credentials are loaded for a CLI or MCP call
  Then the existing access token is returned without calling Google OAuth 2.0 or launching a browser

@AU-7 @D6 @D15 @I2
Scenario: Proactively refresh expiring credentials and preserve the refresh token
  Given stored OAuth Credentials within 60s of expiry or missing an access token while holding a refresh token
  And Google OAuth 2.0 returns a new access token without repeating the refresh token
  When refresh credentials runs
  Then the new access token and expiry are merged with the existing refresh token and saved with 0600 permissions

@AU-8 @D6 @D15 @I3 @I6
Scenario: Refuse missing or malformed credentials headlessly
  Given OAuth Credentials are missing or malformed on Local Filesystem
  When credentials are loaded headlessly
  Then loading fails with a typed, secret-redacted error without launching a browser

@AU-8 @D6 @D15 @I3 @I6
Scenario: Preserve local credentials on invalid_grant refresh failure
  Given stored OAuth Credentials require refresh and Google OAuth 2.0 returns invalid_grant
  When refresh credentials runs
  Then refresh fails with a typed, secret-redacted error instructing the user to re-run gtasks auth login without launching a browser
  And the local credentials file is preserved

@AU-8 @D6 @D15 @I3 @I6
Scenario: Refuse token refresh when persisting rotated credentials fails
  Given Google OAuth 2.0 returns refreshed tokens and Local Filesystem rejects writing the credentials file
  When refresh credentials runs
  Then refresh fails with a typed, secret-redacted storage error without launching a browser
```

## 5. Logout

```gherkin
@AU-9 @D13
Scenario: Logout revokes token best-effort and always removes local credentials
  Given stored OAuth Credentials
  When a CLI User runs logout even if Google OAuth 2.0 revocation fails or is unreachable
  Then local OAuth Credentials are deleted and logout succeeds

@AU-9 @D13
Scenario: Logout succeeds idempotently when already logged out
  Given no local OAuth Credentials file exists
  When a CLI User runs logout
  Then logout succeeds without error
```
