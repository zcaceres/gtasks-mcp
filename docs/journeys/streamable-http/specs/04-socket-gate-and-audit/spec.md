# Streamable HTTP: Unix Socket, Tailscale Gate, Grants & Audit Logging

- **Criteria:** `@SH-1`, `@SH-2`, `@SH-3`, `@SH-5`, `@SH-6`, `@SH-8`, `@MC-10`, `@RO-3`, `@CV-1`
- **Decisions & Invariants:** `D26`, `D29`, `D30`, `D43`, `D46`, `D47`, `D50`, `D51`, `D52`, `I1`, `I5`, `I6`, `I7`

## Scope

Runtime Streamable HTTP unix-socket listener, per-request access gate, Grant-scoped MCP service, and `stderr` audit logging:

- `src/integrations/mcp/args.ts` & `src/cli/queries.ts`: `--socket <path>`, `--no-auth`, and `--public` flag parsing and `gtasks --help` alignment (`D29`).
- `src/app/mcp-service.ts`: per-Account `accountReadOnly` cap alongside server-wide `readOnly`, Grant-scoped `accounts_list` (`isDefault` on `selfAccount`), and `defaultAccount` Task Resources (`D30`, `D43`, `D46`).
- `src/app/http-access.ts`: `createAccessGate` (`authorize` + `checkClientLimit`) using `authenticateRequest`, IPv6 `/64` + IPv4-mapped IPv6 isolation, bad-credential lockout excluding missing-auth `401` discovery probes, and redacted `stderr` audit lines for tool calls, Task Resource operations, and throttled refusals with effective Access Mode (`D46`, `D47`, `D51`, `D52`, `I6`, `I7`).
- `src/integrations/mcp/http.ts`: fail-closed `0700`/`0600` unix-socket lifecycle, `Host`/`Origin` + client rate limits across `/mcp` and enabled `/.well-known/*` routes, and streamed `1 MiB` body cap alongside `Content-Length` / `411` checks (`D26`, `D47`, `D50`, `D51`, `I5`).
- `src/shared/redact.ts`: redacts `Basic` credentials and compact JWTs in addition to `Bearer` and Google OAuth tokens (`I6`).

## Placeholders

*(None — all rules settled in `D46`–`D52` and `I7`.)*
