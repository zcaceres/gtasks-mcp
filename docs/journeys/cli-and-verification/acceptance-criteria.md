# CLI & Verification: Acceptance Criteria

How a **CLI User** operates Google Tasks from the terminal via `gtasks` (`auth`, `lists`, `tasks`, `--json`) and how an
**Operator** builds Node `>=22` / Bun `dist/` bundles + slim Node 22 `Dockerfile` and verifies all three **Form Factors**
(`cli`, `mcp-stdio`, `mcp-http`) offline and on demand ([plan](plan.md)).

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the CLI User and Operator can do and see;
they cite rules rather than restate them.

Each criterion is one or more Gherkin scenarios tagged with its id (`@CV-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Parse CLI Subcommands & Flags.** Parse `gtasks` subcommands and global flags while failing fast on invalid invocations.
2. **Execute CLI Auth & Task List Commands.** Run `gtasks auth` and `gtasks lists` with clean text or JSON output and `@default` delete protection.
3. **Execute CLI Task Commands.** Run `gtasks tasks` with safe defaults, calendar **Due Dates**, field clearing, text or JSON output, and redacted errors.
4. **Build Node `>=22` & Bun Bundles + Slim `Dockerfile`.** Produce executable `gtasks-mcp` and `gtasks` bundles runnable on Node `>=22` and Bun alongside a slim Node 22 `Dockerfile`.
5. **Verify All 3 Form Factors Offline & Live.** Verify unmodified built bundles across all three **Form Factors** offline against a local mock API and on demand against an isolated temporary **Task List**.

## 1. Parse CLI Subcommands & Flags

```gherkin
@CV-1 @D1 @D8 @D13 @D29 @D46 @D47 @D50
Scenario: Parse valid mcp, auth, lists, and tasks subcommands with optional --json and HTTP flags
  When a CLI User passes valid mcp (including --http, --host, --port, --socket, --no-auth, --public, --read-only), auth, lists, or tasks subcommands with optional --json
  Then the CLI parser or MCP flag parser accepts the command cleanly

@CV-1 @D29 @D45
Scenario: Return usage text for --help and SemVer version for --version
  When a CLI User passes --help or --version
  Then usage text or the package version is returned cleanly

@CV-1 @D29
Scenario: Fail fast on unknown commands, unknown flags, or missing positional arguments
  When a CLI User passes an unknown command, unknown flag, or missing positional argument
  Then the parser returns a typed error without touching the network
```

## 2. Execute CLI Auth & Task List Commands

```gherkin
@CV-2 @D8 @D10 @D13 @D29 @I6
Scenario: Run gtasks auth and gtasks lists commands in text and --json modes
  When a CLI User runs gtasks auth status, gtasks lists list, and gtasks lists create with or without --json
  Then stdout emits clean structured text by default or valid JSON with --json, with zero secrets leaked

@CV-2 @D29 @I4
Scenario: Refuse deleting @default via gtasks lists delete
  When a CLI User runs gtasks lists delete @default
  Then the command fails with exit code 1 and an actionable error on stderr
```

## 3. Execute CLI Task Commands

```gherkin
@CV-3 @D7 @D8 @D10 @D20 @D21 @D22 @D29 @I6
Scenario: Run gtasks tasks commands over the shared domain core with text, --json, and redacted errors
  When a CLI User runs gtasks tasks list, get, search, create, update, move, delete, and clear
  Then each command enforces the same domain validation, calendar due dates, safe defaults, and secret redaction as MCP
  And passing --json emits valid JSON on stdout while errors write to stderr with exit code 1
```

## 4. Build Node `>=22` & Bun Bundles + Slim `Dockerfile`

```gherkin
@CV-4 @D3 @D4 @D27
Scenario: Build dist/index.js and dist/cli.js runnable on Node >=22 and Bun alongside a slim Node 22 Dockerfile
  When an Operator runs bun run build
  Then dist/index.js (gtasks-mcp) and dist/cli.js (gtasks) are emitted and executable on both Node >=22 and Bun
  And a slim multi-stage Node 22 Dockerfile exists at the repository root without legacy smithery.yaml
```

## 5. Verify All 3 Form Factors Offline & Live

```gherkin
@CV-5 @D1 @D4 @D28
Scenario: Verify unmodified built binaries across cli, mcp-stdio, and mcp-http offline
  When an Operator runs bun run verify:replay
  Then unmodified dist/cli.js (cli) and dist/index.js (mcp-stdio and mcp-http) pass end-to-end checks against a deterministic local 127.0.0.1 mock API with zero external network calls and exit 0

@CV-5 @D28 @I6
Scenario: Refuse insecure non-loopback http:// URLs in GTASKS_API_BASE_URL
  When an Operator sets GTASKS_API_BASE_URL to a non-loopback http:// URL
  Then startup refuses it with a typed error before sending any credentials

@CV-5 @D28
Scenario: Run isolated live verification across all three Form Factors and clean up
  When an Operator runs bun run verify:live against an authenticated Google account
  Then verification exercises an isolated temporary task list across all three Form Factors and deletes it in finally
```
