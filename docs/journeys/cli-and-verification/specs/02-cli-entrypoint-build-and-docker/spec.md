# Slice 02: Live `gtasks` Entrypoint, `dist/` Build & Slim `Dockerfile`

Part of the [CLI & Verification plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on
[slice 01](../01-cli-parser-and-formatter-core/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) CV-2, CV-3, CV-4.

## Goal

Add the executable `src/cli.ts` (`gtasks`) entrypoint, support validated `GTASKS_API_BASE_URL` in both `src/cli.ts` and
`src/index.ts` (`D28`), wire `bun run build` (`--target node --packages=external`) emitting `dist/index.js` and
`dist/cli.js` (`D3`, `D4`), ship the slim multi-stage Node 22 `Dockerfile` + `.dockerignore` (`D27`), and verify built
`dist/` binaries via subprocess tests on Bun and Node.

**Done when:** `bun run build` emits `dist/index.js` and `dist/cli.js`, `src/cli/entrypoint.test.ts` passes, plus
`bun run lint`, `bun run typecheck`, `bun test`, and `bun run harness run scenarios` are green.

## Scope

**In:** `src/cli.ts`, `GTASKS_API_BASE_URL` validation in `src/index.ts`, `package.json` build/verify scripts,
`Dockerfile`, `.dockerignore`, and `src/cli/entrypoint.test.ts`.

**Out:** Multi-form-factor replay & live verification runner (Slice 03).
