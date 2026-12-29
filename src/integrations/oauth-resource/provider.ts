/**
 * The OAuth bearer-token Auth Provider (D46, D49, proposed): this MCP server as an OAuth 2.1 resource server under MCP
 * 2025-11-25 authorization. It checks JWT access tokens against the issuer's published keys (JWKS) and serves the
 * RFC 9728 Protected Resource Metadata that points clients at the issuer.
 */
import { z } from 'zod';
import type { AuthOutcome, AuthRequest, OAuthResourceConfig } from '../../access/nouns.ts';
import type { AuthenticateRequest } from '../../access/ports.ts';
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

/** How long fetched keys are trusted before they are fetched again. */
export const DEFAULT_JWKS_CACHE_MS = 10 * 60_000;
/** At most one refetch per this long for an unknown `kid`, and one retry after a failed fetch. */
export const JWKS_REFETCH_MIN_INTERVAL_MS = 30_000;
/** Time limit on each discovery or JWKS request. */
export const ISSUER_FETCH_TIMEOUT_MS = 5_000;
/** Largest discovery or JWKS document read. */
export const MAX_ISSUER_RESPONSE_BYTES = 256 * 1024;

export type OAuthBearerProviderOptions = {
  readonly config: OAuthResourceConfig;
  readonly now: () => Date;
  readonly fetchImpl?: typeof fetch;
  readonly jwksCacheMs?: number;
};

/** RFC 9728 Protected Resource Metadata, served at `/.well-known/oauth-protected-resource`. */
export type ProtectedResourceMetadata = {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly bearer_methods_supported: readonly 'header'[];
  readonly scopes_supported: readonly string[];
};

const serverMetadataSchema = z.object({ issuer: z.string(), jwks_uri: z.url() });

const NOT_MINE: AuthOutcome = { kind: 'not-mine' };
/** Reasons that mean the issuer could not be reached, not that the token is bad (D55). */
const UNAVAILABLE_REASONS: ReadonlySet<string> = new Set(['issuer metadata unavailable', 'keys unavailable']);

const rejected = (reason: string): AuthOutcome => ({
  kind: 'rejected',
  reason,
  code: UNAVAILABLE_REASONS.has(reason) ? 'unavailable' : 'invalid',
});

/** Whether a token has the shape of a compact JWS (three base64url parts), which opaque tokens do not. */
export const looksLikeJws = (token: string): boolean => /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(token);

const isHttps = (url: string): boolean => url.startsWith('https://');

/** Where the issuer's metadata may live: RFC 8414 (path inserted), then OpenID Connect (inserted, then appended). */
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

/** Fetches a small JSON document from an issuer (D49); an HTTP error status says `HTTP <n>`, a network one `fetch failed`. */
export const fetchJson = async (
  fetchImpl: typeof fetch,
  url: string,
  init: { readonly method?: 'GET' | 'POST'; readonly body?: string; readonly headers?: Record<string, string> } = {},
): Promise<Result<unknown, string>> => {
  try {
    const response = await fetchImpl(url, {
      method: init.method ?? 'GET',
      headers: { accept: 'application/json', ...(init.headers ?? {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(ISSUER_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      return err(`HTTP ${response.status}`);
    }
    const text = await response.text();
    if (text.length > MAX_ISSUER_RESPONSE_BYTES) {
      return err('response too large');
    }
    const value: unknown = JSON.parse(text);
    return ok(value);
  } catch {
    return err('fetch failed');
  }
};

/** The Authorization header's bearer token, `undefined` when the header is absent or of another scheme. */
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

/** An Auth Provider (D46) for `Authorization: Bearer <JWT>` requests (D49). Never throws; never echoes the token. */
export const createOAuthBearerProvider = (options: OAuthBearerProviderOptions): AuthenticateRequest => {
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
      return ok(jwksUri);
    }
    for (const url of discoveryUrls(config.issuer)) {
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

  /** One fetch at a time: concurrent requests share it. A failure holds off the next attempt (no hammering). */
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
    // An opaque token is for an introspecting provider (D57); only a three-part JWS is this provider's.
    if (!looksLikeJws(token.value)) return NOT_MINE;
    const jws = parseJws(token.value);
    if (!jws.ok) return rejected(jws.error);
    // Several issuers can be trusted side by side (D51): a token naming another issuer is the next provider's.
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

/** The RFC 9728 document for `/.well-known/oauth-protected-resource` (D49). */
export const protectedResourceMetadata = (
  configs: readonly [OAuthResourceConfig, ...OAuthResourceConfig[]],
): ProtectedResourceMetadata => ({
  resource: configs[0].resource,
  authorization_servers: configs.map((config) =>
    config.offlineAccess === true ? new URL(config.resource).origin : config.issuer,
  ),
  bearer_methods_supported: ['header'],
  // MCP clients ask for these scopes (D58); Google refuses a sign-in that names none.
  scopes_supported: [
    ...new Set(
      configs.flatMap(
        (config) => config.scopes ?? ((config.subjectClaim ?? 'email') === 'email' ? ['openid', 'email'] : ['openid']),
      ),
    ),
  ],
});

/**
 * The issuer's metadata, re-published by this server as its own (D60): `issuer` becomes this server's origin
 * (RFC 8414 §3.3: it must match where it was fetched) and `authorization_endpoint` asks for a refresh token. Every
 * other endpoint stays the issuer's, so the client signs in with, and gets its tokens from, the issuer itself.
 */
export const offlineAuthorizationServerMetadata = (
  issuerMetadata: unknown,
  selfIssuer: string,
): Result<Record<string, unknown>, string> => {
  if (typeof issuerMetadata !== 'object' || issuerMetadata === null || Array.isArray(issuerMetadata)) {
    return err('issuer metadata is not an object');
  }
  const metadata: Record<string, unknown> = { ...issuerMetadata };
  const endpoint = metadata.authorization_endpoint;
  if (typeof endpoint !== 'string' || !URL.canParse(endpoint) || !isHttps(endpoint)) {
    return err('issuer metadata has no https authorization_endpoint');
  }
  const authorize = new URL(endpoint);
  authorize.searchParams.set('access_type', 'offline');
  authorize.searchParams.set('prompt', 'consent');
  return ok({ ...metadata, issuer: selfIssuer, authorization_endpoint: authorize.toString() });
};

const quoted = (value: string): string => `"${value.replace(/["\\]/g, '\\$&')}"`;

/** The `WWW-Authenticate` value on a 401 (RFC 9728 §5.1, RFC 6750 §3), pointing at the metadata document. */
export const wwwAuthenticateHeader = (metadataUrl: string, error?: 'invalid_token'): string =>
  `Bearer resource_metadata=${quoted(metadataUrl)}${error !== undefined ? `, error=${quoted(error)}` : ''}`;
