import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AuthOutcome, AuthRequest, OAuthResourceConfig } from '../../access/nouns.ts';
import type { AuthenticateRequest } from '../../access/ports.ts';
import { MAX_TOKEN_LENGTH } from './jwt.ts';
import { algConfusionJwt, createSigningKey, type MockIssuer, signJwt, startMockIssuer, unsignedJwt } from './mock.ts';
import {
  createOAuthBearerProvider,
  discoveryUrls,
  JWKS_REFETCH_MIN_INTERVAL_MS,
  offlineAuthorizationServerMetadata,
  protectedResourceMetadata,
  wwwAuthenticateHeader,
} from './provider.ts';

const RESOURCE = 'https://mcp.example.test/mcp';
const START_MS = Date.UTC(2026, 11, 19, 12, 0, 0);

let issuer: MockIssuer;
let nowMs = START_MS;
const now = (): Date => new Date(nowMs);
const seconds = (): number => Math.floor(nowMs / 1000);

const configFor = (overrides: Partial<OAuthResourceConfig> = {}): OAuthResourceConfig => ({
  issuer: issuer.issuer,
  resource: RESOURCE,
  subjectClaim: 'sub',
  ...overrides,
});

const claims = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  iss: issuer.issuer,
  aud: RESOURCE,
  sub: 'user-123',
  name: 'Ada Lovelace',
  iat: seconds(),
  exp: seconds() + 300,
  ...overrides,
});

const bearer = (token: string): AuthRequest => ({ headers: { authorization: `Bearer ${token}` }, listener: 'tcp' });

const rejectedReason = (outcome: AuthOutcome): string | undefined =>
  outcome.kind === 'rejected' ? outcome.reason : undefined;

beforeAll(async () => {
  issuer = await startMockIssuer();
});

afterAll(async () => {
  await issuer.close();
});

beforeEach(() => {
  nowMs = START_MS;
  issuer.setFailing(false);
});

describe('createOAuthBearerProvider: which requests are its own', () => {
  const provider = (): AuthenticateRequest => createOAuthBearerProvider({ config: configFor(), now });

  test('no authorization header → not-mine', async () => {
    expect(await provider()({ headers: {}, listener: 'tcp' })).toEqual({ kind: 'not-mine' });
  });

  test('Basic scheme → not-mine', async () => {
    expect(await provider()({ headers: { authorization: 'Basic dXNlcjpwYXNz' }, listener: 'tcp' })).toEqual({
      kind: 'not-mine',
    });
  });

  test('Bearer with no token → rejected', async () => {
    expect(rejectedReason(await provider()({ headers: { authorization: 'Bearer' }, listener: 'tcp' }))).toBe(
      'malformed token',
    );
  });

  test('oversized token → rejected before any fetch', async () => {
    const before = issuer.jwksRequests() + issuer.discoveryRequests();
    const outcome = await provider()(bearer('a'.repeat(MAX_TOKEN_LENGTH + 1)));
    expect(rejectedReason(outcome)).toBe('token too large');
    expect(issuer.jwksRequests() + issuer.discoveryRequests()).toBe(before);
  });

  test('a token not shaped like a JWT is not mine: an introspecting provider may own it (D57)', async () => {
    expect(await provider()(bearer('not.a.jwt!'))).toEqual({ kind: 'not-mine' });
    expect(await provider()(bearer('ya29.opaque-google-token'))).toEqual({ kind: 'not-mine' });
  });

  test('a JWT-shaped token that does not parse → rejected', async () => {
    expect(rejectedReason(await provider()(bearer('abc.def.ghi')))).toBe('malformed token');
  });
});

describe('createOAuthBearerProvider: valid tokens', () => {
  test('RS256 token → authenticated, discovered via RFC 8414 metadata', async () => {
    const provider = createOAuthBearerProvider({ config: configFor(), now });
    const outcome = await provider(bearer(signJwt(issuer.rsa, claims())));
    expect(outcome).toEqual({
      kind: 'authenticated',
      principal: { provider: 'oauth', subject: 'user-123', display: 'Ada Lovelace' },
    });
  });

  test('ES256 token → authenticated', async () => {
    const provider = createOAuthBearerProvider({ config: configFor(), now });
    const outcome = await provider(bearer(signJwt(issuer.ec, claims({ name: undefined, email: 'ada@example.com' }))));
    expect(outcome).toEqual({
      kind: 'authenticated',
      principal: { provider: 'oauth', subject: 'user-123', display: 'ada@example.com' },
    });
  });

  test('aud as an array containing the resource → authenticated', async () => {
    const provider = createOAuthBearerProvider({ config: configFor(), now });
    const outcome = await provider(bearer(signJwt(issuer.rsa, claims({ aud: ['other', RESOURCE] }))));
    expect(outcome.kind).toBe('authenticated');
  });

  test('exp just past, within 60 s skew → authenticated', async () => {
    const provider = createOAuthBearerProvider({ config: configFor(), now });
    const outcome = await provider(bearer(signJwt(issuer.rsa, claims({ exp: seconds() - 30, nbf: seconds() + 30 }))));
    expect(outcome.kind).toBe('authenticated');
  });

  test('configured jwksUri is used without discovery', async () => {
    const before = issuer.discoveryRequests();
    const provider = createOAuthBearerProvider({ config: configFor({ jwksUri: issuer.jwksUri }), now });
    expect((await provider(bearer(signJwt(issuer.rsa, claims())))).kind).toBe('authenticated');
    expect(issuer.discoveryRequests()).toBe(before);
  });

  test('OpenID Connect discovery fallback', async () => {
    const oidc = await startMockIssuer({ discovery: 'openid' });
    try {
      const provider = createOAuthBearerProvider({
        config: { issuer: oidc.issuer, resource: RESOURCE, subjectClaim: 'sub' },
        now,
      });
      const token = signJwt(oidc.rsa, claims({ iss: oidc.issuer }));
      expect((await provider(bearer(token))).kind).toBe('authenticated');
    } finally {
      await oidc.close();
    }
  });

  test('email subject with email_verified true → subject is the email', async () => {
    const provider = createOAuthBearerProvider({ config: configFor({ subjectClaim: 'email' }), now });
    const outcome = await provider(
      bearer(signJwt(issuer.rsa, claims({ email: 'ada@example.com', email_verified: true }))),
    );
    expect(outcome).toEqual({
      kind: 'authenticated',
      principal: { provider: 'oauth', subject: 'ada@example.com', display: 'Ada Lovelace' },
    });
  });
});

describe('createOAuthBearerProvider: rejected tokens', () => {
  const check = async (token: string, config: OAuthResourceConfig = configFor()): Promise<string | undefined> =>
    rejectedReason(await createOAuthBearerProvider({ config, now })(bearer(token)));

  test('another issuer is not mine, so the next trusted issuer can check it (D51)', async () => {
    const provider = createOAuthBearerProvider({ config: configFor(), now });
    const foreign = signJwt(issuer.rsa, claims({ iss: 'https://evil.example' }));
    expect(await provider(bearer(foreign))).toEqual({ kind: 'not-mine' });
  });

  test('an extra accepted audience, such as a Google client id (D51)', async () => {
    const provider = createOAuthBearerProvider({ config: configFor({ audiences: ['client-123'] }), now });
    expect((await provider(bearer(signJwt(issuer.rsa, claims({ aud: 'client-123' }))))).kind).toBe('authenticated');
  });

  test('wrong aud', async () => {
    expect(await check(signJwt(issuer.rsa, claims({ aud: 'https://other.example/mcp' })))).toBe('wrong audience');
  });

  test('aud array without the resource', async () => {
    expect(await check(signJwt(issuer.rsa, claims({ aud: ['a', 'b'] })))).toBe('wrong audience');
  });

  test('expired beyond skew', async () => {
    expect(await check(signJwt(issuer.rsa, claims({ exp: seconds() - 61 })))).toBe('token expired');
  });

  test('missing exp', async () => {
    expect(await check(signJwt(issuer.rsa, claims({ exp: undefined })))).toBe('invalid claims');
  });

  test('nbf in the future beyond skew', async () => {
    expect(await check(signJwt(issuer.rsa, claims({ nbf: seconds() + 120 })))).toBe('token not yet valid');
  });

  test('iat in the future beyond skew', async () => {
    expect(await check(signJwt(issuer.rsa, claims({ iat: seconds() + 120 })))).toBe('token issued in the future');
  });

  test('bad signature (payload swapped after signing)', async () => {
    const good = signJwt(issuer.rsa, claims());
    const forged = signJwt(issuer.rsa, claims({ sub: 'admin' }));
    const [header, , signature] = good.split('.');
    const [, payload] = forged.split('.');
    expect(await check(`${header}.${payload}.${signature}`)).toBe('bad signature');
  });

  test('signed by a key the issuer does not publish, under a published kid', async () => {
    const stranger = createSigningKey('RS256', issuer.rsa.kid);
    expect(await check(signJwt(stranger, claims()))).toBe('bad signature');
  });

  test('alg none', async () => {
    expect(await check(unsignedJwt(claims(), issuer.rsa.kid))).toBe('unsupported alg');
  });

  test('HS256 with the public key as secret (alg confusion)', async () => {
    expect(await check(algConfusionJwt(issuer.rsa, claims()))).toBe('unsupported alg');
  });

  test('ES256 header on an RSA key', async () => {
    expect(await check(signJwt(issuer.rsa, claims(), { alg: 'ES256' }))).toBe('key does not fit alg');
  });

  test('email subject with email_verified false', async () => {
    const token = signJwt(issuer.rsa, claims({ email: 'ada@example.com', email_verified: false }));
    expect(await check(token, configFor({ subjectClaim: 'email' }))).toBe('email not verified');
  });

  test('email subject with no email claim', async () => {
    expect(await check(signJwt(issuer.rsa, claims()), configFor({ subjectClaim: 'email' }))).toBe('missing subject');
  });

  test('reason never includes the token', async () => {
    const token = signJwt(issuer.rsa, claims({ aud: 'https://other.example/mcp' }));
    const reason = await check(token);
    expect(reason).toBeDefined();
    expect(reason).not.toContain(token);
    expect(reason).not.toContain(token.split('.')[2] ?? '');
  });
});

describe('createOAuthBearerProvider: JWKS fetching', () => {
  test('keys are cached between requests', async () => {
    const provider = createOAuthBearerProvider({ config: configFor({ jwksUri: issuer.jwksUri }), now });
    const before = issuer.jwksRequests();
    await provider(bearer(signJwt(issuer.rsa, claims())));
    await provider(bearer(signJwt(issuer.ec, claims())));
    expect(issuer.jwksRequests()).toBe(before + 1);
  });

  test('cache expiry fetches the keys again', async () => {
    const provider = createOAuthBearerProvider({
      config: configFor({ jwksUri: issuer.jwksUri }),
      now,
      jwksCacheMs: 1_000,
    });
    const before = issuer.jwksRequests();
    await provider(bearer(signJwt(issuer.rsa, claims())));
    nowMs += 2_000;
    expect((await provider(bearer(signJwt(issuer.rsa, claims())))).kind).toBe('authenticated');
    expect(issuer.jwksRequests()).toBe(before + 2);
  });

  test('unknown kid refetches once (rotation works); another unknown kid within 30 s does not', async () => {
    const provider = createOAuthBearerProvider({ config: configFor({ jwksUri: issuer.jwksUri }), now });
    const start = issuer.jwksRequests();
    expect((await provider(bearer(signJwt(issuer.rsa, claims())))).kind).toBe('authenticated');
    expect(issuer.jwksRequests()).toBe(start + 1);

    const rotated = createSigningKey('ES256', 'ec-rotated');
    issuer.publish(rotated);
    nowMs += 1_000;
    expect((await provider(bearer(signJwt(rotated, claims())))).kind).toBe('authenticated');
    expect(issuer.jwksRequests()).toBe(start + 2);

    const unknown = createSigningKey('RS256', 'never-published');
    nowMs += 1_000;
    expect(rejectedReason(await provider(bearer(signJwt(unknown, claims()))))).toBe('unknown key');
    expect(rejectedReason(await provider(bearer(signJwt(unknown, claims()))))).toBe('unknown key');
    expect(issuer.jwksRequests()).toBe(start + 2);

    nowMs += JWKS_REFETCH_MIN_INTERVAL_MS;
    expect(rejectedReason(await provider(bearer(signJwt(unknown, claims()))))).toBe('unknown key');
    expect(issuer.jwksRequests()).toBe(start + 3);
  });

  test('issuer down → rejected, not thrown', async () => {
    issuer.setFailing(true);
    const provider = createOAuthBearerProvider({ config: configFor(), now });
    const outcome = await provider(bearer(signJwt(issuer.rsa, claims())));
    expect(outcome.kind).toBe('rejected');
    // The issuer being down is ours to retry, not the caller's to sign in again (D55).
    expect(outcome.kind === 'rejected' && outcome.code).toBe('unavailable');
  });

  test('fetch that throws → rejected, not thrown', async () => {
    const throwingFetch = Object.assign(
      async (): Promise<Response> => {
        throw new Error('connection refused');
      },
      { preconnect: fetch.preconnect },
    );
    const provider = createOAuthBearerProvider({ config: configFor(), now, fetchImpl: throwingFetch });
    expect(rejectedReason(await provider(bearer(signJwt(issuer.rsa, claims()))))).toBe('issuer metadata unavailable');
  });

  test('after a failed fetch, the next attempt waits 30 s', async () => {
    issuer.setFailing(true);
    const provider = createOAuthBearerProvider({ config: configFor({ jwksUri: issuer.jwksUri }), now });
    const before = issuer.jwksRequests();
    await provider(bearer(signJwt(issuer.rsa, claims())));
    issuer.setFailing(false);
    expect(rejectedReason(await provider(bearer(signJwt(issuer.rsa, claims()))))).toBe('keys unavailable');
    expect(issuer.jwksRequests()).toBe(before + 1);
    nowMs += JWKS_REFETCH_MIN_INTERVAL_MS;
    expect((await provider(bearer(signJwt(issuer.rsa, claims())))).kind).toBe('authenticated');
  });

  test('discovery metadata naming another issuer is not trusted', async () => {
    const provider = createOAuthBearerProvider({ config: configFor({ issuer: `${issuer.issuer}/` }), now });
    const token = signJwt(issuer.rsa, claims({ iss: `${issuer.issuer}/` }));
    expect(rejectedReason(await provider(bearer(token)))).toBe('issuer metadata unavailable');
  });
});

describe('discoveryUrls', () => {
  test('issuer without a path', () => {
    expect(discoveryUrls('https://auth.example')).toEqual([
      'https://auth.example/.well-known/oauth-authorization-server',
      'https://auth.example/.well-known/openid-configuration',
    ]);
  });

  test('issuer with a path', () => {
    expect(discoveryUrls('https://auth.example/tenant1')).toEqual([
      'https://auth.example/.well-known/oauth-authorization-server/tenant1',
      'https://auth.example/.well-known/openid-configuration/tenant1',
      'https://auth.example/tenant1/.well-known/openid-configuration',
    ]);
  });

  test('not a URL', () => {
    expect(discoveryUrls('not a url')).toEqual([]);
  });
});

describe('protectedResourceMetadata and wwwAuthenticateHeader', () => {
  test('RFC 9728 document', () => {
    expect(
      protectedResourceMetadata([
        { issuer: 'https://auth.example', resource: RESOURCE, subjectClaim: 'sub' },
        { issuer: 'https://accounts.google.com', resource: RESOURCE, subjectClaim: 'email' },
      ]),
    ).toEqual({
      resource: RESOURCE,
      authorization_servers: ['https://auth.example', 'https://accounts.google.com'],
      bearer_methods_supported: ['header'],
      scopes_supported: ['openid', 'email'],
    });
  });

  test('an offlineAccess issuer is published as this server (D60)', () => {
    const doc = protectedResourceMetadata([
      { issuer: 'https://accounts.google.com', resource: RESOURCE, subjectClaim: 'email', offlineAccess: true },
    ]);
    expect(doc.authorization_servers).toEqual(['https://mcp.example.test']);
  });

  test("this server's metadata is the issuer's, asking for a refresh token (D60)", () => {
    const google = {
      issuer: 'https://accounts.google.com',
      authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      token_endpoint: 'https://oauth2.googleapis.com/token',
      code_challenge_methods_supported: ['plain', 'S256'],
    };
    expect(offlineAuthorizationServerMetadata(google, 'https://mcp.example.test')).toEqual({
      ok: true,
      value: {
        ...google,
        issuer: 'https://mcp.example.test',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent',
      },
    });
    expect(offlineAuthorizationServerMetadata({ issuer: 'x' }, 'https://s').ok).toBe(false);
    expect(offlineAuthorizationServerMetadata({ authorization_endpoint: 'http://insecure/auth' }, 'https://s').ok).toBe(
      false,
    );
    expect(offlineAuthorizationServerMetadata(['not', 'an', 'object'], 'https://s').ok).toBe(false);
  });

  test('WWW-Authenticate without and with an error', () => {
    const url = 'https://mcp.example.test/.well-known/oauth-protected-resource';
    expect(wwwAuthenticateHeader(url)).toBe(`Bearer resource_metadata="${url}"`);
    expect(wwwAuthenticateHeader(url, 'invalid_token')).toBe(
      `Bearer resource_metadata="${url}", error="invalid_token"`,
    );
  });
});

describe('Public-mode token rules (D54, D55)', () => {
  test('a maximum lifetime needs iat and refuses longer tokens; a bad token is "invalid"', async () => {
    const provider = createOAuthBearerProvider({ config: configFor({ maxLifetimeSeconds: 3600 }), now });
    const long = await provider(bearer(signJwt(issuer.rsa, claims({ exp: seconds() + 3601 }))));
    expect(long).toEqual({ kind: 'rejected', reason: 'token lifetime too long', code: 'invalid' });
    expect(rejectedReason(await provider(bearer(signJwt(issuer.rsa, claims({ iat: undefined })))))).toBe('missing iat');
    expect((await provider(bearer(signJwt(issuer.rsa, claims({ exp: seconds() + 3600 }))))).kind).toBe('authenticated');
  });

  test('requireHttps refuses keys published at an http address', async () => {
    const provider = createOAuthBearerProvider({ config: configFor({ requireHttps: true }), now });
    const outcome = await provider(bearer(signJwt(issuer.rsa, claims())));
    expect(outcome).toEqual({ kind: 'rejected', reason: 'issuer metadata unavailable', code: 'unavailable' });
  });
});
