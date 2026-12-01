import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EnvSnapshot, OAuthClientConfig } from '../../auth/nouns.ts';
import { createNodeFsStore } from '../fs/store.ts';
import { createGoogleOAuthAdapter, generatePkceAndState, runLoopbackCallbackServer } from './client.ts';
import { createAuthRuntime } from './runtime.ts';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'gtasks-oauth-test-'));
  tempDirs.push(dir);
  return dir;
};

const startMockGoogleServer = async (
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> => {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv?.listening) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('PKCE & loopback callback server (AU-4, AU-5, D16)', () => {
  it('generates base64url CSRF state and valid S256 PKCE verifier/challenge', () => {
    const pair = generatePkceAndState();
    expect(pair.state.length).toBeGreaterThanOrEqual(32);
    expect(pair.codeVerifier.length).toBeGreaterThanOrEqual(43);
    const expectedChallenge = createHash('sha256').update(pair.codeVerifier).digest('base64url');
    expect(pair.codeChallenge).toBe(expectedChallenge);
  });

  it('receives code and state on an ephemeral 127.0.0.1 loopback server', async () => {
    const resultPromise = runLoopbackCallbackServer({
      timeoutMs: 5_000,
      onListen: async (redirectUri) => {
        expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
        const res = await fetch(`${redirectUri}?code=test-code-42&state=csrf-xyz`);
        expect(res.status).toBe(200);
      },
    });
    expect(await resultPromise).toEqual({
      kind: 'code',
      code: 'test-code-42',
      state: 'csrf-xyz',
    });
  });

  it('captures OAuth denial and enforces timeout cleanly', async () => {
    const denied = await runLoopbackCallbackServer({
      timeoutMs: 5_000,
      onListen: async (redirectUri) => {
        await fetch(`${redirectUri}?error=access_denied&error_description=User+cancelled`);
      },
    });
    expect(denied).toEqual({
      kind: 'error',
      error: 'access_denied',
      description: 'User cancelled',
    });

    const timedOut = await runLoopbackCallbackServer({
      timeoutMs: 40,
      onListen: async () => {},
    });
    expect(timedOut).toEqual({ kind: 'timeout' });
  });
});

describe('Google OAuth adapter & AuthRuntime end-to-end (D6, D11, D13-D16, I2, I6)', () => {
  const clientConfig: OAuthClientConfig = {
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    source: 'env-inline',
  };

  it('exchanges auth code, refreshes with client_id/client_secret without clobbering refresh_token, classifies invalid_grant, and revokes', async () => {
    let lastTokenBody = '';
    let revokedToken = '';
    let refreshMode: 'omit' | 'invalid_grant' = 'omit';

    const mockGoogle = await startMockGoogleServer((req, body, res) => {
      if (req.url?.startsWith('/token')) {
        lastTokenBody = body;
        const params = new URLSearchParams(body);
        const grantType = params.get('grant_type');
        if (grantType === 'authorization_code') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: 'ya29.exchanged-1',
              refresh_token: '1//original-refresh',
              expires_in: 3600,
              scope: 'https://www.googleapis.com/auth/tasks',
              token_type: 'Bearer',
            }),
          );
          return;
        }
        if (grantType === 'refresh_token') {
          if (refreshMode === 'invalid_grant') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been revoked.' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: 'ya29.refreshed-2',
              expires_in: 3600,
              token_type: 'Bearer',
            }),
          );
          return;
        }
      }
      if (req.url?.startsWith('/revoke')) {
        const u = new URL(req.url, 'http://127.0.0.1');
        revokedToken = u.searchParams.get('token') ?? new URLSearchParams(body).get('token') ?? '';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const startMs = Date.now();
    let currentNow = new Date(startMs);
    const dir = makeTempDir();
    const credsPath = join(dir, 'credentials.json');
    const env: EnvSnapshot = {
      platform: 'darwin',
      homeDir: dir,
      vars: {
        GTASKS_CLIENT_ID: clientConfig.clientId,
        GTASKS_CLIENT_SECRET: clientConfig.clientSecret,
        GTASKS_CREDENTIALS_PATH: credsPath,
      },
    };

    const adapter = createGoogleOAuthAdapter({
      tokenEndpoint: `${mockGoogle.url}/token`,
      revokeEndpoint: `${mockGoogle.url}/revoke`,
      now: () => currentNow,
    });
    const fsStore = createNodeFsStore();
    const runtime = createAuthRuntime({
      readEnv: () => env,
      fs: fsStore,
      oauth: adapter,
      now: () => currentNow,
    });

    // 1. Login via real loopback server
    const loginResult = await runtime.login({
      noBrowser: true,
      timeoutMs: 5_000,
      onAuthUrl: async (authUrl) => {
        const parsed = new URL(authUrl);
        const redirectUri = parsed.searchParams.get('redirect_uri');
        const state = parsed.searchParams.get('state');
        expect(redirectUri).toBeTruthy();
        expect(state).toBeTruthy();
        await fetch(`${redirectUri}?code=live-code-1&state=${encodeURIComponent(state ?? '')}`);
      },
    });
    expect(loginResult.ok).toBe(true);
    if (!loginResult.ok) return;
    expect(loginResult.value.scope).toBe('https://www.googleapis.com/auth/tasks');
    if (process.platform !== 'win32') {
      expect(statSync(credsPath).mode & 0o777).toBe(0o600);
    }

    // 2. Load active session before expiry -> reuses token without refresh
    const active1 = await runtime.loadActiveSession();
    expect(active1.ok).toBe(true);
    if (active1.ok) {
      expect(active1.value.accessToken).toBe('ya29.exchanged-1');
      expect(active1.value.refreshed).toBe(false);
    }

    // 3. Advance within 60s of expiry -> triggers refresh with client_id/client_secret and preserves refresh_token
    currentNow = new Date(startMs + 59 * 60_000 + 30_000);
    const active2 = await runtime.loadActiveSession();
    expect(active2.ok).toBe(true);
    if (active2.ok) {
      expect(active2.value.accessToken).toBe('ya29.refreshed-2');
      expect(active2.value.refreshed).toBe(true);
    }
    const refreshParams = new URLSearchParams(lastTokenBody);
    expect(refreshParams.get('client_id')).toBe('test-client-id');
    expect(refreshParams.get('client_secret')).toBe('test-client-secret');
    expect(refreshParams.get('refresh_token')).toBe('1//original-refresh');

    // Verify persisted file still contains original refresh_token
    const rawSaved = await fsStore.readFile(credsPath);
    expect(rawSaved.ok && rawSaved.value ? JSON.parse(rawSaved.value).refresh_token : undefined).toBe(
      '1//original-refresh',
    );

    // 4. Advance again & simulate invalid_grant -> fails cleanly without deleting file
    currentNow = new Date(startMs + 2 * 3_600_000);
    refreshMode = 'invalid_grant';
    const revokedRes = await runtime.loadActiveSession();
    expect(revokedRes.ok).toBe(false);
    if (!revokedRes.ok) {
      expect(revokedRes.error.code).toBe('invalid_grant');
    }
    const stillThere = await fsStore.readFile(credsPath);
    expect(stillThere.ok && stillThere.value !== undefined).toBe(true);

    // 5. Logout revokes token and removes file
    const loggedOut = await runtime.logout();
    expect(loggedOut).toEqual({
      ok: true,
      value: { revoked: true, removed: true, credentialsPath: credsPath },
    });
    expect(revokedToken).toBe('1//original-refresh');
    expect(await fsStore.readFile(credsPath)).toEqual({ ok: true, value: undefined });
  });
});
