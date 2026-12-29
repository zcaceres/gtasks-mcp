/**
 * Auth Providers for opaque OAuth access tokens (D57): Google's, checked with Google's tokeninfo endpoint, and any
 * issuer's, checked with RFC 7662 introspection (tsidp). Both ask the issuer about each new token and remember a
 * valid answer briefly, so a busy client does not cost a call to the issuer per request.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AuthOutcome, AuthRequest, OAuthResourceConfig, Principal } from '../../access/nouns.ts';
import type { AuthenticateRequest } from '../../access/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';
import { CLOCK_SKEW_SECONDS, MAX_TOKEN_LENGTH } from './jwt.ts';
import { bearerToken, discoveryUrls, fetchJson, looksLikeJws } from './provider.ts';

/** Google's tokeninfo endpoint. */
export const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
/** How long a valid answer is remembered, at most (never past the token's own expiry). */
export const OPAQUE_CACHE_MS = 5 * 60_000;
/** How many remembered answers are kept; the oldest go first. */
export const OPAQUE_CACHE_MAX = 1000;
/** How long a token the issuer refused is refused again without asking (D59). */
export const OPAQUE_NEGATIVE_CACHE_MS = 60_000;
/** At most this many questions to the issuer per minute, whoever sends the tokens (D59). */
export const ISSUER_CHECKS_PER_MINUTE = 600;
/** At most this many questions to the issuer in flight at once (D59). */
export const MAX_CONCURRENT_ISSUER_CHECKS = 16;

/** Stores `value` under `key`, dropping the oldest entries past `max`, so the table never grows without bound. */
const rememberBounded = <V>(table: Map<string, V>, key: string, value: V, max: number): void => {
  table.delete(key);
  table.set(key, value);
  while (table.size > max) {
    const oldest = table.keys().next();
    if (oldest.done === true) break;
    table.delete(oldest.value);
  }
};

/** Why an issuer's answer did not authenticate: the token's fault, or ours (the issuer could not be asked). */
type CheckFailure = { readonly reason: string; readonly code: 'invalid' | 'unavailable' };

/** What the issuer said about an active token, in the claim names both checks share. */
type ActiveToken = {
  readonly aud: readonly string[];
  readonly iss?: string;
  readonly sub?: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly name?: string;
  readonly exp: number;
};

export type OpaqueProviderOptions = {
  readonly config: OAuthResourceConfig;
  readonly now: () => Date;
  readonly fetchImpl?: typeof fetch;
  /** The introspection client secret, read from `introspectionClientSecretFile` by the caller. */
  readonly clientSecret?: string;
  /** Google's tokeninfo URL; tests point it at a mock. */
  readonly tokeninfoUrl?: string;
};

const invalid = (reason: string): CheckFailure => ({ reason, code: 'invalid' });
const unavailable = (reason: string): CheckFailure => ({ reason, code: 'unavailable' });

/** The Principal an issuer's answer names (D52, D57), or why it does not count. */
export const principalFromActiveToken = (
  token: ActiveToken,
  config: OAuthResourceConfig,
  nowSeconds: number,
): Result<Principal, string> => {
  if (token.iss !== undefined && token.iss !== config.issuer) return err('wrong issuer');
  const accepted = [config.resource, ...(config.audiences ?? [])];
  if (!token.aud.some((aud) => accepted.includes(aud))) return err('wrong audience');
  if (token.exp <= nowSeconds - CLOCK_SKEW_SECONDS) return err('token expired');
  const subject = config.subjectClaim === 'email' ? token.email : token.sub;
  if (subject === undefined || subject.length === 0) return err('missing subject');
  if (config.subjectClaim === 'email' && token.emailVerified === false) return err('email not verified');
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
  exp: numberish.optional(),
});

const metadataSchema = z.object({ issuer: z.string(), introspection_endpoint: z.string().url() });

/** The opaque bearer token of a request, or what to answer instead. */
const opaqueToken = (request: AuthRequest): Result<string, AuthOutcome> => {
  const token = bearerToken(request.headers.authorization);
  if (token === undefined) return err({ kind: 'not-mine' });
  if (!token.ok) return err({ kind: 'rejected', reason: token.error, code: 'invalid' });
  if (token.value.length > MAX_TOKEN_LENGTH)
    return err({ kind: 'rejected', reason: 'token too large', code: 'invalid' });
  if (looksLikeJws(token.value)) return err({ kind: 'not-mine' });
  return ok(token.value);
};

/** Wraps a check with the shared token handling and a short memory of valid answers. */
const opaqueProvider = (
  options: OpaqueProviderOptions,
  claims: (token: string) => Promise<Result<ActiveToken, CheckFailure>>,
  isMine: (token: string) => boolean,
): AuthenticateRequest => {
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
    // Made-up tokens must not turn this server into a flood of calls to the issuer (D59).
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
    rememberBounded(
      remembered,
      key,
      { principal: principal.value, untilMs: Math.min(nowMs + OPAQUE_CACHE_MS, answer.value.exp * 1000) },
      OPAQUE_CACHE_MAX,
    );
    return { kind: 'authenticated', principal: principal.value };
  };
};

/**
 * Google access tokens (D57): `ya29.` tokens, checked with tokeninfo. Their `aud` is your OAuth client id, so the
 * issuer's `audiences` must list it (D51).
 */
export const createGoogleTokeninfoProvider = (options: OpaqueProviderOptions): AuthenticateRequest => {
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
      if (!body.ok)
        return err(body.error === 'HTTP 400' ? invalid('token not active') : unavailable('issuer unavailable'));
      const info = tokeninfoSchema.safeParse(body.value);
      if (!info.success) return err(unavailable('issuer answer unreadable'));
      return ok({
        aud: info.data.aud,
        ...(info.data.sub !== undefined ? { sub: info.data.sub } : {}),
        ...(info.data.email !== undefined ? { email: info.data.email } : {}),
        // Google states email_verified whenever it gives an email; its absence is not taken as yes (D59).
        emailVerified: info.data.email_verified === true,
        exp: info.data.exp,
      });
    },
    (token) => token.startsWith('ya29.'),
  );
};

/**
 * Any issuer's opaque tokens, checked with RFC 7662 introspection (D57), as tsidp issues them. The endpoint is
 * configured or discovered from the issuer's metadata; an answer without `exp` or without this server in `aud` is
 * refused, since MCP requires every token to be meant for this server.
 */
export const createIntrospectionProvider = (options: OpaqueProviderOptions): AuthenticateRequest => {
  const { config } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  let endpoint = config.introspectionEndpoint;
  const httpsOnly = (url: string): boolean => config.requireHttps !== true || url.startsWith('https://');

  const discover = async (): Promise<Result<string, CheckFailure>> => {
    if (endpoint !== undefined)
      return httpsOnly(endpoint) ? ok(endpoint) : err(unavailable('issuer metadata unavailable'));
    for (const url of discoveryUrls(config.issuer)) {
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
        exp: answer.data.exp,
      });
    },
    () => true,
  );
};
