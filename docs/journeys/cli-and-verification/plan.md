# CLI & Verification: Plan

How the journey is built, slice by slice. What it must do is in its [acceptance criteria](acceptance-criteria.md);
decisions (D#) and questions (U#) are in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md).

## Sources

The designs, flows, tickets and documents behind this journey, from its design session.

- [`REQUIREMENTS.md`](../../../REQUIREMENTS.md): D1, D3, D4, D7, D8, D10, D13–D16, D18–D30, I4, I6.
- Sibling `~/fetch-mcp`: `bun build --target node`, `verify:replay` / `verify:live` multi-form-factor runner pattern.
- GitHub issues `#6` and `#8`: clean container/Docker ergonomics (`D27`).
- [GitHub issue `#45`](https://github.com/zcaceres/gtasks-mcp/issues/45): `Dockerfile` builder stage missing `COPY scripts ./scripts` after `scripts/build.ts` was introduced (`D27`, `D45`).

## Shape

Pure `src/cli/` parses `gtasks` CLI arguments into a discriminated `CliCommand` union (`parseCliArgs`) and formats
help/version output. An app-level runner (`src/app/cli-runner.ts`) links `src/cli/`, `src/auth/`, `src/tasklists/`, and
`src/tasks/` over ports — shared by the DD harness (`run-cli`) and the real `src/cli.ts` (`gtasks`) entrypoint.
`bun run build` emits `dist/index.js` & `dist/cli.js` (plus slim multi-stage Node 22 `Dockerfile` per `D27`), and
`src/integrations/verify/runner.ts` provides `verify:replay` (offline deterministic mock API across `cli`, `mcp-stdio`,
`mcp-http`) and `verify:live` (on-demand isolated temp-list check; `D28`).

## Contexts, verbs and queries

| Context | Nouns | Verbs (`verbs.ts`) | Queries (`queries.ts`) | Harness commands |
|---|---|---|---|---|
| `src/cli/` | `CliCommand`, `CliRunResult` | `parseCliArgs`, `validateApiBaseUrl` | `formatCliHelp`, `formatJsonOutput` | `run-cli` |

*(App-level `src/app/cli-runner.ts` links `src/cli/`, `src/auth/`, `src/tasklists/`, and `src/tasks/` over ports without bounded contexts importing each other.)*

## External systems

| System | What we need from it | World commands |
|---|---|---|
| `gtasks` / `oauth` / `fs` / `env` | Existing mocks (in harness) and real Node/REST adapters (in `src/cli.ts`) | Existing world commands |
| `verify` | Local `127.0.0.1:0` deterministic Google Tasks API v1 mock server driving built `dist/` binaries across all 3 Form Factors | *(invoked via `bun run verify:replay` / `bun test`)* |

## Slices

### Done

1. **01 — CLI Parser & Runner Core (Tracer Bullet).** Pure `src/cli/{nouns,queries,verbs,cli.test}.ts`, app-level `src/app/cli-runner.ts` linking `src/cli/`, `src/auth/`, `src/tasklists/`, and `src/tasks/`, harness command `run-cli`, unit tests, and Slice 01 scenario. Covers CV-1, CV-2, CV-3.
   ([spec](specs/01-cli-parser-and-formatter-core/spec.md), `scenarios/cli-and-verification/01-cli-parser-and-formatter-core.txt`)
2. **02 — Live `gtasks` Entrypoint, `dist/` Build & Slim `Dockerfile`.** Added `src/cli.ts`, `GTASKS_API_BASE_URL` validation in `src/index.ts` & `src/cli.ts`, `bun run build` script in `package.json`, slim multi-stage Node 22 `Dockerfile` (`D27`), and subprocess tests running built `dist/cli.js` & `dist/index.js` on Bun and Node. Covers CV-2, CV-3, CV-4.
   ([spec](specs/02-cli-entrypoint-build-and-docker/spec.md))
3. **03 — Multi-Form-Factor Replay & Live Verification Runner.** Implemented `src/integrations/verify/runner.ts` (`bun run verify:replay` and `bun run verify:live`) verifying unmodified `dist/` binaries across `cli`, `mcp-stdio`, and `mcp-http`, plus automated replay test. Covers CV-5.
   ([spec](specs/03-multi-form-factor-verification/spec.md))

### Next

_All planned slices for `cli-and-verification` are complete._

## Deferred

*(None — read-only mode shipped in `read-only-mode` per `D30`, and the static landing page (`site/`) and GitHub Actions CI/Pages workflows shipped for v2.0.0 per `D3`.)*
