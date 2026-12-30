import { z } from 'zod';
import { redactSecrets } from '../shared/redact.ts';
import { err, ok, type Result } from '../shared/types.ts';
import {
  type AccessPolicyLookup,
  AccountName,
  type AuthError,
  type AuthorizationRequest,
  type ClientConfigLookup,
  type CredentialAction,
  DEFAULT_ACCOUNT,
  type EnvSnapshot,
  type LoopbackCallbackResult,
  type OAuthClientConfig,
  type OAuthCredentials,
  TASKS_READONLY_SCOPE,
  TASKS_RW_SCOPE,
} from './nouns.ts';

const CONFIG_DIR_NAME = 'gtasks-mcp';
const DEFAULT_KEYS_FILENAME = 'gcp-oauth.keys.json';
const DEFAULT_CREDENTIALS_FILENAME = 'credentials.json';
const ACCOUNTS_DIR_NAME = 'accounts';
const ACCOUNT_FILE_SUFFIX = '.json';
const ACCOUNT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const nonEmptyTrimmed = z.string().trim().min(1);

const oauthClientEntrySchema = z.object({
  client_id: nonEmptyTrimmed,
  client_secret: nonEmptyTrimmed,
  redirect_uris: z.array(z.string()).optional(),
});

const oauthKeysFileSchema = z
  .object({
    installed: oauthClientEntrySchema.optional(),
    web: oauthClientEntrySchema.optional(),
  })
  .refine((data) => data.installed !== undefined || data.web !== undefined, {
    message: 'expected installed or web client',
  });

const credentialsFileSchema = z.object({
  access_token: z.string().optional(),
  refresh_token: z.string().optional(),
  expiry_date: z.number().finite().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

const joinPath = (platform: EnvSnapshot['platform'], ...segments: readonly string[]): string => {
  const sep = platform === 'win32' ? '\\' : '/';
  return segments
    .map((segment, index) => {
      if (index === 0) return segment.replace(/[\\/]+$/, '');
      return segment.replace(/^[\\/]+|[\\/]+$/g, '');
    })
    .join(sep);
};

const defaultConfigDir = (env: EnvSnapshot): string => {
  if (env.platform === 'win32') {
    const appData = env.vars.APPDATA?.trim();
    if (appData && appData.length > 0) {
      return joinPath('win32', appData, CONFIG_DIR_NAME);
    }
    return joinPath('win32', env.homeDir, 'AppData', 'Roaming', CONFIG_DIR_NAME);
  }
  const xdg = env.vars.XDG_CONFIG_HOME?.trim();
  if (xdg && xdg.length > 0) {
    return joinPath(env.platform, xdg, CONFIG_DIR_NAME);
  }
  return joinPath(env.platform, env.homeDir, '.config', CONFIG_DIR_NAME);
};

/** Plans where to load OAuth Client Config using strict precedence (D14). */
export const planClientConfigLookup = (env: EnvSnapshot): Result<ClientConfigLookup, AuthError> => {
  const hasClientId = Object.hasOwn(env.vars, 'GTASKS_CLIENT_ID') && env.vars.GTASKS_CLIENT_ID !== undefined;
  const hasClientSecret =
    Object.hasOwn(env.vars, 'GTASKS_CLIENT_SECRET') && env.vars.GTASKS_CLIENT_SECRET !== undefined;

  if (hasClientId || hasClientSecret) {
    const clientId = env.vars.GTASKS_CLIENT_ID?.trim() ?? '';
    const clientSecret = env.vars.GTASKS_CLIENT_SECRET?.trim() ?? '';
    if (clientId.length === 0 || clientSecret.length === 0) {
      return err({
        code: 'invalid_config',
        message: 'Both GTASKS_CLIENT_ID and GTASKS_CLIENT_SECRET must be non-empty when using inline OAuth credentials',
      });
    }
    return ok({
      kind: 'inline',
      config: {
        clientId,
        clientSecret,
        source: 'env-inline',
      },
    });
  }

  const hasKeysPath =
    Object.hasOwn(env.vars, 'GTASKS_OAUTH_KEYS_PATH') && env.vars.GTASKS_OAUTH_KEYS_PATH !== undefined;
  if (hasKeysPath) {
    const keysPath = env.vars.GTASKS_OAUTH_KEYS_PATH?.trim() ?? '';
    if (keysPath.length === 0) {
      return err({
        code: 'invalid_config',
        message: 'GTASKS_OAUTH_KEYS_PATH must not be blank',
      });
    }
    return ok({
      kind: 'file',
      source: 'env-path',
      path: keysPath,
    });
  }

  return ok({
    kind: 'file',
    source: 'default-config-dir',
    path: joinPath(env.platform, defaultConfigDir(env), DEFAULT_KEYS_FILENAME),
  });
};

/** Resolves and validates OAuth Client Config from a planned lookup and optional file contents (D6, D14, I6). */
export const resolveClientConfig = (
  lookup: ClientConfigLookup,
  fileText: string | undefined,
): Result<OAuthClientConfig, AuthError> => {
  switch (lookup.kind) {
    case 'inline':
      return ok(lookup.config);
    case 'file': {
      if (fileText === undefined) {
        const message =
          lookup.source === 'env-path'
            ? `OAuth client keys file not found at ${lookup.path}`
            : `OAuth client keys file not found at ${lookup.path} (set GTASKS_OAUTH_KEYS_PATH or GTASKS_CLIENT_ID and GTASKS_CLIENT_SECRET)`;
        return err({ code: 'missing_config', message });
      }

      let raw: unknown;
      try {
        raw = JSON.parse(fileText);
      } catch {
        return err({
          code: 'invalid_config',
          message: `Invalid OAuth client keys file at ${lookup.path}: expected installed or web client with non-empty client_id and client_secret`,
        });
      }

      const parsed = oauthKeysFileSchema.safeParse(raw);
      if (!parsed.success) {
        return err({
          code: 'invalid_config',
          message: `Invalid OAuth client keys file at ${lookup.path}: expected installed or web client with non-empty client_id and client_secret`,
        });
      }

      const entry = parsed.data.installed ?? parsed.data.web;
      if (!entry) {
        return err({
          code: 'invalid_config',
          message: `Invalid OAuth client keys file at ${lookup.path}: expected installed or web client with non-empty client_id and client_secret`,
        });
      }

      const firstRedirect = entry.redirect_uris?.[0];
      const config: OAuthClientConfig = {
        clientId: entry.client_id,
        clientSecret: entry.client_secret,
        source: lookup.source,
        path: lookup.path,
        ...(firstRedirect !== undefined && firstRedirect.length > 0 ? { redirectUri: firstRedirect } : {}),
      };
      return ok(config);
    }
    default:
      return lookup satisfies never;
  }
};

/** Parses an Account name: 1-32 lowercase letters, digits, `-` or `_`, starting with a letter or digit (D43). */
export const parseAccountName = (raw: string): Result<AccountName, AuthError> => {
  const name = raw.trim().toLowerCase();
  if (!ACCOUNT_NAME_RE.test(name)) {
    return err({
      code: 'invalid_config',
      message: `Invalid account name "${raw}": use 1-32 lowercase letters, digits, "-" or "_"`,
    });
  }
  return ok(AccountName(name));
};

/** The directory holding each named Account's OAuth Credentials (D43). */
export const accountsDir = (env: EnvSnapshot): string =>
  joinPath(env.platform, defaultConfigDir(env), ACCOUNTS_DIR_NAME);

/** The Accounts whose credentials files are among `files` (names in `accountsDir`), sorted, never `default` (D43). */
export const accountNamesFromFiles = (files: readonly string[]): readonly AccountName[] =>
  files
    .filter((file) => file.endsWith(ACCOUNT_FILE_SUFFIX))
    .map((file) => file.slice(0, -ACCOUNT_FILE_SUFFIX.length))
    .filter((name) => ACCOUNT_NAME_RE.test(name) && name !== DEFAULT_ACCOUNT)
    .sort()
    .map(AccountName);

/** True when GTASKS_CREDENTIALS_PATH is explicitly configured (single-credential-file isolation, D14, D43). */
export const hasExplicitCredentialsPath = (env: EnvSnapshot): boolean =>
  Object.hasOwn(env.vars, 'GTASKS_CREDENTIALS_PATH') && env.vars.GTASKS_CREDENTIALS_PATH !== undefined;

/**
 * Resolves the OAuth Credentials file path (D6, D14). The `default` Account uses GTASKS_CREDENTIALS_PATH or
 * `<configDir>/credentials.json`; a named one uses `<configDir>/accounts/<name>.json` unless GTASKS_CREDENTIALS_PATH
 * is explicitly set (D43).
 */
export const resolveCredentialsPath = (
  env: EnvSnapshot,
  account: AccountName = DEFAULT_ACCOUNT,
): Result<string, AuthError> => {
  const hasCredsPath = hasExplicitCredentialsPath(env);
  if (account !== DEFAULT_ACCOUNT) {
    if (hasCredsPath) {
      return err({
        code: 'invalid_config',
        message: 'Named accounts are disabled when GTASKS_CREDENTIALS_PATH is set; unset it to use --account',
      });
    }
    return ok(joinPath(env.platform, accountsDir(env), `${account}${ACCOUNT_FILE_SUFFIX}`));
  }
  if (hasCredsPath) {
    const credsPath = env.vars.GTASKS_CREDENTIALS_PATH?.trim() ?? '';
    if (credsPath.length === 0) {
      return err({
        code: 'invalid_config',
        message: 'GTASKS_CREDENTIALS_PATH must not be blank',
      });
    }
    return ok(credsPath);
  }
  return ok(joinPath(env.platform, defaultConfigDir(env), DEFAULT_CREDENTIALS_FILENAME));
};

/** Parses stored credentials JSON into typed OAuthCredentials without leaking secrets on failure (D6, I6). */
export const parseCredentialsFile = (raw: string, path: string): Result<OAuthCredentials, AuthError> => {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return err({
      code: 'invalid_credentials',
      message: `Invalid OAuth credentials file at ${path}: malformed JSON or schema`,
    });
  }

  const parsed = credentialsFileSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return err({
      code: 'invalid_credentials',
      message: `Invalid OAuth credentials file at ${path}: malformed JSON or schema`,
    });
  }

  const data = parsed.data;
  const creds: OAuthCredentials = {
    ...(data.access_token !== undefined ? { accessToken: data.access_token } : {}),
    ...(data.refresh_token !== undefined ? { refreshToken: data.refresh_token } : {}),
    ...(data.expiry_date !== undefined ? { expiryDate: data.expiry_date } : {}),
    ...(data.scope !== undefined ? { scope: data.scope } : {}),
    ...(data.token_type !== undefined ? { tokenType: data.token_type } : {}),
  };
  return ok(creds);
};

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';

export const LOOPBACK_TIMEOUT_MS = 120_000;
export const CREDENTIALS_FILE_MODE = 0o600;

/** Strictly parses GTASKS_READ_ONLY (true/1/false/0, case-insensitive; invalid values fail fast) (D30). */
export const parseReadOnlyEnv = (env: EnvSnapshot): Result<boolean, AuthError> => {
  const raw = env.vars.GTASKS_READ_ONLY;
  if (raw === undefined || raw.trim().length === 0) {
    return ok(false);
  }
  const lowered = raw.trim().toLowerCase();
  if (lowered === 'true' || lowered === '1') return ok(true);
  if (lowered === 'false' || lowered === '0') return ok(false);
  return err({
    code: 'invalid_config',
    message: `Invalid GTASKS_READ_ONLY "${raw}": expected true, false, 1, or 0`,
  });
};

/** Builds a Google OAuth 2.0 loopback authorization URL with CSRF state, PKCE S256, offline access, and consent prompt (D13, D16, D30). */
export const buildAuthorizationRequest = (
  config: OAuthClientConfig,
  params: {
    readonly redirectUri: string;
    readonly state: string;
    readonly codeChallenge: string;
    readonly readOnly?: boolean;
  },
): Result<AuthorizationRequest, AuthError> => {
  let parsedRedirect: URL;
  try {
    parsedRedirect = new URL(params.redirectUri);
  } catch {
    return err({ code: 'invalid_config', message: 'Loopback redirect URI must use http://127.0.0.1:<port>' });
  }
  if (parsedRedirect.protocol !== 'http:' || parsedRedirect.hostname !== '127.0.0.1' || parsedRedirect.port === '') {
    return err({ code: 'invalid_config', message: 'Loopback redirect URI must use http://127.0.0.1:<port>' });
  }

  const state = params.state.trim();
  const codeChallenge = params.codeChallenge.trim();
  if (state.length === 0 || codeChallenge.length === 0) {
    return err({ code: 'invalid_config', message: 'OAuth state and PKCE code challenge must be non-empty' });
  }

  const scope = params.readOnly === true ? TASKS_READONLY_SCOPE : TASKS_RW_SCOPE;
  const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
  authUrl.searchParams.set('client_id', config.clientId);
  authUrl.searchParams.set('redirect_uri', params.redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', scope);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');

  return ok({
    authUrl: authUrl.toString(),
    redirectUri: params.redirectUri,
    scope,
    state,
    codeChallenge,
  });
};

/** Validates the loopback OAuth callback against expected CSRF state and error/timeout outcomes (D16, I6). */
export const validateLoopbackCallback = (
  expectedState: string,
  callback: LoopbackCallbackResult,
  secrets: readonly (string | undefined)[] = [],
): Result<string, AuthError> => {
  switch (callback.kind) {
    case 'timeout':
      return err({
        code: 'oauth_timeout',
        message: 'OAuth login timed out after 120s without receiving a callback',
      });
    case 'error': {
      const detail = callback.description ? `${callback.error} (${callback.description})` : callback.error;
      return err({
        code: 'oauth_failed',
        message: `OAuth authorization failed: ${redactSecrets(detail, secrets)}`,
      });
    }
    case 'code': {
      if (callback.state !== expectedState) {
        return err({
          code: 'oauth_failed',
          message: 'OAuth callback state mismatch: possible CSRF attempt',
        });
      }
      const trimmed = callback.code.trim();
      if (trimmed.length === 0) {
        return err({
          code: 'oauth_failed',
          message: 'OAuth callback missing authorization code',
        });
      }
      return ok(trimmed);
    }
    default:
      return callback satisfies never;
  }
};

/** Finalizes exchanged OAuth tokens into validated OAuthCredentials (D6, D13). */
export const finalizeAuthenticatedCredentials = (
  exchanged: OAuthCredentials,
  requestedScope: string,
): Result<OAuthCredentials, AuthError> => {
  const accessToken = exchanged.accessToken?.trim() ?? '';
  if (accessToken.length === 0) {
    return err({
      code: 'oauth_failed',
      message: 'OAuth token exchange returned no access token',
    });
  }
  const scope = exchanged.scope?.trim() || requestedScope;
  return ok({
    accessToken,
    ...(exchanged.refreshToken !== undefined && exchanged.refreshToken.length > 0
      ? { refreshToken: exchanged.refreshToken }
      : {}),
    ...(exchanged.expiryDate !== undefined ? { expiryDate: exchanged.expiryDate } : {}),
    scope,
    ...(exchanged.tokenType !== undefined ? { tokenType: exchanged.tokenType } : {}),
  });
};

/** Serializes OAuthCredentials into snake_case JSON for 0600 persistence (D6, I2). */
export const serializeCredentialsFile = (creds: OAuthCredentials): string => {
  const payload: Record<string, string | number> = {};
  if (creds.accessToken !== undefined) payload.access_token = creds.accessToken;
  if (creds.refreshToken !== undefined) payload.refresh_token = creds.refreshToken;
  if (creds.expiryDate !== undefined) payload.expiry_date = creds.expiryDate;
  if (creds.scope !== undefined) payload.scope = creds.scope;
  if (creds.tokenType !== undefined) payload.token_type = creds.tokenType;
  return JSON.stringify(payload, null, 2);
};

/** Selects the best token (refresh token preferred over access token) for best-effort revocation on logout (D13). */
export const selectRevocationToken = (creds: OAuthCredentials | undefined): string | undefined => {
  if (!creds) return undefined;
  return creds.refreshToken ?? creds.accessToken;
};

export const REFRESH_BUFFER_MS = 60_000;

/** Evaluates whether stored OAuthCredentials can be used as-is or need proactive refresh (D15, I3). */
export const planCredentialRefresh = (
  creds: OAuthCredentials | undefined,
  now: Date,
): Result<CredentialAction, AuthError> => {
  if (creds === undefined) {
    return err({
      code: 'missing_credentials',
      message: 'Not authenticated: OAuth credentials not found. Run `gtasks auth login` first.',
    });
  }

  const hasAccessToken = (creds.accessToken?.trim().length ?? 0) > 0;
  const isExpiring = creds.expiryDate !== undefined && creds.expiryDate - now.getTime() <= REFRESH_BUFFER_MS;

  if (hasAccessToken && !isExpiring) {
    return ok({ kind: 'use', credentials: creds });
  }

  const refreshToken = creds.refreshToken?.trim() ?? '';
  if (refreshToken.length === 0) {
    return err({
      code: 'invalid_grant',
      message:
        'OAuth access token is expired and no refresh token is available. Run `gtasks auth login` to re-authenticate.',
    });
  }

  return ok({ kind: 'refresh', refreshToken });
};

/** Merges refreshed tokens onto existing credentials without clobbering refreshToken (D15, I2). */
export const mergeRefreshedCredentials = (
  existing: OAuthCredentials,
  refreshed: OAuthCredentials,
): Result<OAuthCredentials, AuthError> => {
  const accessToken = refreshed.accessToken?.trim() ?? '';
  if (accessToken.length === 0) {
    return err({
      code: 'oauth_failed',
      message: 'OAuth token refresh returned no access token',
    });
  }

  const refreshToken = refreshed.refreshToken?.trim() || existing.refreshToken;
  const expiryDate = refreshed.expiryDate ?? existing.expiryDate;
  const scope = refreshed.scope?.trim() || existing.scope;
  const tokenType = refreshed.tokenType ?? existing.tokenType;

  return ok({
    accessToken,
    ...(refreshToken !== undefined && refreshToken.length > 0 ? { refreshToken } : {}),
    ...(expiryDate !== undefined ? { expiryDate } : {}),
    ...(scope !== undefined && scope.length > 0 ? { scope } : {}),
    ...(tokenType !== undefined && tokenType.length > 0 ? { tokenType } : {}),
  });
};

/** Maps a refresh port failure into a typed, secret-redacted AuthError (D15, I6). */
export const mapRefreshError = (
  failure: { readonly kind: 'invalid_grant' | 'network' | 'other'; readonly message: string },
  secrets: readonly (string | undefined)[] = [],
): AuthError => {
  switch (failure.kind) {
    case 'invalid_grant':
      return {
        code: 'invalid_grant',
        message: 'OAuth refresh token expired or revoked (invalid_grant). Run `gtasks auth login` to re-authenticate.',
      };
    case 'network':
    case 'other':
      return {
        code: 'oauth_failed',
        message: `Failed to refresh OAuth token: ${redactSecrets(failure.message, secrets)}`,
      };
    default:
      return failure.kind satisfies never;
  }
};

/**
 * Resolves the Access Policy file path (`GTASKS_ACCESS_FILE` or `<configDir>/access.json`), failing fast when
 * `GTASKS_ACCESS_FILE` is explicitly set to a blank value (D46).
 */
export const resolveAccessPolicyPath = (env: EnvSnapshot): Result<AccessPolicyLookup, AuthError> => {
  if (Object.hasOwn(env.vars, 'GTASKS_ACCESS_FILE') && env.vars.GTASKS_ACCESS_FILE !== undefined) {
    const trimmed = env.vars.GTASKS_ACCESS_FILE.trim();
    if (trimmed.length === 0) {
      return err({
        code: 'invalid_config',
        message: 'GTASKS_ACCESS_FILE must not be blank',
      });
    }
    return ok({ path: trimmed, explicit: true });
  }
  return ok({ path: joinPath(env.platform, defaultConfigDir(env), 'access.json'), explicit: false });
};
