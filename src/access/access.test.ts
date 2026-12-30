import { describe, expect, it } from 'bun:test';
import type { AccessPolicy, AuthOutcome, Principal } from './nouns.ts';
import type { AuthProvider } from './ports.ts';
import { auditLine, grantedAccounts } from './queries.ts';
import {
  authenticateRequest,
  authenticateTailscale,
  authorizeAccount,
  firstAuthOutcome,
  grantFor,
  parseAccessPolicy,
  takeRequest,
} from './verbs.ts';

const isAccountName = (name: string): boolean => /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name);

const alice: Principal = { provider: 'tailscale', subject: 'alice@github', display: 'Alice' };

const POLICY = JSON.stringify({
  providers: {
    tailscale: true,
    oauth: { issuer: 'https://idp.example', resource: 'https://mcp.example/mcp' },
  },
  principals: [
    { provider: 'tailscale', subject: 'alice@github', accounts: { default: 'read-write', work: 'read-only' } },
    { provider: 'oauth', subject: 'Alice@Example.com', accounts: { work: 'read-write' }, defaultAccount: 'work' },
  ],
});

describe('Tailscale Auth Provider & authenticateRequest (SH-6, D47, I7)', () => {
  it('trusts Tailscale identity headers only on a unix socket and rejects them on TCP', () => {
    const headers = { 'tailscale-user-login': 'alice@github', 'tailscale-user-name': 'Alice' };
    expect(authenticateTailscale({ headers, listener: 'unix' })).toEqual({ kind: 'authenticated', principal: alice });
    expect(authenticateTailscale({ headers, listener: 'tcp' })).toEqual({
      kind: 'rejected',
      reason: 'Tailscale identity headers are only accepted on the unix socket',
      code: 'invalid',
    });
  });

  it('declines requests without a Tailscale login (tagged devices or other providers)', () => {
    expect(authenticateTailscale({ headers: {}, listener: 'unix' })).toEqual({ kind: 'not-mine' });
    expect(authenticateTailscale({ headers: { 'tailscale-user-login': '  ' }, listener: 'tcp' })).toEqual({
      kind: 'not-mine',
    });
  });

  it('runs Auth Providers in order and stops at the first non-not-mine outcome', async () => {
    const rejected: AuthOutcome = { kind: 'rejected', reason: 'bad token', code: 'invalid' };
    expect(firstAuthOutcome([{ kind: 'not-mine' }, rejected, { kind: 'authenticated', principal: alice }])).toEqual(
      rejected,
    );
    expect(firstAuthOutcome([{ kind: 'not-mine' }])).toEqual({ kind: 'not-mine' });

    const called: string[] = [];
    const p1: AuthProvider = async () => {
      called.push('p1');
      return { kind: 'not-mine' };
    };
    const p2: AuthProvider = async () => {
      called.push('p2');
      return rejected;
    };
    const p3: AuthProvider = async () => {
      called.push('p3');
      return { kind: 'authenticated', principal: alice };
    };
    expect(await authenticateRequest({ headers: {}, listener: 'unix' }, [p1, p2, p3])).toEqual(rejected);
    expect(called).toEqual(['p1', 'p2']);
  });
});

describe('Access Policy & Grants (SH-5, SH-6, D46, D48, D49, I7)', () => {
  it('parses providers and principals, defaults to first account, and normalizes OAuth email subjects case-insensitively', () => {
    const parsed = parseAccessPolicy(POLICY, isAccountName);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.tailscale).toBe(true);
    expect(parsed.value.oauth).toEqual([
      { issuer: 'https://idp.example', resource: 'https://mcp.example/mcp', subjectClaim: 'email' },
    ]);
    expect(parsed.value.rules[0]?.defaultAccount).toBe('default');
    expect(parsed.value.rules[1]?.subject).toBe('alice@example.com');
    expect(parsed.value.rules[1]?.defaultAccount).toBe('work');
  });

  it('refuses malformed policies, unsupported "local" provider, duplicates (including email case duplicates), and bad accounts', () => {
    const bad = (value: unknown): string => {
      const r = parseAccessPolicy(JSON.stringify(value), isAccountName);
      return r.ok ? 'ok' : r.error.message;
    };
    expect(parseAccessPolicy('{', isAccountName).ok).toBe(false);
    expect(
      bad({ providers: {}, principals: [{ provider: 'local', subject: 'me', accounts: { default: 'read-write' } }] }),
    ).toContain('principals.0.provider');
    const p = { provider: 'tailscale', subject: 'a', accounts: { default: 'read-write' } };
    expect(bad({ providers: {}, principals: [p, p] })).toBe('Invalid access policy: tailscale:a is listed twice');
    expect(
      bad({
        providers: { oauth: { issuer: 'https://idp.example', resource: 'https://a/mcp' } },
        principals: [
          { provider: 'oauth', subject: 'Alice@Example.com', accounts: { default: 'read-write' } },
          { provider: 'oauth', subject: 'alice@example.com', accounts: { work: 'read-only' } },
        ],
      }),
    ).toBe('Invalid access policy: oauth:alice@example.com is listed twice');
    expect(bad({ providers: {}, principals: [{ ...p, accounts: {} }] })).toBe(
      'Invalid access policy: tailscale:a has no accounts',
    );
    expect(bad({ providers: {}, principals: [{ ...p, accounts: { '../x': 'read-only' } }] })).toContain(
      'is not an account name',
    );
    expect(bad({ providers: {}, principals: [{ ...p, defaultAccount: 'work' }] })).toContain('defaultAccount "work"');
    expect(bad({ providers: {}, principals: [{ ...p, accounts: { default: 'admin' } }] })).toContain(
      'accounts.default',
    );
    expect(bad({ providers: { other: true }, principals: [] })).toContain('providers');
  });

  it('validates multi-issuer, opaque tokenCheck, allowUnverifiedEmail, and single offlineAccess rules', () => {
    const parse = (oauth: unknown): string => {
      const r = parseAccessPolicy(JSON.stringify({ providers: { oauth }, principals: [] }), isAccountName);
      return r.ok ? 'ok' : r.error.message;
    };
    const g = { issuer: 'https://accounts.google.com', resource: 'https://a/mcp', tokenCheck: 'google-tokeninfo' };
    expect(parse(g)).toContain('google-tokeninfo needs your OAuth client id');
    expect(parse({ ...g, audiences: ['cid'] })).toBe('ok');
    expect(
      parse([
        { ...g, audiences: ['cid'] },
        { ...g, audiences: ['cid'] },
      ]),
    ).toBe('Invalid access policy: an OAuth issuer is listed twice');
    expect(
      parse([
        { ...g, audiences: ['cid'] },
        { issuer: 'https://idp.example', resource: 'https://b/mcp' },
      ]),
    ).toBe('Invalid access policy: every OAuth issuer must name the same resource URL');
    const t = {
      issuer: 'https://idp.example',
      resource: 'https://a/mcp',
      tokenCheck: 'introspection',
      allowUnverifiedEmail: true,
    };
    expect(parse(t)).toBe('ok');
    expect(parse([t, { ...t, issuer: 'https://idp2.example' }])).toContain('only one issuer may use introspection');
    expect(parse({ ...t, introspectionClientId: 'x' })).toContain('go together');
    expect(parse({ ...t, introspectionClientId: 'x', introspectionClientSecretFile: '/s' })).toBe('ok');
    const off = { ...g, audiences: ['cid'], offlineAccess: true };
    const one = parseAccessPolicy(JSON.stringify({ providers: { oauth: off }, principals: [] }), isAccountName);
    expect(one.ok && one.value.oauth[0]?.offlineAccess).toBe(true);
    expect(parse([off, { ...off, issuer: 'https://other.example' }])).toContain(
      'only one issuer may use offlineAccess',
    );
  });

  it('grants a Principal its Accounts, matches OAuth emails case-insensitively, keeps sub case-sensitive, and refuses unmapped/ungranted calls', () => {
    const parsed = parseAccessPolicy(POLICY, isAccountName);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const policy: AccessPolicy = parsed.value;

    const grant = grantFor(policy, alice);
    expect(grant.ok && grantedAccounts(grant.value)).toEqual(['default', 'work']);
    expect(grantFor(policy, { provider: 'tailscale', subject: 'hugo@github' })).toEqual({
      ok: false,
      error: { code: 'forbidden', message: 'tailscale user hugo@github has no access to this server' },
    });
    expect(grantFor(policy, { provider: 'oauth', subject: 'ALICE@EXAMPLE.COM' }).ok).toBe(true);

    if (!grant.ok) return;
    expect(authorizeAccount(grant.value, undefined)).toEqual({
      ok: true,
      value: { account: 'default', mode: 'read-write' },
    });
    expect(authorizeAccount(grant.value, 'work')).toEqual({ ok: true, value: { account: 'work', mode: 'read-only' } });
    expect(authorizeAccount(grant.value, 'home')).toEqual({
      ok: false,
      error: { code: 'forbidden', message: 'Account "home" is not available to you. Yours: default, work' },
    });

    const subPolicy = parseAccessPolicy(
      JSON.stringify({
        providers: { oauth: { issuer: 'https://idp.example', resource: 'https://a/mcp', subjectClaim: 'sub' } },
        principals: [{ provider: 'oauth', subject: 'User-42', accounts: { default: 'read-write' } }],
      }),
      isAccountName,
    );
    if (!subPolicy.ok) throw new Error(subPolicy.error.message);
    expect(grantFor(subPolicy.value, { provider: 'oauth', subject: 'User-42' }).ok).toBe(true);
    expect(grantFor(subPolicy.value, { provider: 'oauth', subject: 'user-42' }).ok).toBe(false);
  });
});

describe('Audit line & Rate limit (SH-6, SH-8, D51, D52, I6)', () => {
  it('formats quoted audit lines for tools and Task Resources without leaking extra fields', () => {
    expect(
      auditLine({
        at: new Date('2026-12-19T06:00:00.000Z'),
        principal: { provider: 'tailscale', subject: 'evil outcome=ok' },
        operation: 'tasks_delete',
        account: 'default',
        mode: 'read-write',
        outcome: 'refused',
      }),
    ).toBe(
      'audit at=2026-12-19T06:00:00.000Z provider=tailscale subject="evil outcome=ok" operation="tasks_delete" account="default" mode=read-write outcome=refused',
    );
    expect(
      auditLine({
        at: new Date('2026-12-19T06:00:00.000Z'),
        principal: alice,
        operation: 'resources/list',
        account: 'default',
        mode: 'read-only',
        outcome: 'ok',
      }),
    ).toContain('operation="resources/list" account="default" mode=read-only outcome=ok');
  });

  it('enforces fixed-window rate limits with Retry-After seconds', () => {
    const limit = { requests: 2, windowMs: 60_000 };
    const first = takeRequest(undefined, limit, 0);
    expect(first).toEqual({ ok: true, value: { startedAtMs: 0, count: 1 } });
    const second = takeRequest(first.ok ? first.value : undefined, limit, 10_000);
    expect(second).toEqual({ ok: true, value: { startedAtMs: 0, count: 2 } });
    expect(takeRequest(second.ok ? second.value : undefined, limit, 30_500)).toEqual({
      ok: false,
      error: { retryAfterSeconds: 30 },
    });
    expect(takeRequest(second.ok ? second.value : undefined, limit, 60_000)).toEqual({
      ok: true,
      value: { startedAtMs: 60_000, count: 1 },
    });
  });
});
