import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RateLimit } from '../access/nouns.ts';
import type { AuthProvider } from '../access/ports.ts';
import { authenticateTailscale, parseAccessPolicy } from '../access/verbs.ts';
import { AccountName } from '../auth/nouns.ts';
import { createGTasksMock } from '../integrations/gtasks/mock.ts';
import { type RunningHttpMcpServer, startStreamableHttpServer } from '../integrations/mcp/http.ts';
import { signJwt, startMockIssuer } from '../integrations/oauth-resource/mock.ts';
import { createOAuthBearerProvider } from '../integrations/oauth-resource/provider.ts';
import { ok, TaskListId } from '../shared/types.ts';
import { createAccessGate, MAX_BAD_CREDENTIALS_PER_MINUTE } from './http-access.ts';
import { createMcpService } from './mcp-service.ts';

const running: RunningHttpMcpServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const server of running.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const POLICY = parseAccessPolicy(
  JSON.stringify({
    providers: { tailscale: true },
    principals: [
      { provider: 'tailscale', subject: 'alice@github', accounts: { default: 'read-write', work: 'read-only' } },
      { provider: 'tailscale', subject: 'kid@github', accounts: { family: 'read-write' } },
      { provider: 'tailscale', subject: 'viewer@github', accounts: { work: 'read-only' } },
      { provider: 'tailscale', subject: 'mixed@github', accounts: { work: 'read-only', default: 'read-write' } },
      { provider: 'oauth', subject: 'user-42', accounts: { work: 'read-write' } },
      { provider: 'oauth', subject: 'Kid@Example.com', accounts: { family: 'read-write' } },
    ],
  }),
  (name) => /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name),
);

type Reply = { readonly status: number; readonly headers: http.IncomingHttpHeaders; readonly body: string };

const socketRequest = (
  socketPath: string,
  options: {
    readonly method?: string;
    readonly path?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  },
): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        method: options.method ?? 'POST',
        path: options.path ?? '/mcp',
        headers: {
          Host: 'localhost',
          'X-Forwarded-Host': 'box.example.ts.net:8443',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(options.headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });

const post = (socketPath: string, headers: Record<string, string>, body: unknown): Promise<Reply> =>
  socketRequest(socketPath, { headers, body: JSON.stringify(body) });

const rpc = (method: string, params: Record<string, unknown> = {}) => ({
  jsonrpc: '2.0',
  id: 1,
  method,
  params,
});

const call = (name: string, args: Record<string, unknown> = {}) => rpc('tools/call', { name, arguments: args });

type GateOptions = {
  readonly limits?: { readonly client: RateLimit; readonly principal: RateLimit };
  readonly requireContentLength?: boolean;
  readonly serverReadOnly?: boolean;
  readonly resourceMetadata?: { readonly path: string; readonly body: unknown };
};

const startGated = async (providers: readonly AuthProvider[], options: GateOptions = {}) => {
  if (!POLICY.ok) throw new Error(POLICY.error.message);
  const mocks = { default: createGTasksMock(), work: createGTasksMock(), family: createGTasksMock() };
  const audit: string[] = [];
  const gate = createAccessGate({
    policy: POLICY.value,
    providers,
    serviceFor: (account, opts) =>
      createMcpService({
        gtasks: account === 'work' ? mocks.work : account === 'family' ? mocks.family : mocks.default,
        account: AccountName(account),
        ...(options.serverReadOnly === true ? { readOnly: true } : {}),
        ...(opts.readOnly ? { accountReadOnly: true } : {}),
        ...(opts.accounts !== undefined ? { accounts: opts.accounts } : {}),
      }),
    storedAccounts: async () => ok(['default', 'family', 'work']),
    serverReadOnly: options.serverReadOnly === true,
    audit: (line) => audit.push(line),
    now: () => new Date('2026-12-19T06:00:00.000Z'),
    wwwAuthenticate:
      'Bearer resource_metadata="https://box.example.ts.net:8443/.well-known/oauth-protected-resource/mcp"',
    ...(options.limits !== undefined ? { limits: options.limits } : {}),
  });
  const dir = await mkdtemp(join(tmpdir(), 'gtasks-sock-'));
  dirs.push(dir);
  const socketPath = join(dir, 'run', 'mcp.sock');
  const server = await startStreamableHttpServer({
    service: createMcpService({ gtasks: mocks.default }),
    socketPath,
    authorize: gate.authorize,
    checkClientLimit: gate.checkClientLimit,
    allowedHosts: ['box.example.ts.net:8443'],
    ...(options.requireContentLength === true ? { requireContentLength: true } : {}),
    ...(options.resourceMetadata !== undefined ? { resourceMetadata: options.resourceMetadata } : {}),
  });
  running.push(server);
  return { socketPath, audit, mocks };
};

const alice = { 'Tailscale-User-Login': 'alice@github', 'Tailscale-User-Name': 'Alice' };

describe('HTTP access gate over unix socket (SH-2, SH-5, SH-6, D26, D30, D43, D46, D47, D52, I5, I7)', () => {
  it('creates socket folder 0700 and socket 0600, refuses group/world-accessible dir without chmod, and accepts Host: localhost', async () => {
    const { socketPath } = await startGated([async (r) => authenticateTailscale(r)]);
    expect((await stat(join(socketPath, '..'))).mode & 0o777).toBe(0o700);
    expect((await stat(socketPath)).mode & 0o777).toBe(0o600);

    // Direct unix-socket Host: localhost without X-Forwarded-Host or :3000 is allowed (D26, D47).
    const direct = await socketRequest(socketPath, {
      headers: { Host: 'localhost', 'X-Forwarded-Host': 'localhost', ...alice },
      body: JSON.stringify(call('accounts_list')),
    });
    expect(direct.status).toBe(200);

    const sharedDir = await mkdtemp(join(tmpdir(), 'gtasks-shared-'));
    dirs.push(sharedDir);
    await chmod(sharedDir, 0o755);
    await expect(
      startStreamableHttpServer({
        service: createMcpService({ gtasks: createGTasksMock() }),
        socketPath: join(sharedDir, 'mcp.sock'),
      }),
    ).rejects.toThrow('must be accessible to its owner only');
    expect((await stat(sharedDir)).mode & 0o777).toBe(0o755);
  });

  it('refuses unauthenticated requests (401) and unmapped Principals (403)', async () => {
    const { socketPath } = await startGated([async (r) => authenticateTailscale(r)]);
    const anonymous = await post(socketPath, {}, call('accounts_list'));
    expect(anonymous.status).toBe(401);
    const stranger = await post(socketPath, { 'Tailscale-User-Login': 'hugo@github' }, call('accounts_list'));
    expect(stranger.status).toBe(403);
    expect(stranger.body).toBe('Forbidden: tailscale user hugo@github has no access to this server');
  });

  it('enforces per-Principal Grants, per-Account read-only, dynamic read-only tools/list, and defaultAccount Resources', async () => {
    const { socketPath, audit, mocks } = await startGated([async (r) => authenticateTailscale(r)]);

    // accounts_list filters to granted accounts and marks defaultAccount as isDefault (D43, D46)
    const kid = { 'Tailscale-User-Login': 'kid@github' };
    const kidAccounts = await post(socketPath, kid, call('accounts_list'));
    expect(kidAccounts.status).toBe(200);
    expect(kidAccounts.body).toContain('"name":"family","isDefault":true');
    expect(kidAccounts.body).not.toContain('default');

    // Kid's mutations target family (its defaultAccount), and resources/list reads family (D43, D46)
    const kidCreate = await post(socketPath, kid, call('tasks_create', { title: 'Kid chore' }));
    expect(kidCreate.body).not.toContain('"isError":true');
    const kidResources = await post(socketPath, kid, rpc('resources/list'));
    expect(kidResources.status).toBe(200);
    expect(kidResources.body).toContain('Kid chore');
    const defaultTasks = await mocks.default.listTasks({
      taskListId: TaskListId('@default'),
      maxResults: 20,
      showCompleted: false,
      showHidden: false,
      showDeleted: false,
      showAssigned: false,
    });
    expect(defaultTasks.ok && defaultTasks.value.items.some((t) => t.title === 'Kid chore')).toBe(false);

    // Task Resource read emits an audit line (D52)
    expect(
      audit.some((line) =>
        line.includes(
          'provider=tailscale subject="kid@github" operation="resources/list" account="family" mode=read-write outcome=ok',
        ),
      ),
    ).toBe(true);

    // A caller whose granted Accounts are all read-only sees only the 7 read-only tools in tools/list (D30, D46)
    const viewerTools = await post(socketPath, { 'Tailscale-User-Login': 'viewer@github' }, rpc('tools/list'));
    expect(viewerTools.status).toBe(200);
    const parsedViewer: unknown = JSON.parse(viewerTools.body);
    const viewerToolsCount =
      typeof parsedViewer === 'object' &&
      parsedViewer !== null &&
      'result' in parsedViewer &&
      typeof parsedViewer.result === 'object' &&
      parsedViewer.result !== null &&
      'tools' in parsedViewer.result &&
      Array.isArray(parsedViewer.result.tools)
        ? parsedViewer.result.tools.length
        : -1;
    expect(viewerToolsCount).toBe(7);

    // Mixed caller: default account (work) is read-only, while explicit account=default is read-write (D46)
    const mixed = { 'Tailscale-User-Login': 'mixed@github' };
    const refused = await post(socketPath, mixed, call('tasklists_create', { title: 'Blocked' }));
    expect(refused.body).toContain('Read-only mode is active');
    const allowed = await post(socketPath, mixed, call('tasklists_create', { title: 'Allowed', account: 'default' }));
    expect(allowed.body).not.toContain('"isError":true');

    // Ungranted account refused and audited as refused
    const forbidden = await post(socketPath, alice, call('tasklists_list', { account: 'family' }));
    expect(forbidden.body).toContain('Account \\"family\\" is not available to you. Yours: default, work');
    expect(
      audit.some((line) =>
        line.includes(
          'provider=tailscale subject="alice@github" operation="tasklists_list" account="family" mode=none outcome=refused',
        ),
      ),
    ).toBe(true);
  });

  it('logs effective read-only Access Mode in audit lines when serverReadOnly is true (D52)', async () => {
    const { socketPath, audit } = await startGated([async (r) => authenticateTailscale(r)], { serverReadOnly: true });
    const res = await post(socketPath, alice, call('tasks_list'));
    expect(res.status).toBe(200);
    expect(audit.at(-1)).toContain('operation="tasks_list" account="default" mode=read-only outcome=ok');
  });
});

describe('Gated rate limits, body limits, discovery probes, and /.well-known/* guards (SH-3, SH-8, D48, D50, D51, I5, I6)', () => {
  const tailscale: AuthProvider = async (r) => authenticateTailscale(r);

  it('guards /.well-known/* metadata with Host/Origin 403 and client rate limits 429', async () => {
    const { socketPath } = await startGated([tailscale], {
      limits: { client: { requests: 2, windowMs: 60_000 }, principal: { requests: 100, windowMs: 60_000 } },
      resourceMetadata: {
        path: '/.well-known/oauth-protected-resource/mcp',
        body: { resource: 'https://box.example.ts.net:8443/mcp' },
      },
    });
    const evil = await socketRequest(socketPath, {
      method: 'GET',
      path: '/.well-known/oauth-protected-resource/mcp',
      headers: { 'X-Forwarded-Host': 'evil.example', Origin: 'https://evil.example' },
    });
    expect(evil.status).toBe(403);

    const ok1 = await socketRequest(socketPath, {
      method: 'GET',
      path: '/.well-known/oauth-protected-resource/mcp',
      headers: { 'X-Forwarded-For': '203.0.113.10' },
    });
    const ok2 = await socketRequest(socketPath, {
      method: 'GET',
      path: '/.well-known/oauth-protected-resource/mcp',
      headers: { 'X-Forwarded-For': '203.0.113.10' },
    });
    const limited = await socketRequest(socketPath, {
      method: 'GET',
      path: '/.well-known/oauth-protected-resource/mcp',
      headers: { 'X-Forwarded-For': '203.0.113.10' },
    });
    expect([ok1.status, ok2.status, limited.status]).toEqual([200, 200, 429]);
  });

  it('groups native IPv6 by /64 while keeping IPv4-mapped IPv6 ::ffff:<ipv4> clients isolated (D51)', async () => {
    const { socketPath } = await startGated([tailscale], {
      limits: { client: { requests: 2, windowMs: 60_000 }, principal: { requests: 100, windowMs: 60_000 } },
    });
    const from = (addr: string) => post(socketPath, { ...alice, 'X-Forwarded-For': addr }, call('accounts_list'));
    expect((await from('2001:db8:1:2::1')).status).toBe(200);
    expect((await from('2001:0db8:0001:0002:ffff::9')).status).toBe(200);
    expect((await from('2001:db8:1:2:abcd::7')).status).toBe(429);
    expect((await from('2001:db8:1:3::1')).status).toBe(200);

    expect((await from('::ffff:203.0.113.1')).status).toBe(200);
    expect((await from('::ffff:203.0.113.1')).status).toBe(200);
    expect((await from('::ffff:198.51.100.2')).status).toBe(200);
  });

  it('counts rejected credentials toward 429 lockout while exempting missing-auth 401 discovery probes (D51, I6)', async () => {
    const { socketPath: discoverySocket } = await startGated([tailscale], {
      limits: { client: { requests: 1000, windowMs: 60_000 }, principal: { requests: 1000, windowMs: 60_000 } },
    });
    for (let i = 0; i < MAX_BAD_CREDENTIALS_PER_MINUTE + 2; i++) {
      expect((await post(discoverySocket, { 'X-Forwarded-For': '203.0.113.5' }, call('accounts_list'))).status).toBe(
        401,
      );
    }
    expect(
      (await post(discoverySocket, { ...alice, 'X-Forwarded-For': '203.0.113.5' }, call('accounts_list'))).status,
    ).toBe(200);

    const bad: AuthProvider = async () => ({ kind: 'rejected', reason: 'token not active', code: 'invalid' });
    const { socketPath, audit } = await startGated([bad], {
      limits: { client: { requests: 1000, windowMs: 60_000 }, principal: { requests: 1000, windowMs: 60_000 } },
    });
    const guess = (addr: string) =>
      post(socketPath, { 'X-Forwarded-For': addr, Authorization: 'Bearer ya29.secret-guess' }, call('accounts_list'));
    for (let i = 0; i < MAX_BAD_CREDENTIALS_PER_MINUTE; i++) expect((await guess('203.0.113.7')).status).toBe(401);
    const stopped = await guess('203.0.113.7');
    expect(stopped.status).toBe(429);
    expect(stopped.headers['retry-after']).toBe('60');
    expect((await guess('198.51.100.4')).status).toBe(401);
    expect(audit.join('\n')).not.toContain('secret-guess');
  });

  it('enforces 1 MiB body limit on both Content-Length and chunked streams, and 411 under --public (D50, D51)', async () => {
    const { socketPath } = await startGated([tailscale]);
    const hugeHeader = await post(socketPath, alice, { pad: 'x'.repeat(1_100_000) });
    expect(hugeHeader.status).toBe(413);

    const hugeChunked = await socketRequest(socketPath, {
      headers: { ...alice, 'Transfer-Encoding': 'chunked' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'y'.repeat(1_100_000) } }),
    });
    expect(hugeChunked.status).toBe(413);

    const { socketPath: publicSocket } = await startGated([tailscale], { requireContentLength: true });
    const missingLen = await socketRequest(publicSocket, {
      headers: { ...alice, 'Transfer-Encoding': 'chunked' },
      body: '{}',
    });
    expect(missingLen.status).toBe(411);
  });

  it('distinguishes invalid token (401 invalid_token) from unavailable issuer (503 Retry-After: 30)', async () => {
    const bad: AuthProvider = async () => ({ kind: 'rejected', reason: 'bad signature', code: 'invalid' });
    const down: AuthProvider = async () => ({ kind: 'rejected', reason: 'keys unavailable', code: 'unavailable' });
    const a = await startGated([bad]);
    const refused = await post(a.socketPath, {}, call('accounts_list'));
    expect(refused.status).toBe(401);
    expect(refused.headers['www-authenticate']).toContain('error="invalid_token"');
    const b = await startGated([down]);
    const unavailable = await post(b.socketPath, {}, call('accounts_list'));
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers['retry-after']).toBe('30');
  });
});

describe('OAuth 2.1 bearer tokens alongside Tailscale & multi-issuer routing (SH-7, D47, D48)', () => {
  it('routes JWTs across multiple issuers, matches verified emails case-insensitively, and never echoes tokens', async () => {
    const google = await startMockIssuer();
    const tsidp = await startMockIssuer();
    try {
      const resource = 'https://box.example.ts.net:8443/mcp';
      const now = (): Date => new Date('2026-12-19T06:00:00.000Z');
      const providers: AuthProvider[] = [
        async (r) => authenticateTailscale(r),
        createOAuthBearerProvider({
          config: { issuer: google.issuer, resource, audiences: ['google-client-id'], subjectClaim: 'email' },
          now,
        }),
        createOAuthBearerProvider({
          config: { issuer: tsidp.issuer, resource, subjectClaim: 'sub' },
          now,
        }),
      ];
      const { socketPath, audit, mocks } = await startGated(providers);
      const iat = Math.floor(now().getTime() / 1000);

      const googleJwt = signJwt(google.rsa, {
        iss: google.issuer,
        aud: 'google-client-id',
        email: 'kid@example.com',
        email_verified: true,
        iat,
        exp: iat + 600,
      });
      const created = await post(
        socketPath,
        { Authorization: `Bearer ${googleJwt}` },
        call('tasklists_create', { title: 'OAuth family list' }),
      );
      expect(created.status).toBe(200);
      expect(created.body).not.toContain('"isError":true');
      const family = await mocks.family.listTaskLists({ maxResults: 100 });
      expect(family.ok && family.value.items.some((l) => l.title === 'OAuth family list')).toBe(true);
      expect(audit.at(-1)).toContain(
        'provider=oauth subject="kid@example.com" operation="tasklists_create" account="family"',
      );

      const tsidpJwt = signJwt(tsidp.ec, { iss: tsidp.issuer, aud: resource, sub: 'user-42', iat, exp: iat + 600 });
      const workCreated = await post(
        socketPath,
        { Authorization: `Bearer ${tsidpJwt}` },
        call('tasklists_create', { title: 'OAuth work list' }),
      );
      expect(workCreated.status).toBe(200);
      const work = await mocks.work.listTaskLists({ maxResults: 100 });
      expect(work.ok && work.value.items.some((l) => l.title === 'OAuth work list')).toBe(true);

      const forged = await post(socketPath, { Authorization: `Bearer ${googleJwt}x` }, call('accounts_list'));
      expect(forged.status).toBe(401);
      expect(forged.body).not.toContain(googleJwt);
    } finally {
      await google.close();
      await tsidp.close();
    }
  });
});
