# CLI & Verification: Acceptance Criteria

How a **CLI User** operates Google Tasks from the terminal via `gtasks` (`auth`, `lists`, `tasks`, `--json`) and how an
**Operator** builds Node `>=22` / Bun `dist/` bundles + slim Node 22 `Dockerfile` and verifies all three **Form Factors**
(`cli`, `mcp-stdio`, `mcp-http`) offline and on demand.

Rules that hold whichever journey is involved, and the decisions (D#), questions (U#) and invariants (I#) cited here,
are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria say what the CLI User and Operator can do and see;
they cite rules rather than restate them. Each slice's [spec](specs/) names the criteria it covers.

Each criterion is one or more Gherkin scenarios tagged with its id (`@CV-1`) and the decisions, questions and
invariants it cites. Scenarios that share an id make up one criterion.

## Steps

1. **Parse CLI Subcommands & Flags.** Parse `gtasks` `auth`, `lists`, `tasks`, `--help`, `--version`, and `--json`, rejecting unknown commands, unknown flags, or missing required arguments cleanly (`D1`, `D8`, `D13`, `D29`).
2. **Execute CLI Auth & Task List Commands.** Run `gtasks auth {login,status,logout}` and `gtasks lists {list,get,create,update,delete}` with clean text or `--json` output and `@default` delete protection (`D8`, `D10`, `D13`, `D29`, `I4`, `I6`).
3. **Execute CLI Task Commands.** Run `gtasks tasks {list,get,search,create,update,move,delete,clear}` with safe defaults, calendar due dates, `--clear-notes`/`--clear-due` (or `""`), clean text or `--json`, and redacted `stderr` errors (`D7`, `D8`, `D10`, `D20`, `D21`, `D22`, `D29`, `I6`).
4. **Build Node `>=22` & Bun Bundles + Slim `Dockerfile`.** Produce executable `dist/index.js` (`gtasks-mcp`) and `dist/cli.js` (`gtasks`) runnable on both Node `>=22` and Bun, plus a clean slim Node 22 multi-stage `Dockerfile` (`D3`, `D4`, `D27`).
5. **Verify All 3 Form Factors Offline (`verify:replay`) & Live (`verify:live`).** Drive unmodified built `dist/` binaries across `cli`, `mcp-stdio`, and `mcp-http` against a deterministic local `127.0.0.1` mock API offline, and support on-demand isolated temp-list live verification against a real Google account (`D1`, `D4`, `D28`, `I6`).

## 1. Parse CLI Subcommands & Flags

```gherkin
@CV-1 @D1 @D8 @D13 @D29
Scenario: Parse auth, lists, tasks, --help, --version, and --json while failing fast on invalid invocations
  When a CLI User passes valid auth, lists, or tasks subcommands with optional --json
  Then the CLI parser returns a typed CliCommand (D8, D13, D29)
  When a CLI User passes --help or --version
  Then usage text or the package version is returned cleanly (D29)
  When a CLI User passes an unknown command, unknown flag, or missing positional argument
  Then the parser returns a typed error without touching the network (D29)
```

## 2. Execute CLI Auth & Task List Commands

```gherkin
@CV-2 @D8 @D10 @D13 @D29 @I4 @I6
Scenario: Run gtasks auth and gtasks lists commands in text and --json modes
  When a CLI User runs gtasks auth status, gtasks lists list, and gtasks lists create with or without --json
  Then stdout emits clean structured text by default or valid JSON with --json, with zero secrets leaked (D10, D13, D29, I6)
  When a CLI User runs gtasks lists delete @default
  Then the command fails with exit code 1 and an actionable error on stderr (D29, I4)
```

## 3. Execute CLI Task Commands

```gherkin
@CV-3 @D7 @D8 @D10 @D20 @D21 @D22 @D29 @I6
Scenario: Run gtasks tasks commands over the shared domain core with text, --json, and redacted errors
  When a CLI User runs gtasks tasks list, get, search, create, update, move, delete, and clear
  Then each command enforces the same domain validation, calendar due dates, safe defaults, and secret redaction as MCP (D7, D10, D20, D21, D22, I6)
  And passing --json emits valid JSON on stdout while errors write to stderr with exit code 1 (D10, D29)
```

## 4. Build Node `>=22` & Bun Bundles + Slim `Dockerfile`

```gherkin
@CV-4 @D3 @D4 @D27
Scenario: Build dist/index.js and dist/cli.js runnable on Node >=22 and Bun alongside a slim Node 22 Dockerfile
  When an Operator runs bun run build
  Then dist/index.js (gtasks-mcp) and dist/cli.js (gtasks) are emitted and executable on both Node >=22 and Bun (D3, D4)
  And a slim multi-stage Node 22 Dockerfile exists at the repository root without legacy smithery.yaml (D27)
```

## 5. Verify All 3 Form Factors Offline (`verify:replay`) & Live (`verify:live`)

```gherkin
@CV-5 @D1 @D4 @D28 @I6
Scenario: Verify unmodified built dist/ binaries across cli, mcp-stdio, and mcp-http offline and support isolated live verification
  When an Operator runs bun run verify:replay
  Then unmodified dist/cli.js (cli) and dist/index.js (mcp-stdio and mcp-http) pass end-to-end checks against a deterministic local 127.0.0.1 mock API with zero network calls and exit 0 (D1, D28)
  And GTASKS_API_BASE_URL refuses insecure non-loopback http:// URLs (D28, I6)
  And bun run verify:live exercises an isolated temporary task list and cleans it up in finally (D28)
```
