import { describe, expect, test } from 'bun:test';
import { checkClaims, type PublicJwk, parseJwks, parseJws, selectKey } from './jwt.ts';

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const config = { issuer: 'https://auth.example', resource: 'https://mcp.example/mcp', subjectClaim: 'sub' } as const;
const NOW = 1_800_000_000;

describe('parseJws (D48)', () => {
  test('two segments -> malformed', () => {
    expect(parseJws(`${encode({ alg: 'RS256' })}.${encode({})}`)).toEqual({ ok: false, error: 'malformed token' });
  });

  test('a crit header -> unsupported', () => {
    expect(parseJws(`${encode({ alg: 'RS256', crit: ['x'] })}.${encode({})}.AAAA`)).toEqual({
      ok: false,
      error: 'unsupported token',
    });
  });

  test('non-base64url characters -> malformed', () => {
    expect(parseJws(`${encode({ alg: 'RS256' })}.${encode({})}.AA+A`)).toEqual({ ok: false, error: 'malformed token' });
  });

  test('RS256 header with kid -> parsed', () => {
    const parsed = parseJws(`${encode({ alg: 'RS256', kid: 'k1' })}.${encode({ sub: 's' })}.AAAA`);
    expect(parsed.ok && parsed.value.header).toEqual({ alg: 'RS256', kid: 'k1' });
  });
});

describe('selectKey and parseJwks (D48)', () => {
  const rsa: PublicJwk = { kty: 'RSA', n: 'AQAB', e: 'AQAB' };
  const ec: PublicJwk = { kty: 'EC', kid: 'e', crv: 'P-256', x: 'AA', y: 'AA' };

  test('no kid and sole key -> that key; multiple keys -> undefined', () => {
    expect(selectKey([rsa], undefined)).toBe(rsa);
    expect(selectKey([rsa, ec], undefined)).toBeUndefined();
  });

  test('JWKS skips encryption keys and unsupported key types', () => {
    const keys = parseJwks({ keys: [{ ...ec, use: 'enc' }, { kty: 'OKP', crv: 'Ed25519', x: 'AA' }, rsa] });
    expect(keys).toEqual({ ok: true, value: [rsa] });
  });
});

describe('checkClaims (D48, D50)', () => {
  const base = { iss: config.issuer, aud: config.resource, sub: 'u1', exp: NOW + 60 };

  test('valid sub subject without name/email omits display', () => {
    expect(checkClaims(base, config, NOW)).toEqual({ ok: true, value: { provider: 'oauth', subject: 'u1' } });
  });

  test('email subject requires explicit email_verified === true by default and lowercases email', () => {
    const emailConfig = { ...config, subjectClaim: 'email' as const };
    expect(checkClaims({ ...base, email: 'Alice@Example.com' }, emailConfig, NOW)).toEqual({
      ok: false,
      error: 'email not verified',
    });
    expect(checkClaims({ ...base, email: 'Alice@Example.com', email_verified: 'false' }, emailConfig, NOW)).toEqual({
      ok: false,
      error: 'email not verified',
    });
    expect(checkClaims({ ...base, email: 'Alice@Example.com', email_verified: '0' }, emailConfig, NOW)).toEqual({
      ok: false,
      error: 'email not verified',
    });
    expect(checkClaims({ ...base, email: 'Alice@Example.com', email_verified: true }, emailConfig, NOW)).toEqual({
      ok: true,
      value: { provider: 'oauth', subject: 'alice@example.com', display: 'alice@example.com' },
    });
  });

  test('allowUnverifiedEmail permits omitted email_verified while still refusing explicit false', () => {
    const optOut = { ...config, subjectClaim: 'email' as const, allowUnverifiedEmail: true };
    expect(checkClaims({ ...base, email: 'Alice@Example.com' }, optOut, NOW)).toEqual({
      ok: true,
      value: { provider: 'oauth', subject: 'alice@example.com', display: 'alice@example.com' },
    });
    expect(checkClaims({ ...base, email: 'Alice@Example.com', email_verified: false }, optOut, NOW)).toEqual({
      ok: false,
      error: 'email not verified',
    });
  });

  test('exp at now minus skew -> expired', () => {
    expect(checkClaims({ ...base, exp: NOW - 60 }, config, NOW)).toEqual({ ok: false, error: 'token expired' });
  });
});
