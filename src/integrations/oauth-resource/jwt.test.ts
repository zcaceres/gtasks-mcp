import { describe, expect, test } from 'bun:test';
import { checkClaims, type PublicJwk, parseJwks, parseJws, selectKey } from './jwt.ts';

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const config = { issuer: 'https://auth.example', resource: 'https://mcp.example/mcp', subjectClaim: 'sub' } as const;
const NOW = 1_800_000_000;

describe('parseJws', () => {
  test('two segments → malformed', () => {
    expect(parseJws(`${encode({ alg: 'RS256' })}.${encode({})}`)).toEqual({ ok: false, error: 'malformed token' });
  });

  test('a crit header → unsupported', () => {
    expect(parseJws(`${encode({ alg: 'RS256', crit: ['x'] })}.${encode({})}.AAAA`)).toEqual({
      ok: false,
      error: 'unsupported token',
    });
  });

  test('non-base64url characters → malformed', () => {
    expect(parseJws(`${encode({ alg: 'RS256' })}.${encode({})}.AA+A`)).toEqual({ ok: false, error: 'malformed token' });
  });

  test('RS256 header with kid → parsed', () => {
    const parsed = parseJws(`${encode({ alg: 'RS256', kid: 'k1' })}.${encode({ sub: 's' })}.AAAA`);
    expect(parsed.ok && parsed.value.header).toEqual({ alg: 'RS256', kid: 'k1' });
  });
});

describe('selectKey and parseJwks', () => {
  const rsa: PublicJwk = { kty: 'RSA', n: 'AQAB', e: 'AQAB' };
  const ec: PublicJwk = { kty: 'EC', kid: 'e', crv: 'P-256', x: 'AA', y: 'AA' };

  test('no kid and exactly one key → that key', () => {
    expect(selectKey([rsa], undefined)).toBe(rsa);
  });

  test('no kid and several keys → none', () => {
    expect(selectKey([rsa, ec], undefined)).toBeUndefined();
  });

  test('JWKS skips encryption keys and unknown key types', () => {
    const keys = parseJwks({ keys: [{ ...ec, use: 'enc' }, { kty: 'OKP', crv: 'Ed25519', x: 'AA' }, rsa] });
    expect(keys).toEqual({ ok: true, value: [rsa] });
  });
});

describe('checkClaims', () => {
  const base = { iss: config.issuer, aud: config.resource, sub: 'u1', exp: NOW + 60 };

  test('valid → Principal without display when no name or email', () => {
    expect(checkClaims(base, config, NOW)).toEqual({ ok: true, value: { provider: 'oauth', subject: 'u1' } });
  });

  test('email_verified "false" string with email subject → refused', () => {
    expect(
      checkClaims({ ...base, email: 'a@b.c', email_verified: 'false' }, { ...config, subjectClaim: 'email' }, NOW),
    ).toEqual({ ok: false, error: 'email not verified' });
  });

  test('exp exactly at now minus skew → expired', () => {
    expect(checkClaims({ ...base, exp: NOW - 60 }, config, NOW)).toEqual({ ok: false, error: 'token expired' });
  });
});
