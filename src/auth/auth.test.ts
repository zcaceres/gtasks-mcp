import { describe, expect, it } from 'bun:test';
import { redactSecrets } from '../shared/redact.ts';
import {
  AccountName,
  DEFAULT_ACCOUNT,
  type EnvSnapshot,
  type OAuthCredentials,
  TASKS_READONLY_SCOPE,
} from './nouns.ts';
import { accessMode, authStatus, isReadOnlyScope } from './queries.ts';
import {
  accountNamesFromFiles,
  buildAuthorizationRequest,
  finalizeAuthenticatedCredentials,
  mapRefreshError,
  mergeRefreshedCredentials,
  parseAccountName,
  parseCredentialsFile,
  parseReadOnlyEnv,
  planClientConfigLookup,
  planCredentialRefresh,
  resolveAccessPolicyPath,
  resolveClientConfig,
  resolveCredentialsPath,
  selectRevocationToken,
  serializeCredentialsFile,
  validateLoopbackCallback,
} from './verbs.ts';

const baseEnv = (
  vars: Readonly<Record<string, string | undefined>> = {},
  platform: EnvSnapshot['platform'] = 'darwin',
  homeDir = '/home/user',
): EnvSnapshot => ({
  platform,
  homeDir,
  vars,
});

describe('OAuth Client Config resolution (AU-1, D14)', () => {
  it('prefers inline GTASKS_CLIENT_ID and GTASKS_CLIENT_SECRET over path and default dir', () => {
    const env = baseEnv({
      GTASKS_CLIENT_ID: 'inline-id',
      GTASKS_CLIENT_SECRET: 'inline-secret',
      GTASKS_OAUTH_KEYS_PATH: '/ignored/keys.json',
    });
    const lookup = planClientConfigLookup(env);
    expect(lookup.ok).toBe(true);
    if (!lookup.ok) return;
    const resolved = resolveClientConfig(lookup.value, undefined);
    expect(resolved).toEqual({
      ok: true,
      value: {
        clientId: 'inline-id',
        clientSecret: 'inline-secret',
        source: 'env-inline',
      },
    });
  });

  it('refuses half-configured or blank inline env credentials', () => {
    for (const vars of [
      { GTASKS_CLIENT_ID: 'only-id' },
      { GTASKS_CLIENT_SECRET: 'only-secret' },
      { GTASKS_CLIENT_ID: '  ', GTASKS_CLIENT_SECRET: 'secret' },
      { GTASKS_CLIENT_ID: 'id', GTASKS_CLIENT_SECRET: '' },
    ]) {
      const lookup = planClientConfigLookup(baseEnv(vars));
      expect(lookup.ok).toBe(false);
      if (lookup.ok) return;
      expect(lookup.error.message).toBe(
        'Both GTASKS_CLIENT_ID and GTASKS_CLIENT_SECRET must be non-empty when using inline OAuth credentials',
      );
    }
  });

  it('refuses blank GTASKS_OAUTH_KEYS_PATH and missing/malformed explicit path without falling back', () => {
    const blank = planClientConfigLookup(baseEnv({ GTASKS_OAUTH_KEYS_PATH: '   ' }));
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error.message).toBe('GTASKS_OAUTH_KEYS_PATH must not be blank');

    const explicit = planClientConfigLookup(baseEnv({ GTASKS_OAUTH_KEYS_PATH: '/custom/missing.json' }));
    expect(explicit.ok).toBe(true);
    if (!explicit.ok) return;

    const missing = resolveClientConfig(explicit.value, undefined);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.message).toBe('OAuth client keys file not found at /custom/missing.json');

    const malformed = resolveClientConfig(explicit.value, '{"installed":{"client_id":"only-id"}}');
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.error.message).toBe(
        'Invalid OAuth client keys file at /custom/missing.json: expected installed or web client with non-empty client_id and client_secret',
      );
    }
  });

  it('resolves installed and web shapes from default OS config directories (XDG, macOS/Linux, Windows)', () => {
    const xdgLookup = planClientConfigLookup(baseEnv({ XDG_CONFIG_HOME: '/xdg' }, 'linux'));
    expect(xdgLookup.ok).toBe(true);
    if (xdgLookup.ok) {
      expect(xdgLookup.value).toEqual({
        kind: 'file',
        source: 'default-config-dir',
        path: '/xdg/gtasks-mcp/gcp-oauth.keys.json',
      });
    }

    const winLookup = planClientConfigLookup(baseEnv({ APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' }, 'win32'));
    expect(winLookup.ok).toBe(true);
    if (!winLookup.ok) return;
    expect(winLookup.value).toEqual({
      kind: 'file',
      source: 'default-config-dir',
      path: 'C:\\Users\\alice\\AppData\\Roaming\\gtasks-mcp\\gcp-oauth.keys.json',
    });

    const resolved = resolveClientConfig(
      winLookup.value,
      JSON.stringify({ web: { client_id: 'win-id', client_secret: 'win-sec', redirect_uris: ['http://127.0.0.1'] } }),
    );
    expect(resolved).toEqual({
      ok: true,
      value: {
        clientId: 'win-id',
        clientSecret: 'win-sec',
        redirectUri: 'http://127.0.0.1',
        source: 'default-config-dir',
        path: 'C:\\Users\\alice\\AppData\\Roaming\\gtasks-mcp\\gcp-oauth.keys.json',
      },
    });
  });

  it('resolves credentials path from GTASKS_CREDENTIALS_PATH or default OS config dir', () => {
    expect(resolveCredentialsPath(baseEnv())).toEqual({
      ok: true,
      value: '/home/user/.config/gtasks-mcp/credentials.json',
    });
    expect(resolveCredentialsPath(baseEnv({ GTASKS_CREDENTIALS_PATH: '/custom/creds.json' }))).toEqual({
      ok: true,
      value: '/custom/creds.json',
    });
    const blank = resolveCredentialsPath(baseEnv({ GTASKS_CREDENTIALS_PATH: '  ' }));
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error.message).toBe('GTASKS_CREDENTIALS_PATH must not be blank');
  });
});

describe('Credentials parsing, Auth Status, and secret redaction (AU-3, D13, I6)', () => {
  it('parses valid credentials and refuses malformed files without leaking tokens', () => {
    const parsed = parseCredentialsFile(
      JSON.stringify({
        access_token: 'ya29.secret-abc',
        refresh_token: '1//secret-ref',
        expiry_date: 1767607200000,
        scope: 'https://www.googleapis.com/auth/tasks',
        token_type: 'Bearer',
      }),
      '/home/user/.config/gtasks-mcp/credentials.json',
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        accessToken: 'ya29.secret-abc',
        refreshToken: '1//secret-ref',
        expiryDate: 1767607200000,
        scope: 'https://www.googleapis.com/auth/tasks',
        tokenType: 'Bearer',
      },
    });

    const bad = parseCredentialsFile('{"access_token": 123, "secret":"ya29.leak"}', '/tmp/creds.json');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.message).toBe('Invalid OAuth credentials file at /tmp/creds.json: malformed JSON or schema');
      expect(bad.error.message).not.toContain('ya29.leak');
    }
  });

  it('computes Auth Status with expiry from Clock and never exposes secrets', () => {
    const status = authStatus({
      clientConfig: {
        ok: true,
        value: { clientId: 'cid', clientSecret: 'super-secret', source: 'env-inline' },
      },
      credentialsPath: '/home/user/.config/gtasks-mcp/credentials.json',
      credentials: {
        ok: true,
        value: {
          accessToken: 'ya29.tok',
          refreshToken: '1//ref',
          expiryDate: 1767607200000,
          scope: 'https://www.googleapis.com/auth/tasks',
        },
      },
      now: new Date('2026-01-05T11:00:00.000Z'),
    });

    expect(status).toEqual({
      configured: true,
      configSource: 'env-inline',
      authenticated: true,
      credentialsPath: '/home/user/.config/gtasks-mcp/credentials.json',
      accessMode: 'read-write',
      expired: true,
      expiresAt: '2026-01-05T10:00:00.000Z',
    });
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain('super-secret');
    expect(serialized).not.toContain('ya29.tok');
    expect(serialized).not.toContain('1//ref');
  });

  it('redacts known secrets and Google token patterns', () => {
    const raw = 'Authorization: Bearer ya29.abc123_XYZ client_secret=GOCSPX-my$secret+1 refresh=1//04xyz_token';
    const clean = redactSecrets(raw, ['GOCSPX-my$secret+1']);
    expect(clean).not.toContain('ya29.abc123_XYZ');
    expect(clean).not.toContain('GOCSPX-my$secret+1');
    expect(clean).not.toContain('1//04xyz_token');
    expect(clean).toContain('[REDACTED]');
  });
});

describe('Loopback authorization & logout (AU-4, AU-5, AU-9, D13, D16, I2, I6)', () => {
  const clientConfig = {
    clientId: 'cli-id',
    clientSecret: 'cli-secret',
    source: 'env-inline' as const,
  };

  it('builds a loopback Google OAuth 2.0 URL with state, PKCE S256, offline access, consent prompt, and tasks scope', () => {
    const rw = buildAuthorizationRequest(clientConfig, {
      redirectUri: 'http://127.0.0.1:41234/oauth2callback',
      state: 'csrf-123',
      codeChallenge: 'pkce-challenge-abc',
    });
    expect(rw.ok).toBe(true);
    if (!rw.ok) return;
    const url = new URL(rw.value.authUrl);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('cli-id');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:41234/oauth2callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/tasks');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('csrf-123');
    expect(url.searchParams.get('code_challenge')).toBe('pkce-challenge-abc');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('rejects non-loopback redirect URIs and empty state/PKCE challenge', () => {
    const badHost = buildAuthorizationRequest(clientConfig, {
      redirectUri: 'https://evil.example.com/callback',
      state: 's',
      codeChallenge: 'c',
    });
    expect(badHost.ok).toBe(false);
    if (!badHost.ok) expect(badHost.error.message).toBe('Loopback redirect URI must use http://127.0.0.1:<port>');

    const badState = buildAuthorizationRequest(clientConfig, {
      redirectUri: 'http://127.0.0.1:5000/cb',
      state: '  ',
      codeChallenge: 'c',
    });
    expect(badState.ok).toBe(false);
    if (!badState.ok) expect(badState.error.message).toBe('OAuth state and PKCE code challenge must be non-empty');
  });

  it('validates loopback callback state, denial, missing code, and timeout with secret redaction', () => {
    expect(validateLoopbackCallback('expected', { kind: 'code', code: 'auth-code-1', state: 'expected' })).toEqual({
      ok: true,
      value: 'auth-code-1',
    });

    const mismatch = validateLoopbackCallback('expected', { kind: 'code', code: 'c', state: 'wrong' });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.message).toBe('OAuth callback state mismatch: possible CSRF attempt');

    const denied = validateLoopbackCallback('expected', { kind: 'error', error: 'access_denied' });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.message).toBe('OAuth authorization failed: access_denied');

    const timeout = validateLoopbackCallback('expected', { kind: 'timeout' });
    expect(timeout.ok).toBe(false);
    if (!timeout.ok) {
      expect(timeout.error.code).toBe('oauth_timeout');
      expect(timeout.error.message).toBe('OAuth login timed out after 120s without receiving a callback');
    }
  });

  it('finalizes, serializes, and selects revocation tokens cleanly', () => {
    const finalized = finalizeAuthenticatedCredentials(
      { accessToken: 'ya29.fresh', refreshToken: '1//fresh-ref', expiryDate: 1767607200000 },
      'https://www.googleapis.com/auth/tasks.readonly',
    );
    expect(finalized.ok).toBe(true);
    if (!finalized.ok) return;
    expect(finalized.value.scope).toBe('https://www.googleapis.com/auth/tasks.readonly');

    const serialized = serializeCredentialsFile(finalized.value);
    const roundTrip = parseCredentialsFile(serialized, '/tmp/c.json');
    expect(roundTrip).toEqual({ ok: true, value: finalized.value });

    expect(selectRevocationToken(finalized.value)).toBe('1//fresh-ref');
    expect(selectRevocationToken({ accessToken: 'ya29.only' })).toBe('ya29.only');
    expect(selectRevocationToken(undefined)).toBeUndefined();
  });
});

describe('Headless load & proactive token refresh (AU-6, AU-7, AU-8, D15, I2, I3, I6)', () => {
  const baseExpiry = new Date('2026-01-05T10:00:00.000Z').getTime();

  it('reuses valid accessToken when more than 60s remain', () => {
    const creds: OAuthCredentials = {
      accessToken: 'ya29.valid',
      refreshToken: '1//ref',
      expiryDate: baseExpiry,
      scope: 'https://www.googleapis.com/auth/tasks',
    };
    const action = planCredentialRefresh(creds, new Date(baseExpiry - 60_001));
    expect(action).toEqual({ ok: true, value: { kind: 'use', credentials: creds } });
  });

  it('triggers proactive refresh at 60s before expiry or when accessToken is absent', () => {
    const creds: OAuthCredentials = {
      accessToken: 'ya29.expiring',
      refreshToken: '1//ref',
      expiryDate: baseExpiry,
    };
    expect(planCredentialRefresh(creds, new Date(baseExpiry - 60_000))).toEqual({
      ok: true,
      value: { kind: 'refresh', refreshToken: '1//ref' },
    });

    expect(planCredentialRefresh({ refreshToken: '1//ref-only' }, new Date(baseExpiry - 1_000_000))).toEqual({
      ok: true,
      value: { kind: 'refresh', refreshToken: '1//ref-only' },
    });
  });

  it('refuses missing credentials or expired credentials without refreshToken', () => {
    const missing = planCredentialRefresh(undefined, new Date(baseExpiry));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe('missing_credentials');
      expect(missing.error.message).toBe(
        'Not authenticated: OAuth credentials not found. Run `gtasks auth login` first.',
      );
    }

    const noRefresh = planCredentialRefresh({ accessToken: 'ya29.old', expiryDate: baseExpiry }, new Date(baseExpiry));
    expect(noRefresh.ok).toBe(false);
    if (!noRefresh.ok) {
      expect(noRefresh.error.code).toBe('invalid_grant');
      expect(noRefresh.error.message).toBe(
        'OAuth access token is expired and no refresh token is available. Run `gtasks auth login` to re-authenticate.',
      );
    }
  });

  it('merges refreshed tokens without clobbering refreshToken and adopts rotated refreshToken', () => {
    const existing: OAuthCredentials = {
      accessToken: 'ya29.old',
      refreshToken: '1//keep-me',
      expiryDate: baseExpiry,
      scope: 'https://www.googleapis.com/auth/tasks',
      tokenType: 'Bearer',
    };

    const omitted = mergeRefreshedCredentials(existing, {
      accessToken: 'ya29.new-1',
      expiryDate: baseExpiry + 3_600_000,
    });
    expect(omitted).toEqual({
      ok: true,
      value: {
        accessToken: 'ya29.new-1',
        refreshToken: '1//keep-me',
        expiryDate: baseExpiry + 3_600_000,
        scope: 'https://www.googleapis.com/auth/tasks',
        tokenType: 'Bearer',
      },
    });

    const rotated = mergeRefreshedCredentials(existing, {
      accessToken: 'ya29.new-2',
      refreshToken: '1//rotated',
      expiryDate: baseExpiry + 7_200_000,
    });
    expect(rotated.ok).toBe(true);
    if (rotated.ok) {
      expect(rotated.value.refreshToken).toBe('1//rotated');
    }
  });

  it('maps invalid_grant to actionable error and redacts secrets on other refresh errors', () => {
    const revoked = mapRefreshError({ kind: 'invalid_grant', message: 'Token has been revoked' });
    expect(revoked).toEqual({
      code: 'invalid_grant',
      message: 'OAuth refresh token expired or revoked (invalid_grant). Run `gtasks auth login` to re-authenticate.',
    });

    const net = mapRefreshError({ kind: 'network', message: 'failed with client_secret=my-sec Bearer ya29.leaked' }, [
      'my-sec',
    ]);
    expect(net.code).toBe('oauth_failed');
    expect(net.message).toBe('Failed to refresh OAuth token: failed with client_secret=[REDACTED] Bearer [REDACTED]');
  });
});

describe('Read-only Access Mode & tasks.readonly OAuth scope (RO-1, RO-2, D30)', () => {
  it('parses GTASKS_READ_ONLY strictly and fails fast on invalid values', () => {
    expect(parseReadOnlyEnv(baseEnv())).toEqual({ ok: true, value: false });
    expect(parseReadOnlyEnv(baseEnv({ GTASKS_READ_ONLY: 'false' }))).toEqual({ ok: true, value: false });
    expect(parseReadOnlyEnv(baseEnv({ GTASKS_READ_ONLY: '0' }))).toEqual({ ok: true, value: false });
    expect(parseReadOnlyEnv(baseEnv({ GTASKS_READ_ONLY: 'TRUE' }))).toEqual({ ok: true, value: true });
    expect(parseReadOnlyEnv(baseEnv({ GTASKS_READ_ONLY: '1' }))).toEqual({ ok: true, value: true });

    const invalid = parseReadOnlyEnv(baseEnv({ GTASKS_READ_ONLY: 'maybe' }));
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.message).toBe('Invalid GTASKS_READ_ONLY "maybe": expected true, false, 1, or 0');
    }
  });

  it('detects tasks.readonly scope and derives Access Mode from flag, env, and credentials', () => {
    expect(isReadOnlyScope(undefined)).toBe(false);
    expect(isReadOnlyScope('https://www.googleapis.com/auth/tasks')).toBe(false);
    expect(isReadOnlyScope(TASKS_READONLY_SCOPE)).toBe(true);
    expect(isReadOnlyScope(`${TASKS_READONLY_SCOPE} https://www.googleapis.com/auth/tasks`)).toBe(false);

    expect(accessMode({ flagReadOnly: false, envReadOnly: false })).toBe('read-write');
    expect(accessMode({ flagReadOnly: true, envReadOnly: false })).toBe('read-only');
    expect(accessMode({ flagReadOnly: false, envReadOnly: true })).toBe('read-only');
    expect(accessMode({ flagReadOnly: false, envReadOnly: false, credentials: { scope: TASKS_READONLY_SCOPE } })).toBe(
      'read-only',
    );
  });

  it('requests tasks.readonly scope in buildAuthorizationRequest when readOnly=true', () => {
    const req = buildAuthorizationRequest(
      { clientId: 'cli-id', clientSecret: 'cli-sec', source: 'env-inline' },
      {
        redirectUri: 'http://127.0.0.1:41234/oauth2callback',
        state: 's',
        codeChallenge: 'c',
        readOnly: true,
      },
    );
    expect(req.ok).toBe(true);
    if (req.ok) {
      expect(req.value.scope).toBe(TASKS_READONLY_SCOPE);
      expect(new URL(req.value.authUrl).searchParams.get('scope')).toBe(TASKS_READONLY_SCOPE);
    }
  });
});

describe('Accounts (D43)', () => {
  it('parses account names: lowercase, 1-32 of letters, digits, "-" and "_"', () => {
    expect(parseAccountName(' Work ')).toEqual({ ok: true, value: AccountName('work') });
    expect(parseAccountName('home_2')).toEqual({ ok: true, value: AccountName('home_2') });
    for (const bad of ['', '-x', 'a b', '../evil', 'x'.repeat(33)]) {
      expect(parseAccountName(bad).ok).toBe(false);
    }
  });

  it('keeps default credentials where they were, puts named accounts under accounts/, and disables named accounts when GTASKS_CREDENTIALS_PATH is set', () => {
    expect(resolveCredentialsPath(baseEnv(), DEFAULT_ACCOUNT)).toEqual({
      ok: true,
      value: '/home/user/.config/gtasks-mcp/credentials.json',
    });
    expect(resolveCredentialsPath(baseEnv(), AccountName('work'))).toEqual({
      ok: true,
      value: '/home/user/.config/gtasks-mcp/accounts/work.json',
    });
    const isolated = resolveCredentialsPath(
      baseEnv({ GTASKS_CREDENTIALS_PATH: '/custom/creds.json' }),
      AccountName('work'),
    );
    expect(isolated.ok).toBe(false);
    if (!isolated.ok) expect(isolated.error.code).toBe('invalid_config');
  });

  it('lists named accounts from their credentials files, sorted, ignoring anything else', () => {
    expect(accountNamesFromFiles(['work.json', 'home.json', 'notes.txt', 'default.json', 'Bad Name.json'])).toEqual([
      AccountName('home'),
      AccountName('work'),
    ]);
  });

  it('resolves Access Policy path from GTASKS_ACCESS_FILE or config dir and fails fast on blank GTASKS_ACCESS_FILE (D46)', () => {
    expect(resolveAccessPolicyPath(baseEnv())).toEqual({
      ok: true,
      value: { path: '/home/user/.config/gtasks-mcp/access.json', explicit: false },
    });
    expect(resolveAccessPolicyPath(baseEnv({ GTASKS_ACCESS_FILE: ' /etc/gtasks/access.json ' }))).toEqual({
      ok: true,
      value: { path: '/etc/gtasks/access.json', explicit: true },
    });
    const blank = resolveAccessPolicyPath(baseEnv({ GTASKS_ACCESS_FILE: '   ' }));
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error.code).toBe('invalid_config');
  });
});
