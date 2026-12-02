# Runbook: CLI & Verification

How a person, or an agent, walks the journey by hand. Everything that can be scripted is a scenario or automated test,
listed below; the [acceptance criteria](acceptance-criteria.md) each step shows are in brackets.

## Before you start

```bash
bun install
bun run build
```

## Scenarios & Verification Commands

| Check | Shows |
|---|---|
| `scenarios/cli-and-verification/01-cli-parser-and-formatter-core.txt` | `gtasks` CLI parsing (`--help`, `--version`, `auth`, `lists`, `tasks`), text & `--json` output, `@default` delete protection, and redacted errors [CV-1, CV-2, CV-3] |
| `bun run verify:replay` | Offline deterministic verification of unmodified `dist/cli.js` and `dist/index.js` across `cli`, `mcp-stdio`, and `mcp-http` [CV-4, CV-5] |

```bash
bun run harness run scenarios/cli-and-verification
bun run verify:replay
```

## By hand

### 1. Live Google Account Verification (`verify:live`)

1. Authenticate once with `node dist/cli.js auth login` (or `bun run src/cli.ts auth login`). [CV-2]
2. Run `bun run verify:live` to create an isolated temporary list (`gtasks-mcp-verify-<ts>`), verify CRUD/search/move/clear/resources across `cli`, `mcp-stdio`, and `mcp-http`, and delete the temporary list automatically. [CV-5]

### 2. Slim Node 22 Docker Container Check (`D27`)

1. Run `docker build -t gtasks-mcp:v2 .` and verify the image builds cleanly with `node:22-slim`. [CV-4]
2. Run `docker run --rm -i gtasks-mcp:v2` and verify `initialize` / `tools/list` respond cleanly over `stdio` without credentials. [CV-4]
