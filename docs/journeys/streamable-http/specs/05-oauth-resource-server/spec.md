# Streamable HTTP: OAuth 2.1 Resource Server, `offlineAccess` Proxy & Docs Propagation

- **Criteria:** `@SH-3`, `@SH-7`, `@SH-8`
- **Decisions & Invariants:** `D46`, `D47`, `D48`, `D49`, `D50`, `D51`, `D52`, `I5`, `I6`, `I7`

## Scope

Zero-dependency OAuth 2.1 resource server, server wiring, replay isolation, and published documentation propagation:

- `src/integrations/oauth-resource/jwt.ts`: compact JWS parsing (`RS256`/`ES256`, `MIN_RSA_MODULUS_BITS = 2048`), strict `email_verified === true` (with explicit `allowUnverifiedEmail` opt-in), case-insensitive email subjects, and `--public` `maxLifetimeSeconds` check (`D48`, `D50`).
- `src/integrations/oauth-resource/provider.ts`: `fetchJson` with `redirect: 'error'` and byte-bounded streaming read (`256 KiB`), JWKS discovery/caching/rotation-throttle (`createOAuthBearerProvider`), RFC 9728 `protectedResourceMetadata`, and cached/deduplicated/backed-off `offlineAccess` RFC 8414 metadata (`createOfflineMetadataLoader`, verifying `issuer`) (`D48`, `D49`, `D50`, `I5`, `I6`).
- `src/integrations/oauth-resource/opaque.ts`: `createGoogleTokeninfoProvider` (`ya29.`, POST body, `400`/`401` invalid) and `createIntrospectionProvider` (RFC 7662, file-loaded `Basic` secret), strict `email_verified` with opt-out, `--public` lifetime cap on opaque tokens, bounded SHA-256 positive/negative caches, and global issuer-check rate & concurrency limits (`D48`, `D50`, `D51`).
- `src/app/mcp-server.ts`: fail-closed `loadAccessGate` wiring (`GTASKS_ACCESS_FILE` explicit missing/blank refusal, `--public` `--socket`-only check, ordered Auth Providers, guarded metadata routes, fail-closed `serviceFor`).
- `src/integrations/verify/runner.ts`: temp `XDG_CONFIG_HOME`/`APPDATA` isolation + `--no-auth` for `verify:replay` without setting `GTASKS_ACCESS_FILE`.
- `README.md`, `site/index.html`, `site/llms.txt`: published user-facing documentation aligned with `D46`–`D52`.

## Placeholders

*(None — all rules settled in `D46`–`D52` and `I7`.)*
