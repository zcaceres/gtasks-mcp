# Slice 01: CLI Parser & Runner Core (Tracer Bullet)

Part of the [CLI & Verification plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md).

Covers [acceptance criteria](../../acceptance-criteria.md) CV-1, CV-2, CV-3.

## Goal

Build the pure `src/cli/` context (`parseCliArgs`, `validateApiBaseUrl`, `formatCliHelp`, `formatJsonOutput`), wire the
app-level `src/app/cli-runner.ts` linking `src/cli/`, `src/auth/`, `src/tasklists/`, and `src/tasks/` over ports (with
clean text default, `--json` machine-readable output, and redacted error output; `D10`, `D13`, `D29`, `I4`, `I6`), and
expose the `run-cli` harness command verified by unit tests and Slice 01 scenario.

**Done when:** the tests below pass, and `scenarios/cli-and-verification/01-cli-parser-and-formatter-core.txt` replays
cleanly (`bun run harness run scenarios/cli-and-verification/01-cli-parser-and-formatter-core.txt`).

## Scope

**In:** `src/cli/{nouns,queries,verbs,cli.test}.ts`, `src/app/cli-runner.ts`, `cli/commands/cli.ts`, and Slice 01
scenario.

**Out:** Live `src/cli.ts` entrypoint, `bun run build` / `Dockerfile` (Slice 02), and `verify:replay` / `verify:live`
runner (Slice 03).

## Verbs (`src/cli/verbs.ts`)

| Function | Rule | Error |
|---|---|---|
| `parseCliArgs(argv)` | Parses `auth {login,status,logout}`, `lists {list,get,create,update,delete}`, `tasks {list,get,search,create,update,move,delete,clear}`, `mcp --help/-h`, `--help`/`-h`, `--version`/`-v`, `--json`, and `--read-only` (on `auth login`, `auth status`, `lists`, and `tasks`); fails fast on unknown commands/flags or missing required args (D8, D13, D29, D30) | `Unknown command: <cmd>` / `Unknown flag: <flag>` / `Flag <flag> requires a value` / `Missing required argument: <name>` / `Unexpected argument: <arg>` / `Invalid integer for <flag>: <val>` / `Invalid status "<val>": expected needsAction or completed` |
| `validateApiBaseUrl(raw)` | Allows `undefined` (default Google API), any `https:` URL, or loopback `http://127.0.0.1[:port]` / `http://localhost[:port]` for offline replay; refuses non-loopback `http:` or malformed URLs (D28, I6) | `Invalid GTASKS_API_BASE_URL "<raw>": must be https:// or loopback http://127.0.0.1` |

## Queries (`src/cli/queries.ts`)

| Function | Definition |
|---|---|
| `formatCliHelp()` | Returns concise usage documentation for `gtasks` (`auth`, `lists`, `tasks`, global flags) (`D29`) |
| `formatJsonOutput(value)` | Serializes any structured result as pretty 2-space JSON (`D10`, `D29`) |

## Harness

| Command | Kind | What it does |
|---|---|---|
| `run-cli [args...]` | domain | Runs `runCliCommand(args, deps)` against the world's `gtasks` & auth mocks, printing `[exit 0]` or `[exit 1]` + output lines |

## Placeholders

*(None.)*

## Tests

- **Example tests** (`src/cli/cli.test.ts`): `parseCliArgs` across `--help`, `--version`, `auth`, `lists`, `tasks`, `--json`, and invalid flags/args; `validateApiBaseUrl` (`https:`, `http://127.0.0.1`, refusing `http://evil.example`); `runCliCommand` text + `--json` output, `@default` delete refusal, and secret redaction.
- **Scenario:** `scenarios/cli-and-verification/01-cli-parser-and-formatter-core.txt`.
