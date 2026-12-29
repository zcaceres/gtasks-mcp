import { describe, expect, it } from 'bun:test';
import type { AccessPolicy, Principal } from './nouns.ts';
import { auditLine, grantedAccounts } from './queries.ts';
import {
  authenticateTailscale,
  authorizeAccount,
  firstAuthOutcome,
  grantFor,
  parseAccessPolicy,
  takeRequest,
} from './verbs.ts';

const isAccountName = (name: string): boolean => /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name);
const me: Principal = { provider: 'tailscale', subject: 'alice@github', display: 'Alice' };

const POLICY = JSON.stringify({
  providers: { tailscale: true, oauth: { issuer: 'https://idp.example', resource: 'https://mcp.example/mcp' } },
  principals: [
    { provider: 'tailscale', subject: 'alice@github', accounts: { default: 'read-write', work: 'read-only' } },
    { provider: 'oauth', subject: 'info@example.com', accounts: { work: 'read-write' }, defaultAccount: 'work' },
  ],
});

describe('Tailscale Auth Provider (D47)', () => {
  it('trusts identity headers only on the unix socket', () => {
    const headers = { 'tailscale-user-login': 'alice@github', 'tailscale-user-name': 'Alice' };
    expect(authenticateTailscale({ headers, listener: 'unix' })).toEqual({ kind: 'authenticated', principal: me });
    expect(authenticateTailscale({ headers, listener: 'tcp' })).toEqual({
      kind: 'rejected',
      reason: 'Tailscale identity headers are only accepted on the unix socket',
      code: 'invalid',
    });
  });

  it('has nothing to say without a login (a tagged device, or another provider)', () => {
    expect(authenticateTailscale({ headers: {}, listener: 'unix' })).toEqual({ kind: 'not-mine' });
    expect(authenticateTailscale({ headers: { 'tailscale-user-login': '  ' }, listener: 'tcp' })).toEqual({
      kind: 'not-mine',
    });
  });

  it('lets the first provider that decides win (D46)', () => {
    const rejected = { kind: 'rejected', reason: 'bad token', code: 'invalid' } as const;
    expect(firstAuthOutcome([{ kind: 'not-mine' }, rejected, { kind: 'authenticated', principal: me }])).toEqual(
      rejected,
    );
    expect(firstAuthOutcome([{ kind: 'not-mine' }])).toEqual({ kind: 'not-mine' });
  });
});

describe('Access Policy (D48)', () => {
  it('parses providers and principals, the first account being the default', () => {
    const parsed = parseAccessPolicy(POLICY, isAccountName);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.tailscale).toBe(true);
    expect(parsed.value.oauth).toEqual([
      { issuer: 'https://idp.example', resource: 'https://mcp.example/mcp', subjectClaim: 'email' },
    ]);
    expect(parsed.value.rules[0]?.defaultAccount).toBe('default');
    expect(parsed.value.rules[1]?.defaultAccount).toBe('work');
  });

  it('refuses malformed policies with a reason', () => {
    const bad = (value: unknown): string => {
      const r = parseAccessPolicy(JSON.stringify(value), isAccountName);
      return r.ok ? 'ok' : r.error.message;
    };
    expect(parseAccessPolicy('{', isAccountName).ok).toBe(false);
    expect(bad({ providers: {}, principals: [{ provider: 'x', subject: 'a', accounts: {} }] })).toContain(
      'principals.0.provider',
    );
    const p = { provider: 'tailscale', subject: 'a', accounts: { default: 'read-write' } };
    expect(bad({ providers: {}, principals: [p, p] })).toBe('Invalid access policy: tailscale:a is listed twice');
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
    const google = { issuer: 'https://accounts.google.com', resource: 'https://a/mcp', audiences: ['client-id'] };
    expect(bad({ providers: { oauth: [google, { ...google, issuer: 'https://idp.ts.net' }] }, principals: [] })).toBe(
      'ok',
    );
    expect(bad({ providers: { oauth: [google, google] }, principals: [] })).toBe(
      'Invalid access policy: an OAuth issuer is listed twice',
    );
    expect(
      bad({
        providers: { oauth: [google, { ...google, issuer: 'https://x', resource: 'https://b/mcp' }] },
        principals: [],
      }),
    ).toBe('Invalid access policy: every OAuth issuer must name the same resource URL');
  });

  it('grants a principal its accounts and refuses one with no rule', () => {
    const policy: AccessPolicy | undefined = (() => {
      const r = parseAccessPolicy(POLICY, isAccountName);
      return r.ok ? r.value : undefined;
    })();
    if (policy === undefined) throw new Error('policy must parse');
    const grant = grantFor(policy, me);
    expect(grant.ok && grantedAccounts(grant.value)).toEqual(['default', 'work']);
    expect(grantFor(policy, { provider: 'tailscale', subject: 'hugo@github' })).toEqual({
      ok: false,
      error: { code: 'forbidden', message: 'tailscale user hugo@github has no access to this server' },
    });
    // Same subject, other provider: a different Principal.
    expect(grantFor(policy, { provider: 'oauth', subject: 'alice@github' }).ok).toBe(false);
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
  });
});

describe('Audit line (D50)', () => {
  it('names who, tool and account, quoting values so a subject cannot add fields', () => {
    expect(
      auditLine({
        at: new Date('2026-12-19T06:00:00.000Z'),
        principal: { provider: 'tailscale', subject: 'evil outcome=ok' },
        tool: 'tasks_delete',
        account: 'default',
        mode: 'read-write',
        outcome: 'refused',
      }),
    ).toBe(
      'audit at=2026-12-19T06:00:00.000Z provider=tailscale subject="evil outcome=ok" tool="tasks_delete" account="default" mode=read-write outcome=refused',
    );
  });
});

describe('Rate limit (D56)', () => {
  it('allows the limit per window, then says when to retry, and starts afresh after the window', () => {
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

describe('Opaque-token issuers in the policy (D57)', () => {
  it('needs a client id for Google, one introspecting issuer at most, and paired introspection credentials', () => {
    const parse = (oauth: unknown): string => {
      const r = parseAccessPolicy(JSON.stringify({ providers: { oauth }, principals: [] }), isAccountName);
      return r.ok ? 'ok' : r.error.message;
    };
    const g = { issuer: 'https://accounts.google.com', resource: 'https://a/mcp', tokenCheck: 'google-tokeninfo' };
    expect(parse(g)).toContain('google-tokeninfo needs your OAuth client id');
    expect(parse({ ...g, audiences: ['cid'] })).toBe('ok');
    const t = { issuer: 'https://idp', resource: 'https://a/mcp', tokenCheck: 'introspection' };
    expect(parse([t, { ...t, issuer: 'https://idp2' }])).toContain('only one issuer may use introspection');
    expect(parse({ ...t, introspectionClientId: 'x' })).toContain('go together');
    expect(parse({ ...t, introspectionClientId: 'x', introspectionClientSecretFile: '/s' })).toBe('ok');
  });
});

describe('offlineAccess in the policy (D60)', () => {
  it('is kept on an issuer, and only one issuer may set it', () => {
    const g = {
      issuer: 'https://accounts.google.com',
      resource: 'https://a/mcp',
      tokenCheck: 'google-tokeninfo',
      audiences: ['cid'],
      offlineAccess: true,
    };
    const one = parseAccessPolicy(JSON.stringify({ providers: { oauth: g }, principals: [] }), isAccountName);
    expect(one.ok && one.value.oauth[0]?.offlineAccess).toBe(true);
    const two = parseAccessPolicy(
      JSON.stringify({ providers: { oauth: [g, { ...g, issuer: 'https://other' }] }, principals: [] }),
      isAccountName,
    );
    expect(two.ok ? 'ok' : two.error.message).toContain('only one issuer may use offlineAccess');
  });
});
