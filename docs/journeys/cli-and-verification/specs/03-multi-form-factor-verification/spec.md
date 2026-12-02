# Slice 03: Multi-Form-Factor Replay & Live Verification Runner

Part of the [CLI & Verification plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on
[slice 02](../02-cli-entrypoint-build-and-docker/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) CV-5.

## Goal

Implement `src/integrations/verify/runner.ts` supporting `bun run verify:replay` (offline deterministic local
`127.0.0.1` Google Tasks v1 mock server driving unmodified built `dist/cli.js` and `dist/index.js` across `cli`,
`mcp-stdio`, and `mcp-http`) and on-demand `bun run verify:live` (isolated temporary task list cleaned up in `finally`;
`D28`), plus automated replay verification tests in `src/integrations/verify/runner.test.ts`.

**Done when:** `bun run verify:replay` exits `0` across all 3 Form Factors, `src/integrations/verify/runner.test.ts`
passes, and `bun run lint`, `bun run typecheck`, `bun test`, and `bun run harness run scenarios` are green.

## Scope

**In:** `src/integrations/verify/runner.ts`, `src/integrations/verify/runner.test.ts`.

**Out:** Read-only mode (`read-only-mode` journey, `D17`); static landing page & CI workflows (final release prep).
