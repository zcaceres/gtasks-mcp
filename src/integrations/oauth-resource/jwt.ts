/**
 * Pure JWT (compact JWS) verification for the OAuth 2.1 bearer-token Auth Provider (D48, D50): parses compact JWS,
 * validates signing keys (RS256/ES256 only), verifies signatures with `node:crypto`, and checks claims.
 */
import { createPublicKey, type KeyObject, verify } from 'node:crypto';
import { z } from 'zod';
import type { OAuthResourceConfig, Principal } from '../../access/nouns.ts';
import { err, ok, type Result } from '../../shared/types.ts';

/** Maximum accepted bearer token length before parsing or crypto (D48). */
export const MAX_TOKEN_LENGTH = 8 * 1024;
/** Allowed clock skew in seconds for `exp`, `nbf`, and `iat` (D48). */
export const CLOCK_SKEW_SECONDS = 60;
/** Minimum RSA modulus size accepted for RS256. */
export const MIN_RSA_MODULUS_BITS = 2048;

/** Allowed asymmetric JWS algorithms (blocks `none` and HMAC alg-confusion attacks). */
export type JwsAlg = 'RS256' | 'ES256';

export type JwsHeader = { readonly alg: JwsAlg; readonly kid?: string };

/** Decoded compact JWS prior to signature and claims verification. */
export type ParsedJws = {
  readonly header: JwsHeader;
  readonly payload: unknown;
  readonly signingInput: string;
  readonly signature: Buffer;
};

const BASE64URL = /^[A-Za-z0-9_-]*$/;

const headerSchema = z.object({
  alg: z.string(),
  kid: z.string().min(1).optional(),
  crit: z.unknown().optional(),
});

const rsaJwkSchema = z.object({
  kty: z.literal('RSA'),
  kid: z.string().optional(),
  use: z.string().optional(),
  alg: z.string().optional(),
  n: z.string().min(1),
  e: z.string().min(1),
});

const ecJwkSchema = z.object({
  kty: z.literal('EC'),
  kid: z.string().optional(),
  use: z.string().optional(),
  alg: z.string().optional(),
  crv: z.string(),
  x: z.string().min(1),
  y: z.string().min(1),
});

const jwkSchema = z.discriminatedUnion('kty', [rsaJwkSchema, ecJwkSchema]);

/** Public signing key parsed from an issuer's JWKS. */
export type PublicJwk = Readonly<z.infer<typeof jwkSchema>>;

const jwksSchema = z.object({ keys: z.array(z.unknown()) });

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  nbf: z.number().optional(),
  iat: z.number().optional(),
  sub: z.string().optional(),
  email: z.string().optional(),
  email_verified: z.union([z.boolean(), z.string()]).optional(),
  name: z.string().optional(),
});

const decodeSegment = (segment: string): Result<Buffer, string> =>
  segment.length > 0 && BASE64URL.test(segment) ? ok(Buffer.from(segment, 'base64url')) : err('malformed token');

const parseJson = (bytes: Buffer): Result<unknown, string> => {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    return ok(value);
  } catch {
    return err('malformed token');
  }
};

const toAlg = (alg: string): JwsAlg | undefined => {
  switch (alg) {
    case 'RS256':
    case 'ES256':
      return alg;
    default:
      return undefined;
  }
};

/** Splits and decodes a compact JWS, refusing oversized tokens, `crit`, `none`, and HMAC algorithms (D48). */
export const parseJws = (token: string): Result<ParsedJws, string> => {
  if (token.length > MAX_TOKEN_LENGTH) {
    return err('token too large');
  }
  const parts = token.split('.');
  const [headerPart, payloadPart, signaturePart] = parts;
  if (parts.length !== 3 || headerPart === undefined || payloadPart === undefined || signaturePart === undefined) {
    return err('malformed token');
  }
  const headerBytes = decodeSegment(headerPart);
  if (!headerBytes.ok) return headerBytes;
  const headerJson = parseJson(headerBytes.value);
  if (!headerJson.ok) return headerJson;
  const header = headerSchema.safeParse(headerJson.value);
  if (!header.success) {
    return err('malformed token');
  }
  if (header.data.crit !== undefined) {
    return err('unsupported token');
  }
  const alg = toAlg(header.data.alg);
  if (alg === undefined) {
    return err('unsupported alg');
  }
  const payloadBytes = decodeSegment(payloadPart);
  if (!payloadBytes.ok) return payloadBytes;
  const signature = decodeSegment(signaturePart);
  if (!signature.ok) return signature;
  const payload = parseJson(payloadBytes.value);
  if (!payload.ok) return payload;
  return ok({
    header: { alg, ...(header.data.kid !== undefined ? { kid: header.data.kid } : {}) },
    payload: payload.value,
    signingInput: `${headerPart}.${payloadPart}`,
    signature: signature.value,
  });
};

/** Extracts signing keys (`use === undefined || use === 'sig'`) from a JWKS document, skipping unrelated keys. */
export const parseJwks = (body: unknown): Result<readonly PublicJwk[], string> => {
  const jwks = jwksSchema.safeParse(body);
  if (!jwks.success) {
    return err('invalid JWKS');
  }
  const keys: PublicJwk[] = [];
  for (const candidate of jwks.data.keys) {
    const key = jwkSchema.safeParse(candidate);
    if (key.success && (key.data.use === undefined || key.data.use === 'sig')) {
      keys.push(key.data);
    }
  }
  return ok(keys);
};

/** Selects a JWK by `kid`, or the sole key when `kid` is absent. */
export const selectKey = (keys: readonly PublicJwk[], kid: string | undefined): PublicJwk | undefined => {
  if (kid !== undefined) {
    return keys.find((key) => key.kid === kid);
  }
  const [only, ...rest] = keys;
  return rest.length === 0 ? only : undefined;
};

const importKey = (jwk: PublicJwk): Result<KeyObject, string> => {
  try {
    const key =
      jwk.kty === 'RSA'
        ? createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' })
        : createPublicKey({ key: { kty: 'EC', crv: jwk.crv, x: jwk.x, y: jwk.y }, format: 'jwk' });
    return ok(key);
  } catch {
    return err('invalid key');
  }
};

/** Imports a JWK as a `KeyObject` only when its key type, curve/modulus, and `alg` match the JWS header. */
export const keyForAlg = (alg: JwsAlg, jwk: PublicJwk): Result<KeyObject, string> => {
  if (jwk.alg !== undefined && jwk.alg !== alg) {
    return err('key does not fit alg');
  }
  const key = importKey(jwk);
  if (!key.ok) return key;
  const details = key.value.asymmetricKeyDetails;
  switch (alg) {
    case 'RS256':
      return jwk.kty === 'RSA' &&
        key.value.asymmetricKeyType === 'rsa' &&
        (details?.modulusLength ?? 0) >= MIN_RSA_MODULUS_BITS
        ? key
        : err('key does not fit alg');
    case 'ES256':
      return jwk.kty === 'EC' && key.value.asymmetricKeyType === 'ec' && details?.namedCurve === 'prime256v1'
        ? key
        : err('key does not fit alg');
    default:
      return alg satisfies never;
  }
};

/** Verifies the JWS signature under the selected public key. */
export const signatureVerifies = (jws: ParsedJws, key: KeyObject): boolean => {
  const data = Buffer.from(jws.signingInput, 'ascii');
  try {
    switch (jws.header.alg) {
      case 'RS256':
        return verify('sha256', data, key, jws.signature);
      case 'ES256':
        return jws.signature.length === 64 && verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, jws.signature);
      default:
        return jws.header.alg satisfies never;
    }
  } catch {
    return false;
  }
};

const isExplicitlyVerified = (value: boolean | string | undefined): boolean => value === true || value === 'true';
const isExplicitlyUnverified = (value: boolean | string | undefined): boolean => value === false || value === 'false';

/**
 * Validates JWT claims and maps them to a Principal (D48, D50). Requires explicit `email_verified === true` when
 * `subjectClaim` is `'email'` unless `config.allowUnverifiedEmail === true` (explicit `false` is always refused),
 * and lowercases email subjects for case-insensitive matching.
 */
export const checkClaims = (
  payload: unknown,
  config: OAuthResourceConfig,
  nowSeconds: number,
): Result<Principal, string> => {
  const parsed = claimsSchema.safeParse(payload);
  if (!parsed.success) {
    return err('invalid claims');
  }
  const claims = parsed.data;
  if (claims.iss !== config.issuer) {
    return err('wrong issuer');
  }
  const audiences = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
  const accepted = [config.resource, ...(config.audiences ?? [])];
  if (!audiences.some((aud) => accepted.includes(aud))) {
    return err('wrong audience');
  }
  if (claims.exp <= nowSeconds - CLOCK_SKEW_SECONDS) {
    return err('token expired');
  }
  if (claims.nbf !== undefined && claims.nbf > nowSeconds + CLOCK_SKEW_SECONDS) {
    return err('token not yet valid');
  }
  if (claims.iat !== undefined && claims.iat > nowSeconds + CLOCK_SKEW_SECONDS) {
    return err('token issued in the future');
  }
  if (config.maxLifetimeSeconds !== undefined) {
    if (claims.iat === undefined) return err('missing iat');
    if (claims.exp - claims.iat > config.maxLifetimeSeconds) return err('token lifetime too long');
  }

  if (config.subjectClaim === 'email') {
    const rawEmail = claims.email?.trim();
    if (rawEmail === undefined || rawEmail.length === 0) {
      return err('missing subject');
    }
    if (isExplicitlyUnverified(claims.email_verified)) {
      return err('email not verified');
    }
    if (config.allowUnverifiedEmail !== true && !isExplicitlyVerified(claims.email_verified)) {
      return err('email not verified');
    }
    const subject = rawEmail.toLowerCase();
    const display = claims.name ?? subject;
    return ok({ provider: 'oauth', subject, display });
  }

  const subject = claims.sub;
  if (subject === undefined || subject.length === 0) {
    return err('missing subject');
  }
  const display = claims.name ?? claims.email;
  return ok({ provider: 'oauth', subject, ...(display !== undefined ? { display } : {}) });
};
