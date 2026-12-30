import { describe, expect, test } from 'bun:test';
import type { AuthOutcome, AuthRequest, OAuthResourceConfig } from '../../access/nouns.ts';
import { createGoogleTokeninfoProvider, createIntrospectionProvider, ISSUER_CHECKS_PER_MINUTE } from './opaque.ts';

const NOW = new Date('2026-12-19T12:00:00.000Z');
const nowSeconds = Math.floor(NOW.getTime() / 1000);
const now = (): Date => NOW;
const RESOURCE = 'https://gtasks.example.ts.net/mcp';
const bearer = (token: string): AuthRequest => ({ headers: { authorization: `Bearer ${token}` }, listener: 'unix' });

type Call = { readonly url: string; readonly body: string; readonly authorization: string | undefined };

const fakeFetch = (answers: Record<string, { status: number; body: unknown } | 'network-error'>) => {
  const calls: Call[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      body: typeof init?.body === 'string' ? init.body : '',
      authorization: headers.get('authorization') ?? undefined,
    });
    const answer = answers[url];
    if (answer === undefined || answer === 'network-error') throw new Error('network down');
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  };
  return { calls, fetchImpl: Object.assign(impl, { preconnect: () => {} }) };
};

const google: OAuthResourceConfig = {
  issuer: 'https://accounts.google.com',
  resource: RESOURCE,
  audiences: ['client-123.apps.googleusercontent.com'],
  subjectClaim: 'email',
  tokenCheck: 'google-tokeninfo',
};
const TOKENINFO = 'https://oauth2.googleapis.com/tokeninfo';
const goodInfo = {
  aud: 'client-123.apps.googleusercontent.com',
  sub: '1099',
  email: 'Alice@Example.com',
  email_verified: 'true',
  iat: String(nowSeconds),
  exp: String(nowSeconds + 3000),
};

describe('Google tokeninfo provider (SH-7, SH-8, D48, D50, D51)', () => {
  test('verifies ya29 token via POST body, lowercases verified email, and caches answer', async () => {
    const { calls, fetchImpl } = fakeFetch({ [TOKENINFO]: { status: 200, body: goodInfo } });
    const provider = createGoogleTokeninfoProvider({ config: google, now, fetchImpl });
    const expected: AuthOutcome = {
      kind: 'authenticated',
      principal: { provider: 'oauth', subject: 'alice@example.com', display: 'alice@example.com' },
    };
    expect(await provider(bearer('ya29.abc'))).toEqual(expected);
    expect(await provider(bearer('ya29.abc'))).toEqual(expected);
    expect(calls.length).toBe(1);
    expect(calls[0]?.url).toBe(TOKENINFO);
    expect(calls[0]?.body).toBe('access_token=ya29.abc');
  });

  test('claims only ya29 opaque tokens', async () => {
    const { fetchImpl } = fakeFetch({});
    const provider = createGoogleTokeninfoProvider({ config: google, now, fetchImpl });
    expect(await provider(bearer('opaque-from-tsidp'))).toEqual({ kind: 'not-mine' });
    expect(await provider(bearer('aaa.bbb.ccc'))).toEqual({ kind: 'not-mine' });
    expect(await provider({ headers: {}, listener: 'unix' })).toEqual({ kind: 'not-mine' });
  });

  test('refuses wrong aud, unverified or omitted email_verified, expired, 400/401, and enforces maxLifetimeSeconds', async () => {
    const outcome = async (body: unknown, status = 200, extra: Partial<OAuthResourceConfig> = {}) =>
      createGoogleTokeninfoProvider({
        config: { ...google, ...extra },
        now,
        fetchImpl: fakeFetch({ [TOKENINFO]: { status, body } }).fetchImpl,
      })(bearer('ya29.x'));
    expect(await outcome({ ...goodInfo, aud: 'someone-else' })).toEqual({
      kind: 'rejected',
      reason: 'wrong audience',
      code: 'invalid',
    });
    expect(await outcome({ ...goodInfo, email_verified: 'false' })).toEqual({
      kind: 'rejected',
      reason: 'email not verified',
      code: 'invalid',
    });
    const { email_verified: _, ...unstated } = goodInfo;
    expect(await outcome(unstated)).toEqual({
      kind: 'rejected',
      reason: 'email not verified',
      code: 'invalid',
    });
    expect(await outcome({ ...goodInfo, exp: String(nowSeconds - 120) })).toEqual({
      kind: 'rejected',
      reason: 'token expired',
      code: 'invalid',
    });
    expect(await outcome({ ...goodInfo, exp: String(nowSeconds + 7200) }, 200, { maxLifetimeSeconds: 3600 })).toEqual({
      kind: 'rejected',
      reason: 'token lifetime too long',
      code: 'invalid',
    });
    expect(await outcome({ error: 'invalid_token' }, 400)).toEqual({
      kind: 'rejected',
      reason: 'token not active',
      code: 'invalid',
    });
    expect(await outcome({ error: 'invalid_token' }, 401)).toEqual({
      kind: 'rejected',
      reason: 'token not active',
      code: 'invalid',
    });
  });

  test('negatively caches refused tokens and caps issuer checks per minute (D51)', async () => {
    const { calls, fetchImpl } = fakeFetch({ [TOKENINFO]: { status: 400, body: { error: 'invalid_token' } } });
    const provider = createGoogleTokeninfoProvider({ config: google, now, fetchImpl });
    const refused: AuthOutcome = { kind: 'rejected', reason: 'token not active', code: 'invalid' };
    expect(await provider(bearer('ya29.made-up'))).toEqual(refused);
    expect(await provider(bearer('ya29.made-up'))).toEqual(refused);
    expect(calls.length).toBe(1);

    const flood = fakeFetch({ [TOKENINFO]: { status: 400, body: { error: 'invalid_token' } } });
    const floodProvider = createGoogleTokeninfoProvider({ config: google, now, fetchImpl: flood.fetchImpl });
    for (let i = 0; i < ISSUER_CHECKS_PER_MINUTE; i++) await floodProvider(bearer(`ya29.guess-${i}`));
    expect(await floodProvider(bearer('ya29.one-more'))).toEqual({
      kind: 'rejected',
      reason: 'too many token checks',
      code: 'unavailable',
    });
    expect(flood.calls.length).toBe(ISSUER_CHECKS_PER_MINUTE);
  });

  test('unreachable Google returns unavailable (503)', async () => {
    const provider = createGoogleTokeninfoProvider({
      config: google,
      now,
      fetchImpl: fakeFetch({ [TOKENINFO]: 'network-error' }).fetchImpl,
    });
    expect(await provider(bearer('ya29.x'))).toEqual({
      kind: 'rejected',
      reason: 'issuer unavailable',
      code: 'unavailable',
    });
  });
});

const tsidp: OAuthResourceConfig = {
  issuer: 'https://idp.example.ts.net',
  resource: RESOURCE,
  subjectClaim: 'email',
  tokenCheck: 'introspection',
  introspectionClientId: 'gtasks',
};
const METADATA = 'https://idp.example.ts.net/.well-known/oauth-authorization-server';
const INTROSPECT = 'https://idp.example.ts.net/introspect';
const active = {
  active: true,
  iss: tsidp.issuer,
  aud: [RESOURCE],
  email: 'Alice@Example.com',
  email_verified: true,
  iat: nowSeconds,
  exp: nowSeconds + 300,
};

describe('RFC 7662 introspection provider (SH-7, SH-8, D48, D50)', () => {
  test('discovers endpoint, sends Basic auth, requires explicit email_verified unless allowUnverifiedEmail is set', async () => {
    const { calls, fetchImpl } = fakeFetch({
      [METADATA]: { status: 200, body: { issuer: tsidp.issuer, introspection_endpoint: INTROSPECT } },
      [INTROSPECT]: { status: 200, body: active },
    });
    const provider = createIntrospectionProvider({ config: tsidp, now, fetchImpl, clientSecret: 's3cret' });
    expect(await provider(bearer('opaque-1'))).toEqual({
      kind: 'authenticated',
      principal: { provider: 'oauth', subject: 'alice@example.com', display: 'alice@example.com' },
    });
    const call = calls.find((c) => c.url === INTROSPECT);
    expect(call?.body).toBe('token=opaque-1&token_type_hint=access_token');
    expect(call?.authorization).toBe(`Basic ${Buffer.from('gtasks:s3cret').toString('base64')}`);

    // Omitted email_verified is refused by default (D48), and accepted only with explicit allowUnverifiedEmail: true
    const { email_verified: _, ...omitted } = active;
    const strict = createIntrospectionProvider({
      config: { ...tsidp, introspectionEndpoint: INTROSPECT },
      now,
      fetchImpl: fakeFetch({ [INTROSPECT]: { status: 200, body: omitted } }).fetchImpl,
    });
    expect(await strict(bearer('opaque-2'))).toEqual({
      kind: 'rejected',
      reason: 'email not verified',
      code: 'invalid',
    });
    const optIn = createIntrospectionProvider({
      config: { ...tsidp, introspectionEndpoint: INTROSPECT, allowUnverifiedEmail: true },
      now,
      fetchImpl: fakeFetch({ [INTROSPECT]: { status: 200, body: omitted } }).fetchImpl,
    });
    expect((await optIn(bearer('opaque-3'))).kind).toBe('authenticated');
  });

  test('refuses inactive, wrong aud/iss, missing exp, and oversized lifetime under maxLifetimeSeconds', async () => {
    const outcome = async (body: unknown, extra: Partial<OAuthResourceConfig> = {}) =>
      createIntrospectionProvider({
        config: { ...tsidp, introspectionEndpoint: INTROSPECT, ...extra },
        now,
        fetchImpl: fakeFetch({ [INTROSPECT]: { status: 200, body } }).fetchImpl,
      })(bearer('opaque'));
    expect(await outcome({ active: false })).toEqual({ kind: 'rejected', reason: 'token not active', code: 'invalid' });
    expect(await outcome({ ...active, aud: ['https://other/mcp'] })).toEqual({
      kind: 'rejected',
      reason: 'wrong audience',
      code: 'invalid',
    });
    expect(await outcome({ ...active, iss: 'https://evil' })).toEqual({
      kind: 'rejected',
      reason: 'wrong issuer',
      code: 'invalid',
    });
    expect(await outcome({ ...active, exp: undefined })).toEqual({
      kind: 'rejected',
      reason: 'missing exp',
      code: 'invalid',
    });
    expect(await outcome({ ...active, exp: nowSeconds + 7200 }, { maxLifetimeSeconds: 3600 })).toEqual({
      kind: 'rejected',
      reason: 'token lifetime too long',
      code: 'invalid',
    });
  });

  test('refuses http introspection endpoint under requireHttps and maps outages to unavailable', async () => {
    const { fetchImpl } = fakeFetch({});
    const insecure = createIntrospectionProvider({
      config: { ...tsidp, introspectionEndpoint: 'http://idp.local/introspect', requireHttps: true },
      now,
      fetchImpl,
    });
    expect(await insecure(bearer('opaque'))).toEqual({
      kind: 'rejected',
      reason: 'issuer metadata unavailable',
      code: 'unavailable',
    });
    const down = createIntrospectionProvider({
      config: { ...tsidp, introspectionEndpoint: INTROSPECT },
      now,
      fetchImpl,
    });
    expect(await down(bearer('opaque'))).toEqual({
      kind: 'rejected',
      reason: 'issuer unavailable',
      code: 'unavailable',
    });
  });
});
