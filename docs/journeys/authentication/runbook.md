# Runbook: Authentication

How a person, or an agent, walks the journey by hand: what needs eyes, a browser, a real sandbox or a judgment
call. Everything that can be scripted is a scenario, listed below; the [acceptance criteria](acceptance-criteria.md)
each step shows are in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

Every external system is mocked in memory and starts from its fixtures; `reset` starts again.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/authentication/01-config-access-mode-and-status.txt` | Client config precedence, strict env validation, malformed credentials handling, secret-free Auth Status [AU-1, AU-3] |
| `scenarios/authentication/02-loopback-authenticate-and-logout.txt` | Loopback login (`state`, PKCE `S256`, `--no-browser`, `0600` write), mismatch/denial/timeout refusals, best-effort revoke & idempotent logout [AU-4, AU-5, AU-9] |
| `scenarios/authentication/03-load-and-refresh-credentials.txt` | Headless credential load, proactive `60s` refresh, non-clobbering `refreshToken` merge, rotation, `invalid_grant` file preservation, and disk write failure refusal [AU-6, AU-7, AU-8] |

```bash
bun run harness run scenarios/authentication
```

## By hand

### 1. Real Google Cloud Loopback Login (after `cli-and-verification` wires `gtasks`)

1. Place your real Google Cloud Desktop OAuth client JSON at `~/.config/gtasks-mcp/gcp-oauth.keys.json` (or set `GTASKS_OAUTH_KEYS_PATH`).
2. Run `gtasks auth login` and complete consent in your browser.
   - Browser redirects to `http://127.0.0.1:<port>/oauth2callback`, prints confirmation, and exits `0`. [AU-4]
   - Verify `stat -f '%Lp' ~/.config/gtasks-mcp/credentials.json` (macOS) or `stat -c '%a'` (Linux) prints `600`. [AU-4, I2]
3. Run `gtasks auth status`.
   - Prints configured/authenticated status, expiry timestamp, and resolved paths without printing any secret or token. [AU-3, I6]
4. Run `gtasks auth login --no-browser`, open the printed URL manually, and verify credentials refresh cleanly. [AU-4]
5. Run `gtasks auth logout` and verify the credentials file is removed and a second `gtasks auth logout` still succeeds. [AU-9]
