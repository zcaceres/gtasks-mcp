import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AuthOutcome, AuthRequest, OAuthResourceConfig } from '../../access/nouns.ts';
import type { AuthProvider } from '../../access/ports.ts';
import { MAX_TOKEN_LENGTH } from './jwt.ts';
import { algConfusionJwt, createSigningKey, type MockIssuer, signJwt, startMockIssuer, unsignedJwt } from './mock.ts';
import {
  createOAuthBearerProvider,
  createOfflineMetadataLoader,
  discoveryUrls,
  fetchJson,
  JWKS_REFETCH_MIN_INTERVAL_MS,
  MAX_ISSUER_RESPONSE_BYTES,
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

const bearer = (token: string): AuthRequest => ({ headers: { authorization: `Bearer ${token}` }, listener: 'unix' });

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

describe('createOAuthBearerProvider: routing, verification, and attacks (SH-7, D48, D50)', () => {
  const provider = (): AuthProvider => createOAuthBearerProvider({ config: configFor(), now });

  test('ignores missing/Basic/opaque headers and rejects malformed or oversized bearer tokens', async () => {
    expect(await provider()({ headers: {}, listener: 'unix' })).toEqual({ kind: 'not-mine' });
    expect(await provider()({ headers: { authorization: 'Basic dXNlcjpwYXNz' }, listener: 'unix' })).toEqual({
      kind: 'not-mine',
    });
    expect(await provider()(bearer('ya29.opaque-google-token'))).toEqual({ kind: 'not-mine' });
    expect(rejectedReason(await provider()({ headers: { authorization: 'Bearer' }, listener: 'unix' }))).toBe(
      'malformed token',
    );
    expect(rejectedReason(await provider()(bearer('abc.def.ghi')))).toBe('malformed token');

    const before = issuer.jwksRequests() + issuer.discoveryRequests();
    expect(rejectedReason(await provider()(bearer('a'.repeat(MAX_TOKEN_LENGTH + 1))))).toBe('token too large');
    expect(issuer.jwksRequests() + issuer.discoveryRequests()).toBe(before);
  });

  test('verifies RS256 and ES256 tokens via RFC 8414, OIDC discovery, or jwksUri, and enforces strict email_verified', async () => {
    const p = createOAuthBearerProvider({ config: configFor(), now });
    expect(await p(bearer(signJwt(issuer.rsa, claims())))).toEqual({
      kind: 'authenticated',
      principal: { provider: 'oauth', subject: 'user-123', display: 'Ada Lovelace' },
    });
    expect((await p(bearer(signJwt(issuer.ec, claims({ aud: ['other', RESOURCE] }))))).kind).toBe('authenticated');

    const oidc = await startMockIssuer({ discovery: 'openid' });
    try {
      const oidcProvider = createOAuthBearerProvider({
        config: { issuer: oidc.issuer, resource: RESOURCE, subjectClaim: 'email' },
        now,
      });
      const verified = signJwt(oidc.rsa, claims({ iss: oidc.issuer, email: 'Ada@Example.com', email_verified: true }));
      expect(await oidcProvider(bearer(verified))).toEqual({
        kind: 'authenticated',
        principal: { provider: 'oauth', subject: 'ada@example.com', display: 'Ada Lovelace' },
      });
      const omitted = signJwt(oidc.rsa, claims({ iss: oidc.issuer, email: 'Ada@Example.com' }));
      expect(rejectedReason(await oidcProvider(bearer(omitted)))).toBe('email not verified');
    } finally {
      await oidc.close();
    }
  });

  test('rejects alg none, HS256 alg confusion, bad signatures, wrong aud, expired, and foreign issuer returns not-mine', async () => {
    const check = async (token: string, cfg: OAuthResourceConfig = configFor()): Promise<string | undefined> =>
      rejectedReason(await createOAuthBearerProvider({ config: cfg, now })(bearer(token)));

    const foreign = signJwt(issuer.rsa, claims({ iss: 'https://other.example' }));
    expect(await createOAuthBearerProvider({ config: configFor(), now })(bearer(foreign))).toEqual({
      kind: 'not-mine',
    });
    expect(await check(unsignedJwt(claims(), issuer.rsa.kid))).toBe('unsupported alg');
    expect(await check(algConfusionJwt(issuer.rsa, claims()))).toBe('unsupported alg');
    expect(await check(signJwt(issuer.rsa, claims(), { alg: 'ES256' }))).toBe('key does not fit alg');
    expect(await check(signJwt(issuer.rsa, claims({ aud: 'https://other.example/mcp' })))).toBe('wrong audience');
    expect(await check(signJwt(issuer.rsa, claims({ exp: seconds() - 61 })))).toBe('token expired');
    expect(
      await check(signJwt(issuer.rsa, claims({ exp: seconds() + 3601 })), configFor({ maxLifetimeSeconds: 3600 })),
    ).toBe('token lifetime too long');
    expect(await check(signJwt(issuer.rsa, claims({ iat: undefined })), configFor({ maxLifetimeSeconds: 3600 }))).toBe(
      'missing iat',
    );
    const stranger = createSigningKey('RS256', issuer.rsa.kid);
    expect(await check(signJwt(stranger, claims()))).toBe('bad signature');
  });

  test('caches JWKS, rotates on unknown kid with 30s throttle, and returns unavailable on issuer outage', async () => {
    const p = createOAuthBearerProvider({ config: configFor({ jwksUri: issuer.jwksUri }), now });
    const start = issuer.jwksRequests();
    expect((await p(bearer(signJwt(issuer.rsa, claims())))).kind).toBe('authenticated');
    expect((await p(bearer(signJwt(issuer.ec, claims())))).kind).toBe('authenticated');
    expect(issuer.jwksRequests()).toBe(start + 1);

    const rotated = createSigningKey('ES256', 'ec-rotated');
    issuer.publish(rotated);
    nowMs += 1_000;
    expect((await p(bearer(signJwt(rotated, claims())))).kind).toBe('authenticated');
    expect(issuer.jwksRequests()).toBe(start + 2);

    const unknown = createSigningKey('RS256', 'never-published');
    expect(rejectedReason(await p(bearer(signJwt(unknown, claims()))))).toBe('unknown key');
    expect(issuer.jwksRequests()).toBe(start + 2);
    nowMs += JWKS_REFETCH_MIN_INTERVAL_MS;
    expect(rejectedReason(await p(bearer(signJwt(unknown, claims()))))).toBe('unknown key');
    expect(issuer.jwksRequests()).toBe(start + 3);

    issuer.setFailing(true);
    const outage = await createOAuthBearerProvider({ config: configFor(), now })(bearer(signJwt(issuer.rsa, claims())));
    expect(outage.kind === 'rejected' && outage.code).toBe('unavailable');
  });
});

describe('fetchJson safety, RFC 9728 metadata, and deduplicated/backed-off offlineAccess loader (D48, D49, D50)', () => {
  test('fetchJson enforces redirect: error and aborts oversized responses by byte count', async () => {
    let seenRedirect: RequestInit['redirect'];
    const spyFetch = Object.assign(
      async (_input: string | URL | Request, init?: RequestInit) => {
        seenRedirect = init?.redirect;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
      { preconnect: () => {} },
    );
    expect(await fetchJson(spyFetch, 'https://idp.example/meta')).toEqual({ ok: true, value: { ok: true } });
    expect(seenRedirect).toBe('error');

    const hugeFetch = Object.assign(
      async () => new Response('x'.repeat(MAX_ISSUER_RESPONSE_BYTES + 10), { status: 200 }),
      { preconnect: () => {} },
    );
    expect(await fetchJson(hugeFetch, 'https://idp.example/huge')).toEqual({ ok: false, error: 'response too large' });
  });

  test('discoveryUrls, protectedResourceMetadata, offlineAuthorizationServerMetadata (with issuer check), and wwwAuthenticateHeader', () => {
    expect(discoveryUrls('https://auth.example/tenant1')).toEqual([
      'https://auth.example/.well-known/oauth-authorization-server/tenant1',
      'https://auth.example/.well-known/openid-configuration/tenant1',
      'https://auth.example/tenant1/.well-known/openid-configuration',
    ]);
    expect(
      protectedResourceMetadata([
        { issuer: 'https://accounts.google.com', resource: RESOURCE, subjectClaim: 'email', offlineAccess: true },
      ]),
    ).toEqual({
      resource: RESOURCE,
      authorization_servers: ['https://mcp.example.test'],
      bearer_methods_supported: ['header'],
      scopes_supported: ['openid', 'email'],
    });

    const google = {
      issuer: 'https://accounts.google.com',
      authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      token_endpoint: 'https://oauth2.googleapis.com/token',
    };
    expect(
      offlineAuthorizationServerMetadata(google, 'https://mcp.example.test', 'https://accounts.google.com'),
    ).toEqual({
      ok: true,
      value: {
        ...google,
        issuer: 'https://mcp.example.test',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent',
      },
    });
    expect(
      offlineAuthorizationServerMetadata(
        { ...google, issuer: 'https://evil.example' },
        'https://mcp.example.test',
        'https://accounts.google.com',
      ).ok,
    ).toBe(false);
    expect(
      wwwAuthenticateHeader('https://mcp.example.test/.well-known/oauth-protected-resource', 'invalid_token'),
    ).toBe(
      'Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource", error="invalid_token"',
    );
  });

  test('createOfflineMetadataLoader deduplicates concurrent cold fetches and backs off after failures (D49)', async () => {
    let calls = 0;
    let shouldFail = false;
    let releaseFirst: (() => void) | undefined;
    const fakeFetch = Object.assign(
      async () => {
        calls++;
        if (shouldFail) return new Response('err', { status: 500 });
        if (calls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return new Response(
          JSON.stringify({
            issuer: 'https://accounts.google.com',
            authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
          }),
          { status: 200 },
        );
      },
      { preconnect: () => {} },
    );

    const loader = createOfflineMetadataLoader({
      config: { issuer: 'https://accounts.google.com', resource: RESOURCE, subjectClaim: 'email', offlineAccess: true },
      now,
      fetchImpl: fakeFetch,
    });
    const p1 = loader();
    const p2 = loader();
    await new Promise((r) => setTimeout(r, 5));
    releaseFirst?.();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok && r2.ok).toBe(true);
    expect(calls).toBe(1);

    // Failure backoff: a second call within 30s does not hit upstream again
    shouldFail = true;
    let failCalls = 0;
    const failingLoader = createOfflineMetadataLoader({
      config: { issuer: 'https://accounts.google.com', resource: RESOURCE, subjectClaim: 'email', offlineAccess: true },
      now,
      fetchImpl: Object.assign(
        async () => {
          failCalls++;
          return new Response('down', { status: 500 });
        },
        { preconnect: () => {} },
      ),
    });
    expect((await failingLoader()).ok).toBe(false);
    const afterFirstFailure = failCalls;
    expect((await failingLoader()).ok).toBe(false);
    expect(failCalls).toBe(afterFirstFailure);
    nowMs += JWKS_REFETCH_MIN_INTERVAL_MS;
    expect((await failingLoader()).ok).toBe(false);
    expect(failCalls).toBeGreaterThan(afterFirstFailure);
  });
});
