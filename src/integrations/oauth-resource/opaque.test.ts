import { describe, expect, test } from 'bun:test';
import type { AuthOutcome, AuthRequest, OAuthResourceConfig } from '../../access/nouns.ts';
import { createGoogleTokeninfoProvider, createIntrospectionProvider, ISSUER_CHECKS_PER_MINUTE } from './opaque.ts';

const NOW = new Date('2026-12-19T12:00:00.000Z');
const nowSeconds = Math.floor(NOW.getTime() / 1000);
const now = (): Date => NOW;
const RESOURCE = 'https://gtasks.example.ts.net/mcp';
const bearer = (token: string): AuthRequest => ({ headers: { authorization: `Bearer ${token}` }, listener: 'tcp' });

type Call = { readonly url: string; readonly body: string; readonly authorization: string | undefined };

/** A fetch that answers each URL from a table and records the calls. */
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
  email: 'alice@example.com',
  email_verified: 'true',
  exp: String(nowSeconds + 3000),
};

describe('Google tokeninfo provider (D57)', () => {
  test('a valid ya29 token names its verified email, and the answer is remembered', async () => {
    const { calls, fetchImpl } = fakeFetch({ [TOKENINFO]: { status: 200, body: goodInfo } });
    const provider = createGoogleTokeninfoProvider({ config: google, now, fetchImpl });
    const expected: AuthOutcome = {
      kind: 'authenticated',
      principal: { provider: 'oauth', subject: 'alice@example.com', display: 'alice@example.com' },
    };
    expect(await provider(bearer('ya29.abc'))).toEqual(expected);
    expect(await provider(bearer('ya29.abc'))).toEqual(expected);
    expect(calls.length).toBe(1);
    // The token travels in the POST body, never in the URL.
    expect(calls[0]?.url).toBe(TOKENINFO);
    expect(calls[0]?.body).toBe('access_token=ya29.abc');
  });

  test('only ya29 opaque tokens are its own', async () => {
    const { fetchImpl } = fakeFetch({});
    const provider = createGoogleTokeninfoProvider({ config: google, now, fetchImpl });
    expect(await provider(bearer('opaque-from-tsidp'))).toEqual({ kind: 'not-mine' });
    expect(await provider(bearer('aaa.bbb.ccc'))).toEqual({ kind: 'not-mine' });
    expect(await provider({ headers: {}, listener: 'tcp' })).toEqual({ kind: 'not-mine' });
  });

  test('refuses another client id, an unverified email, an expired token, and a token Google calls invalid', async () => {
    const outcome = async (body: unknown, status = 200) =>
      createGoogleTokeninfoProvider({
        config: google,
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
    expect(await outcome({ ...goodInfo, exp: String(nowSeconds - 120) })).toEqual({
      kind: 'rejected',
      reason: 'token expired',
      code: 'invalid',
    });
    expect(await outcome({ error: 'invalid_token' }, 400)).toEqual({
      kind: 'rejected',
      reason: 'token not active',
      code: 'invalid',
    });
  });

  test('refuses a token whose email Google does not say is verified (D59)', async () => {
    const { email_verified: _, ...unstated } = goodInfo;
    const provider = createGoogleTokeninfoProvider({
      config: google,
      now,
      fetchImpl: fakeFetch({ [TOKENINFO]: { status: 200, body: unstated } }).fetchImpl,
    });
    expect(await provider(bearer('ya29.x'))).toEqual({
      kind: 'rejected',
      reason: 'email not verified',
      code: 'invalid',
    });
  });

  test('a refused token is refused again without asking Google (D59)', async () => {
    const { calls, fetchImpl } = fakeFetch({ [TOKENINFO]: { status: 400, body: { error: 'invalid_token' } } });
    const provider = createGoogleTokeninfoProvider({ config: google, now, fetchImpl });
    const refused: AuthOutcome = { kind: 'rejected', reason: 'token not active', code: 'invalid' };
    expect(await provider(bearer('ya29.made-up'))).toEqual(refused);
    expect(await provider(bearer('ya29.made-up'))).toEqual(refused);
    expect(calls.length).toBe(1);
  });

  test('asks Google at most ISSUER_CHECKS_PER_MINUTE times a minute, whoever sends the tokens (D59)', async () => {
    const { calls, fetchImpl } = fakeFetch({ [TOKENINFO]: { status: 400, body: { error: 'invalid_token' } } });
    const provider = createGoogleTokeninfoProvider({ config: google, now, fetchImpl });
    for (let i = 0; i < ISSUER_CHECKS_PER_MINUTE; i++) await provider(bearer(`ya29.guess-${i}`));
    expect(await provider(bearer('ya29.one-more'))).toEqual({
      kind: 'rejected',
      reason: 'too many token checks',
      code: 'unavailable',
    });
    expect(calls.length).toBe(ISSUER_CHECKS_PER_MINUTE);
  });

  test('Google being unreachable is "unavailable", not a bad token (D55)', async () => {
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
  email: 'alice@example.com',
  exp: nowSeconds + 300,
};

describe('RFC 7662 introspection provider (D57)', () => {
  test('discovers the endpoint, sends client credentials, and names the email', async () => {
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
  });

  test('refuses inactive tokens, tokens for another server, another issuer, and answers without exp', async () => {
    const outcome = async (body: unknown) =>
      createIntrospectionProvider({
        config: { ...tsidp, introspectionEndpoint: INTROSPECT },
        now,
        fetchImpl: fakeFetch({ [INTROSPECT]: { status: 200, body } }).fetchImpl,
      })(bearer('opaque'));
    expect(await outcome({ active: false })).toEqual({ kind: 'rejected', reason: 'token not active', code: 'invalid' });
    expect(await outcome({ ...active, aud: ['https://other/mcp'] })).toEqual({
      kind: 'rejected',
      reason: 'wrong audience',
      code: 'invalid',
    });
    expect(await outcome({ ...active, aud: undefined })).toEqual({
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
  });

  test('an http endpoint is refused when https is required; an outage is "unavailable"', async () => {
    const { fetchImpl } = fakeFetch({});
    const http = createIntrospectionProvider({
      config: { ...tsidp, introspectionEndpoint: 'http://idp.local/introspect', requireHttps: true },
      now,
      fetchImpl,
    });
    expect(await http(bearer('opaque'))).toEqual({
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
