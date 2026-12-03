# Runbook: Read-Only Mode

How a person, or an agent, walks the journey by hand. Everything that can be scripted is a scenario or automated test,
listed below; the [acceptance criteria](acceptance-criteria.md) each step shows are in brackets.

## Before you start

```bash
bun install
bun run harness run scenarios/read-only-mode
```

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/read-only-mode/01-access-mode-and-readonly-oauth.txt` | Strict `GTASKS_READ_ONLY` parsing, `--read-only` / `tasks.readonly` Access Mode derivation, and read-only loopback OAuth login + `auth-status` [RO-1, RO-2] |
| `scenarios/read-only-mode/02-readonly-enforcement-all-form-factors.txt` | Filtering `mcp-tool-catalog --read-only` to 5 tools and refusing mutations locally across MCP & CLI under `GTASKS_READ_ONLY=true` or `tasks.readonly` credentials while allowing reads & resources [RO-3, RO-4] |

## By hand

### 1. Live Least-Privilege Read-Only Login Check

1. Run `node dist/cli.js auth login --read-only` and verify Google's consent screen requests only read-only Tasks permission. [RO-2]
2. Run `node dist/cli.js auth status` and verify `accessMode: read-only`. [RO-2]
3. Run `node dist/cli.js tasks list` (succeeds) and `node dist/cli.js tasks create "Blocked"` (refused locally with exit `1`). [RO-3, RO-4]
4. Start `node dist/index.js --read-only` and verify `tools/list` exposes only the 5 read-only tools. [RO-3]
