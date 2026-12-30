/**
 * Auth Providers for opaque OAuth access tokens (D48, D50, D51): Google `ya29.` tokens via POST `tokeninfo`, and
 * RFC 7662 token introspection (e.g. `tsidp`), with bounded positive/negative SHA-256 caches and global rate &
 * concurrency limits.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AuthOutcome, AuthRequest, OAuthResourceConfig, Principal } from '../../access/nouns.ts';
import type { AuthProvider } from '../../access/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';
import { CLOCK_SKEW_SECONDS, MAX_TOKEN_LENGTH } from './jwt.ts';
import { bearerToken, discoveryUrls, fetchJson, looksLikeJws } from './provider.ts';

/** Google's tokeninfo endpoint. */
export const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
/** Maximum TTL for cached valid opaque token verifications (5 minutes, never past `exp`, D51). */
export const OPAQUE_CACHE_MS = 5 * 60_000;
/** Maximum entries retained in positive and negative opaque token caches (D51). */
export const OPAQUE_CACHE_MAX = 1000;
/** Negative cache duration for rejected opaque tokens (1 minute, D51). */
export const OPAQUE_NEGATIVE_CACHE_MS = 60_000;
/** Global outbound issuer verification budget per minute (D51). */
export const ISSUER_CHECKS_PER_MINUTE = 600;
/** Maximum concurrent outbound issuer verification calls in flight (D51). */
export const MAX_CONCURRENT_ISSUER_CHECKS = 16;

const rememberBounded = <V>(table: Map<string, V>, key: string, value: V, max: number): void => {
  table.delete(key);
  table.set(key, value);
  while (table.size > max) {
    const oldest = table.keys().next();
    if (oldest.done === true) break;
    table.delete(oldest.value);
  }
};

type CheckFailure = { readonly reason: string; readonly code: 'invalid' | 'unavailable' };

type ActiveToken = {
  readonly aud: readonly string[];
  readonly iss?: string;
  readonly sub?: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly name?: string;
  readonly iat?: number;
  readonly exp: number;
};

export type OpaqueProviderOptions = {
  readonly config: OAuthResourceConfig;
  readonly now: () => Date;
  readonly fetchImpl?: typeof fetch;
  /** Introspection client secret loaded from `introspectionClientSecretFile` by the caller (D48). */
  readonly clientSecret?: string;
  /** Optional override for Google's tokeninfo endpoint in tests. */
  readonly tokeninfoUrl?: string;
};

const invalid = (reason: string): CheckFailure => ({ reason, code: 'invalid' });
const unavailable = (reason: string): CheckFailure => ({ reason, code: 'unavailable' });

/**
 * Validates an active opaque token's claims and returns its Principal (D48, D50). Requires explicit
 * `emailVerified === true` when `subjectClaim === 'email'` unless `config.allowUnverifiedEmail === true` (explicit
 * `false` is always refused), enforces `maxLifetimeSeconds` when set, and lowercases email subjects.
 */
export const principalFromActiveToken = (
  token: ActiveToken,
  config: OAuthResourceConfig,
  nowSeconds: number,
): Result<Principal, string> => {
  if (token.iss !== undefined && token.iss !== config.issuer) return err('wrong issuer');
  const accepted = [config.resource, ...(config.audiences ?? [])];
  if (!token.aud.some((aud) => accepted.includes(aud))) return err('wrong audience');
  if (token.exp <= nowSeconds - CLOCK_SKEW_SECONDS) return err('token expired');
  if (config.maxLifetimeSeconds !== undefined) {
    if (token.iat !== undefined && token.exp - token.iat > config.maxLifetimeSeconds) {
      return err('token lifetime too long');
    }
    if (token.iat === undefined && token.exp - nowSeconds > config.maxLifetimeSeconds) {
      return err('token lifetime too long');
    }
  }

  if (config.subjectClaim === 'email') {
    const rawEmail = token.email?.trim();
    if (rawEmail === undefined || rawEmail.length === 0) return err('missing subject');
    if (token.emailVerified === false) return err('email not verified');
    if (config.allowUnverifiedEmail !== true && token.emailVerified !== true) return err('email not verified');
    const subject = rawEmail.toLowerCase();
    const display = token.name ?? subject;
    return ok({ provider: 'oauth', subject, display });
  }

  const subject = token.sub;
  if (subject === undefined || subject.length === 0) return err('missing subject');
  const display = token.name ?? token.email;
  return ok({ provider: 'oauth', subject, ...(display !== undefined ? { display } : {}) });
};

const booleanish = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);
const numberish = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]);
const audience = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((aud) => (aud === undefined ? [] : typeof aud === 'string' ? [aud] : aud));

const tokeninfoSchema = z.object({
  aud: audience,
  azp: z.string().optional(),
  sub: z.string().optional(),
  email: z.string().optional(),
  email_verified: booleanish.optional(),
  iat: numberish.optional(),
  exp: numberish,
});

const introspectionSchema = z.object({
  active: z.boolean(),
  aud: audience,
  iss: z.string().optional(),
  sub: z.string().optional(),
  email: z.string().optional(),
  email_verified: booleanish.optional(),
  name: z.string().optional(),
  iat: numberish.optional(),
  exp: numberish.optional(),
});

const metadataSchema = z.object({ issuer: z.string(), introspection_endpoint: z.url() });

const opaqueToken = (request: AuthRequest): Result<string, AuthOutcome> => {
  const token = bearerToken(request.headers.authorization);
  if (token === undefined) return err({ kind: 'not-mine' });
  if (!token.ok) return err({ kind: 'rejected', reason: token.error, code: 'invalid' });
  if (token.value.length > MAX_TOKEN_LENGTH) {
    return err({ kind: 'rejected', reason: 'token too large', code: 'invalid' });
  }
  if (looksLikeJws(token.value)) return err({ kind: 'not-mine' });
  return ok(token.value);
};

const opaqueProvider = (
  options: OpaqueProviderOptions,
  claims: (token: string) => Promise<Result<ActiveToken, CheckFailure>>,
  isMine: (token: string) => boolean,
): AuthProvider => {
  const remembered = new Map<string, { readonly principal: Principal; readonly untilMs: number }>();
  const refused = new Map<string, { readonly reason: string; readonly untilMs: number }>();
  let windowStartMs = 0;
  let checksInWindow = 0;
  let inFlight = 0;

  return async (request: AuthRequest): Promise<AuthOutcome> => {
    const token = opaqueToken(request);
    if (!token.ok) return token.error;
    if (!isMine(token.value)) return { kind: 'not-mine' };

    const nowMs = options.now().getTime();
    const key = createHash('sha256').update(token.value).digest('hex');
    const known = remembered.get(key);
    if (known !== undefined && known.untilMs > nowMs) return { kind: 'authenticated', principal: known.principal };
    const bad = refused.get(key);
    if (bad !== undefined && bad.untilMs > nowMs) return { kind: 'rejected', reason: bad.reason, code: 'invalid' };

    if (nowMs - windowStartMs >= 60_000) {
      windowStartMs = nowMs;
      checksInWindow = 0;
    }
    if (checksInWindow >= ISSUER_CHECKS_PER_MINUTE || inFlight >= MAX_CONCURRENT_ISSUER_CHECKS) {
      return { kind: 'rejected', reason: 'too many token checks', code: 'unavailable' };
    }

    checksInWindow++;
    inFlight++;
    let answer: Result<ActiveToken, CheckFailure>;
    try {
      answer = await claims(token.value);
    } finally {
      inFlight--;
    }

    const refuse = (reason: string): AuthOutcome => {
      rememberBounded(refused, key, { reason, untilMs: nowMs + OPAQUE_NEGATIVE_CACHE_MS }, OPAQUE_CACHE_MAX);
      return { kind: 'rejected', reason, code: 'invalid' };
    };

    if (!answer.ok) {
      return answer.error.code === 'invalid'
        ? refuse(answer.error.reason)
        : { kind: 'rejected', reason: answer.error.reason, code: answer.error.code };
    }

    const principal = principalFromActiveToken(answer.value, options.config, Math.floor(nowMs / 1000));
    if (!principal.ok) return refuse(principal.error);

    const untilMs = Math.min(nowMs + OPAQUE_CACHE_MS, answer.value.exp * 1000);
    if (untilMs > nowMs) {
      rememberBounded(remembered, key, { principal: principal.value, untilMs }, OPAQUE_CACHE_MAX);
    }
    return { kind: 'authenticated', principal: principal.value };
  };
};

/** Google `ya29.` opaque token Auth Provider using POST `tokeninfo` (D48, D50, D51, I6). */
export const createGoogleTokeninfoProvider = (options: OpaqueProviderOptions): AuthProvider => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = options.tokeninfoUrl ?? GOOGLE_TOKENINFO_URL;
  return opaqueProvider(
    options,
    async (token) => {
      const body = await fetchJson(fetchImpl, url, {
        method: 'POST',
        body: new URLSearchParams({ access_token: token }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      if (!body.ok) {
        return err(
          body.error === 'HTTP 400' || body.error === 'HTTP 401'
            ? invalid('token not active')
            : unavailable('issuer unavailable'),
        );
      }
      const info = tokeninfoSchema.safeParse(body.value);
      if (!info.success) return err(unavailable('issuer answer unreadable'));
      return ok({
        aud: info.data.aud,
        ...(info.data.sub !== undefined ? { sub: info.data.sub } : {}),
        ...(info.data.email !== undefined ? { email: info.data.email } : {}),
        ...(info.data.email_verified !== undefined ? { emailVerified: info.data.email_verified } : {}),
        ...(info.data.iat !== undefined ? { iat: info.data.iat } : {}),
        exp: info.data.exp,
      });
    },
    (token) => token.startsWith('ya29.'),
  );
};

/** RFC 7662 opaque token introspection Auth Provider (e.g. `tsidp`) (D48, D50, D51, I6). */
export const createIntrospectionProvider = (options: OpaqueProviderOptions): AuthProvider => {
  const { config } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  let endpoint = config.introspectionEndpoint;
  const httpsOnly = (url: string): boolean => config.requireHttps !== true || url.startsWith('https://');

  const discover = async (): Promise<Result<string, CheckFailure>> => {
    if (endpoint !== undefined) {
      return httpsOnly(endpoint) ? ok(endpoint) : err(unavailable('issuer metadata unavailable'));
    }
    for (const url of discoveryUrls(config.issuer)) {
      if (!httpsOnly(url)) continue;
      const body = await fetchJson(fetchImpl, url);
      if (!body.ok) continue;
      const metadata = metadataSchema.safeParse(body.value);
      if (
        metadata.success &&
        metadata.data.issuer === config.issuer &&
        httpsOnly(metadata.data.introspection_endpoint)
      ) {
        endpoint = metadata.data.introspection_endpoint;
        return ok(endpoint);
      }
    }
    return err(unavailable('issuer metadata unavailable'));
  };

  const authorization =
    config.introspectionClientId !== undefined && options.clientSecret !== undefined
      ? {
          authorization: `Basic ${Buffer.from(
            `${encodeURIComponent(config.introspectionClientId)}:${encodeURIComponent(options.clientSecret)}`,
          ).toString('base64')}`,
        }
      : {};

  return opaqueProvider(
    options,
    async (token) => {
      const url = await discover();
      if (!url.ok) return url;
      const body = await fetchJson(fetchImpl, url.value, {
        method: 'POST',
        body: new URLSearchParams({ token, token_type_hint: 'access_token' }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...authorization },
      });
      if (!body.ok) return err(unavailable('issuer unavailable'));
      const answer = introspectionSchema.safeParse(body.value);
      if (!answer.success) return err(unavailable('issuer answer unreadable'));
      if (!answer.data.active) return err(invalid('token not active'));
      if (answer.data.exp === undefined) return err(invalid('missing exp'));
      return ok({
        aud: answer.data.aud,
        ...(answer.data.iss !== undefined ? { iss: answer.data.iss } : {}),
        ...(answer.data.sub !== undefined ? { sub: answer.data.sub } : {}),
        ...(answer.data.email !== undefined ? { email: answer.data.email } : {}),
        ...(answer.data.email_verified !== undefined ? { emailVerified: answer.data.email_verified } : {}),
        ...(answer.data.name !== undefined ? { name: answer.data.name } : {}),
        ...(answer.data.iat !== undefined ? { iat: answer.data.iat } : {}),
        exp: answer.data.exp,
      });
    },
    () => true,
  );
};
