# Streamable HTTP: Access Policy Core, Grants & Guards

- **Criteria:** `@SH-1`, `@SH-2`, `@SH-3`, `@SH-5`, `@SH-6`, `@SH-8`
- **Decisions & Invariants:** `D26`, `D46`, `D47`, `D48`, `D49`, `D50`, `D51`, `D52`, `I5`, `I7`
- **Scenario:** `scenarios/streamable-http/03-access-policy-core.txt`

## Scope

Pure domain core for optional Streamable HTTP access control:

- `src/shared/types.ts`: shared `AccessMode` (`'read-only' | 'read-write'`), re-exported by `src/auth/nouns.ts`.
- `src/access/`: `AuthProviderName` (`'tailscale' | 'oauth'`, forbidding `'local'`), `Principal`, `AccessPolicy`, `Grant`, `AuthProvider` port, `authenticateTailscale`, `authenticateRequest`, `parseAccessPolicy` (case-insensitive OAuth email normalization, `allowUnverifiedEmail` opt-in, single `introspection`/`offlineAccess` validation), `grantFor`, `authorizeAccount`, `takeRequest`, `grantedAccounts`, and `auditLine`.
- `src/auth/verbs.ts`: fail-closed `resolveAccessPolicyPath` rejecting explicit blank `GTASKS_ACCESS_FILE`.
- `src/http/`: `validateHttpRequest` supporting unix-socket `X-Forwarded-Host`/loopback-without-port and guarded `GET /.well-known/*` metadata routes (`I5`), plus `httpAccessStartup`, `checkRequestSize` (`1 MiB` / `411`), and `allowPublicStartup` (requiring `--socket` and `https:` OAuth).
- Harness commands (`cli/commands/access.ts`, `cli/commands/http.ts`): `http-access-startup`, `authenticate-request`, `authorize-account`, and extended `validate-http-request`.

## Placeholders

*(None — all rules settled in `D46`–`D52` and `I7`.)*
