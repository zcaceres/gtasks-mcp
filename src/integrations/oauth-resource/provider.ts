/**
 * OAuth 2.1 bearer-token Auth Provider, RFC 9728 Protected Resource Metadata, and opt-in RFC 8414 `offlineAccess`
 * Authorization Server Metadata loader (D47–D50, I5, I6). Zero new dependencies.
 */
import { z } from 'zod';
import type { AuthOutcome, AuthRequest, OAuthResourceConfig } from '../../access/nouns.ts';
import type { AuthProvider } from '../../access/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';
import {
  checkClaims,
  keyForAlg,
  MAX_TOKEN_LENGTH,
  type ParsedJws,
  type PublicJwk,
  parseJwks,
  parseJws,
  selectKey,
  signatureVerifies,
} from './jwt.ts';

/** Default JWKS cache TTL (10 minutes). */
export const DEFAULT_JWKS_CACHE_MS = 10 * 60_000;
/** Minimum interval between forced JWKS refetches on unknown `kid` or after fetch failures (30 seconds). */
export const JWKS_REFETCH_MIN_INTERVAL_MS = 30_000;
/** Timeout per outbound issuer discovery/JWKS/token check request (5 seconds). */
export const ISSUER_FETCH_TIMEOUT_MS = 5_000;
/** Maximum issuer JSON response size in UTF-8 bytes (256 KiB). */
export const MAX_ISSUER_RESPONSE_BYTES = 256 * 1024;
/** TTL for cached upstream Authorization Server Metadata (`offlineAccess`, D49): 1 hour. */
export const ISSUER_METADATA_TTL_MS = 60 * 60 * 1000;

export type OAuthBearerProviderOptions = {
  readonly config: OAuthResourceConfig;
  readonly now: () => Date;
  readonly fetchImpl?: typeof fetch;
  readonly jwksCacheMs?: number;
};

/** RFC 9728 Protected Resource Metadata document (D48). */
export type ProtectedResourceMetadata = {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly bearer_methods_supported: readonly 'header'[];
  readonly scopes_supported: readonly string[];
};

const serverMetadataSchema = z.object({ issuer: z.string(), jwks_uri: z.url() });

const NOT_MINE: AuthOutcome = { kind: 'not-mine' };
const UNAVAILABLE_REASONS: ReadonlySet<string> = new Set(['issuer metadata unavailable', 'keys unavailable']);

const rejected = (reason: string): AuthOutcome => ({
  kind: 'rejected',
  reason,
  code: UNAVAILABLE_REASONS.has(reason) ? 'unavailable' : 'invalid',
});

/** True when a token has compact 3-segment base64url JWS shape (distinguishing JWTs from opaque tokens, D48). */
export const looksLikeJws = (token: string): boolean => /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(token);

const isHttps = (url: string): boolean => url.startsWith('https://');

/** RFC 8414 and OpenID Connect discovery URLs for an issuer. */
export const discoveryUrls = (issuer: string): readonly string[] => {
  if (!URL.canParse(issuer)) {
    return [];
  }
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/+$/, '');
  const urls = [
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${url.origin}/.well-known/openid-configuration${path}`,
    `${url.origin}${path}/.well-known/openid-configuration`,
  ];
  return [...new Set(urls)];
};

/** Reads at most `maxBytes` UTF-8 bytes from a Fetch Response stream before decoding. */
const readBoundedText = async (response: Response, maxBytes: number): Promise<Result<string, string>> => {
  const declared = response.headers.get('content-length');
  if (declared !== null) {
    const parsed = /^\d+$/.test(declared.trim()) ? Number(declared.trim()) : Number.NaN;
    if (Number.isSafeInteger(parsed) && parsed > maxBytes) {
      return err('response too large');
    }
  }
  if (response.body === null) {
    const text = await response.text();
    return Buffer.byteLength(text, 'utf8') > maxBytes ? err('response too large') : ok(text);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return err('response too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return ok(Buffer.concat(chunks).toString('utf8'));
};

/**
 * Fetches a bounded JSON document from an OAuth issuer with `redirect: 'error'` (preventing protocol-downgrade
 * redirects and token/secret leakage on redirect) and a strict UTF-8 byte cap (D48, D50, I6).
 */
export const fetchJson = async (
  fetchImpl: typeof fetch,
  url: string,
  init: { readonly method?: 'GET' | 'POST'; readonly body?: string; readonly headers?: Record<string, string> } = {},
): Promise<Result<unknown, string>> => {
  try {
    const response = await fetchImpl(url, {
      method: init.method ?? 'GET',
      redirect: 'error',
      headers: { accept: 'application/json', ...(init.headers ?? {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(ISSUER_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      return err(`HTTP ${response.status}`);
    }
    const text = await readBoundedText(response, MAX_ISSUER_RESPONSE_BYTES);
    if (!text.ok) return text;
    const value: unknown = JSON.parse(text.value);
    return ok(value);
  } catch {
    return err('fetch failed');
  }
};

/** Extracts the bearer token from an `Authorization` header, returning `undefined` when absent or another scheme. */
export const bearerToken = (header: string | undefined): Result<string, string> | undefined => {
  if (header === undefined) {
    return undefined;
  }
  const trimmed = header.trim();
  const space = trimmed.search(/\s/);
  const scheme = space < 0 ? trimmed : trimmed.slice(0, space);
  if (scheme.toLowerCase() !== 'bearer') {
    return undefined;
  }
  const token = space < 0 ? '' : trimmed.slice(space).trim();
  if (token.length > MAX_TOKEN_LENGTH) {
    return err('token too large');
  }
  if (token.length === 0 || /\s/.test(token)) {
    return err('malformed token');
  }
  return ok(token);
};

type KeyCache = { readonly keys: readonly PublicJwk[]; readonly fetchedAtMs: number };

/** OAuth 2.1 JWT bearer-token Auth Provider (D47, D48, D50). Never throws and never echoes tokens (`I6`). */
export const createOAuthBearerProvider = (options: OAuthBearerProviderOptions): AuthProvider => {
  const { config, now } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const cacheMs = options.jwksCacheMs ?? DEFAULT_JWKS_CACHE_MS;

  let jwksUri: string | undefined = config.jwksUri;
  let cache: KeyCache | undefined;
  let lastForcedRefetchAtMs: number | undefined;
  let lastFailureAtMs: number | undefined;
  let inflight: Promise<Result<readonly PublicJwk[], string>> | undefined;

  const discoverJwksUri = async (): Promise<Result<string, string>> => {
    if (jwksUri !== undefined) {
      return config.requireHttps !== true || isHttps(jwksUri) ? ok(jwksUri) : err('issuer metadata unavailable');
    }
    for (const url of discoveryUrls(config.issuer)) {
      if (config.requireHttps === true && !isHttps(url)) continue;
      const body = await fetchJson(fetchImpl, url);
      if (!body.ok) continue;
      const metadata = serverMetadataSchema.safeParse(body.value);
      if (
        metadata.success &&
        metadata.data.issuer === config.issuer &&
        (config.requireHttps !== true || isHttps(metadata.data.jwks_uri))
      ) {
        jwksUri = metadata.data.jwks_uri;
        return ok(jwksUri);
      }
    }
    return err('issuer metadata unavailable');
  };

  const fetchKeys = async (): Promise<Result<readonly PublicJwk[], string>> => {
    const uri = await discoverJwksUri();
    if (!uri.ok) return uri;
    const body = await fetchJson(fetchImpl, uri.value);
    if (!body.ok) return err('keys unavailable');
    const keys = parseJwks(body.value);
    if (!keys.ok) return keys;
    cache = { keys: keys.value, fetchedAtMs: now().getTime() };
    return keys;
  };

  const refresh = (): Promise<Result<readonly PublicJwk[], string>> => {
    if (inflight === undefined) {
      inflight = fetchKeys().then((keys) => {
        inflight = undefined;
        lastFailureAtMs = keys.ok ? undefined : now().getTime();
        return keys;
      });
    }
    return inflight;
  };

  const currentKeys = async (nowMs: number): Promise<Result<readonly PublicJwk[], string>> => {
    if (cache !== undefined && nowMs - cache.fetchedAtMs < cacheMs) {
      return ok(cache.keys);
    }
    if (lastFailureAtMs !== undefined && nowMs - lastFailureAtMs < JWKS_REFETCH_MIN_INTERVAL_MS) {
      return cache !== undefined ? ok(cache.keys) : err('keys unavailable');
    }
    const keys = await refresh();
    if (!keys.ok && cache !== undefined) {
      return ok(cache.keys);
    }
    return keys;
  };

  const findKey = async (jws: ParsedJws): Promise<Result<PublicJwk, string>> => {
    const nowMs = now().getTime();
    const keys = await currentKeys(nowMs);
    if (!keys.ok) return keys;
    const key = selectKey(keys.value, jws.header.kid);
    if (key !== undefined) return ok(key);
    if (
      jws.header.kid === undefined ||
      (lastForcedRefetchAtMs !== undefined && nowMs - lastForcedRefetchAtMs < JWKS_REFETCH_MIN_INTERVAL_MS)
    ) {
      return err('unknown key');
    }
    lastForcedRefetchAtMs = nowMs;
    const refreshed = await refresh();
    if (!refreshed.ok) return refreshed;
    const rotated = selectKey(refreshed.value, jws.header.kid);
    return rotated !== undefined ? ok(rotated) : err('unknown key');
  };

  return async (request: AuthRequest): Promise<AuthOutcome> => {
    const token = bearerToken(request.headers.authorization);
    if (token === undefined) return NOT_MINE;
    if (!token.ok) return rejected(token.error);
    if (!looksLikeJws(token.value)) return NOT_MINE;
    const jws = parseJws(token.value);
    if (!jws.ok) return rejected(jws.error);
    if (claimedIssuer(jws.value.payload) !== config.issuer) return NOT_MINE;
    const jwk = await findKey(jws.value);
    if (!jwk.ok) return rejected(jwk.error);
    const key = keyForAlg(jws.value.header.alg, jwk.value);
    if (!key.ok) return rejected(key.error);
    if (!signatureVerifies(jws.value, key.value)) return rejected('bad signature');
    const principal = checkClaims(jws.value.payload, config, Math.floor(now().getTime() / 1000));
    if (!principal.ok) return rejected(principal.error);
    return { kind: 'authenticated', principal: principal.value };
  };
};

const claimedIssuer = (payload: unknown): string | undefined =>
  typeof payload === 'object' && payload !== null && 'iss' in payload && typeof payload.iss === 'string'
    ? payload.iss
    : undefined;

/** Builds the RFC 9728 Protected Resource Metadata document (D48, D49). */
export const protectedResourceMetadata = (
  configs: readonly [OAuthResourceConfig, ...OAuthResourceConfig[]],
): ProtectedResourceMetadata => ({
  resource: configs[0].resource,
  authorization_servers: configs.map((config) =>
    config.offlineAccess === true ? new URL(config.resource).origin : config.issuer,
  ),
  bearer_methods_supported: ['header'],
  scopes_supported: [
    ...new Set(
      configs.flatMap(
        (config) => config.scopes ?? ((config.subjectClaim ?? 'email') === 'email' ? ['openid', 'email'] : ['openid']),
      ),
    ),
  ],
});

/**
 * Rewrites an upstream issuer's Authorization Server Metadata for `offlineAccess` (D49): verifies `issuer` matches
 * `expectedIssuer` and `authorization_endpoint` is `https:`, rewrites `issuer` to `selfIssuer`, and appends
 * `access_type=offline&prompt=consent` to `authorization_endpoint`.
 */
export const offlineAuthorizationServerMetadata = (
  issuerMetadata: unknown,
  selfIssuer: string,
  expectedIssuer: string,
): Result<Record<string, unknown>, string> => {
  if (typeof issuerMetadata !== 'object' || issuerMetadata === null || Array.isArray(issuerMetadata)) {
    return err('issuer metadata is not an object');
  }
  const metadata: Record<string, unknown> = { ...issuerMetadata };
  if (metadata.issuer !== expectedIssuer) {
    return err('issuer metadata mismatch');
  }
  const endpoint = metadata.authorization_endpoint;
  if (typeof endpoint !== 'string' || !URL.canParse(endpoint) || !isHttps(endpoint)) {
    return err('issuer metadata has no https authorization_endpoint');
  }
  const authorize = new URL(endpoint);
  authorize.searchParams.set('access_type', 'offline');
  authorize.searchParams.set('prompt', 'consent');
  return ok({ ...metadata, issuer: selfIssuer, authorization_endpoint: authorize.toString() });
};

/**
 * Cached, in-flight deduplicated, failure-backed-off loader for opt-in `offlineAccess` RFC 8414 metadata (D49).
 */
export const createOfflineMetadataLoader = (options: {
  readonly config: OAuthResourceConfig;
  readonly now: () => Date;
  readonly fetchImpl?: typeof fetch;
  readonly cacheMs?: number;
  readonly failureBackoffMs?: number;
}): (() => Promise<Result<Record<string, unknown>, string>>) => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const cacheMs = options.cacheMs ?? ISSUER_METADATA_TTL_MS;
  const failureBackoffMs = options.failureBackoffMs ?? JWKS_REFETCH_MIN_INTERVAL_MS;
  const selfOrigin = new URL(options.config.resource).origin;

  let cached: { readonly atMs: number; readonly body: Record<string, unknown> } | undefined;
  let lastFailureAtMs: number | undefined;
  let inflight: Promise<Result<Record<string, unknown>, string>> | undefined;

  const loadOnce = async (): Promise<Result<Record<string, unknown>, string>> => {
    for (const url of discoveryUrls(options.config.issuer)) {
      if (options.config.requireHttps === true && !isHttps(url)) continue;
      const fetched = await fetchJson(fetchImpl, url);
      if (!fetched.ok) continue;
      const built = offlineAuthorizationServerMetadata(fetched.value, selfOrigin, options.config.issuer);
      if (!built.ok) return built;
      cached = { atMs: options.now().getTime(), body: built.value };
      lastFailureAtMs = undefined;
      return built;
    }
    lastFailureAtMs = options.now().getTime();
    return err(`cannot fetch ${options.config.issuer} metadata`);
  };

  return async (): Promise<Result<Record<string, unknown>, string>> => {
    const nowMs = options.now().getTime();
    if (cached !== undefined && nowMs - cached.atMs < cacheMs) {
      return ok(cached.body);
    }
    if (lastFailureAtMs !== undefined && nowMs - lastFailureAtMs < failureBackoffMs) {
      return cached !== undefined ? ok(cached.body) : err(`cannot fetch ${options.config.issuer} metadata`);
    }
    if (inflight === undefined) {
      inflight = loadOnce().finally(() => {
        inflight = undefined;
      });
    }
    const res = await inflight;
    if (!res.ok && cached !== undefined) {
      return ok(cached.body);
    }
    return res;
  };
};

const quoted = (value: string): string => `"${value.replace(/["\\]/g, '\\$&')}"`;

/** Formats a `WWW-Authenticate` header pointing at RFC 9728 metadata (D48). */
export const wwwAuthenticateHeader = (metadataUrl: string, error?: 'invalid_token'): string =>
  `Bearer resource_metadata=${quoted(metadataUrl)}${error !== undefined ? `, error=${quoted(error)}` : ''}`;
