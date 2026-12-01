# Slice 03: Cross-Vendor MCP `2025-11-25` Conformance Suite

Part of the [MCP Interface plan](../../plan.md). Decisions referenced as D# / U# / I# are in
[`REQUIREMENTS.md`](../../../../../REQUIREMENTS.md). Builds on
[slice 02](../02-mcp-sdk-server-and-stdio/spec.md).

Covers [acceptance criteria](../../acceptance-criteria.md) MC-6.

## Goal

Add an automated cross-vendor conformance test suite (`src/integrations/mcp/conformance.test.ts`) asserting every
Anthropic (Claude), Google (Gemini), and OpenAI tool-calling schema, annotation, resource pagination, and error/secret
hygiene requirement over the real MCP SDK `Server` ↔ `Client` protocol (`D9`, `D12`, `D23`, `D24`, `I3`, `I6`).

**Done when:** all conformance tests pass alongside `bun run lint`, `bun run typecheck`, `bun test`, and
`bun run harness run scenarios`.

## Scope

**In:** `src/integrations/mcp/conformance.test.ts` verifying:
- Tool names (`^[a-zA-Z0-9_-]{1,64}$`, unique, exact 13 canonical names) and descriptions.
- Flat JSON Schema constraints (`type: "object"`, `additionalProperties: false`, zero `$ref`/`$defs`/`oneOf`/`anyOf`/`allOf`/`not`, zero array/nullable union `type` fields, valid `required` & `enum` declarations; `D12`, `D24`).
- Exact MCP `2025-11-25` annotation matrix (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) across all 13 tools (`D12`).
- Protocol resilience over `InMemoryTransport`: unknown tools, extra keys on every tool, missing required params, `tasks_update` accepting both `""` and `null`, secret redaction (`I6`), and `resources/list` never returning `nextCursor: null` (`D9`).

**Out:** Streamable HTTP transport (`streamable-http` journey).
