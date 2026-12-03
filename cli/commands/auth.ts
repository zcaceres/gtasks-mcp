import type { AuthError, OAuthClientConfig, OAuthCredentials } from '../../src/auth/nouns.ts';
import { accessMode, authStatus } from '../../src/auth/queries.ts';
import {
  buildAuthorizationRequest,
  CREDENTIALS_FILE_MODE,
  finalizeAuthenticatedCredentials,
  LOOPBACK_TIMEOUT_MS,
  mapRefreshError,
  mergeRefreshedCredentials,
  parseCredentialsFile,
  parseReadOnlyEnv,
  planClientConfigLookup,
  planCredentialRefresh,
  resolveClientConfig,
  resolveCredentialsPath,
  selectRevocationToken,
  serializeCredentialsFile,
  validateLoopbackCallback,
} from '../../src/auth/verbs.ts';
import { redactSecrets } from '../../src/shared/redact.ts';
import { err, ok, type Result } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';
import type { World } from '../world.ts';

const loadClientConfig = async (world: World): Promise<Result<OAuthClientConfig, AuthError>> => {
  const envSnapshot = world.env.read();
  const lookup = planClientConfigLookup(envSnapshot);
  if (!lookup.ok) return lookup;
  if (lookup.value.kind === 'inline') {
    return resolveClientConfig(lookup.value, undefined);
  }
  const file = await world.fs.readFile(lookup.value.path);
  if (!file.ok) {
    return err({ code: 'storage_failed', message: file.error });
  }
  return resolveClientConfig(lookup.value, file.value);
};

const loadStoredCredentials = async (
  world: World,
): Promise<Result<{ readonly path: string; readonly credentials: OAuthCredentials | undefined }, AuthError>> => {
  const envSnapshot = world.env.read();
  const pathResult = resolveCredentialsPath(envSnapshot);
  if (!pathResult.ok) return pathResult;
  const file = await world.fs.readFile(pathResult.value);
  if (!file.ok) {
    return err({ code: 'storage_failed', message: file.error });
  }
  if (file.value === undefined) {
    return ok({ path: pathResult.value, credentials: undefined });
  }
  const parsed = parseCredentialsFile(file.value, pathResult.value);
  if (!parsed.ok) return parsed;
  return ok({ path: pathResult.value, credentials: parsed.value });
};

export const resolveClientConfigCommand: Command = {
  kind: 'domain',
  usage: 'resolve-client-config',
  summary: 'resolve OAuth Client Config from env or local filesystem (never prints secrets)',
  run: async (args, world) => {
    if (args.length > 0) return err(`usage: ${resolveClientConfigCommand.usage}`);
    const resolved = await loadClientConfig(world);
    if (!resolved.ok) return err(resolved.error.message);
    const { source, clientId, path } = resolved.value;
    return ok([`source=${source} clientId=${clientId} path=${path ?? 'inline'}`]);
  },
};

export const accessModeCommand: Command = {
  kind: 'domain',
  usage: 'access-mode [--read-only]',
  summary: 'compute effective Access Mode from --read-only, GTASKS_READ_ONLY, and stored credentials',
  run: async (args, world) => {
    const flagReadOnly = args.includes('--read-only');
    if (args.some((arg) => arg !== '--read-only')) {
      return err(`usage: ${accessModeCommand.usage}`);
    }
    const envSnapshot = world.env.read();
    const readOnlyEnv = parseReadOnlyEnv(envSnapshot);
    if (!readOnlyEnv.ok) return err(readOnlyEnv.error.message);

    const loaded = await loadStoredCredentials(world);
    if (!loaded.ok) return err(loaded.error.message);

    const mode = accessMode({
      flagReadOnly,
      envReadOnly: readOnlyEnv.value,
      ...(loaded.value.credentials !== undefined ? { credentials: loaded.value.credentials } : {}),
    });
    return ok([`accessMode=${mode}`]);
  },
};

export const authStatusCommand: Command = {
  kind: 'domain',
  usage: 'auth-status',
  summary: 'inspect derived Auth Status without printing secrets',
  run: async (args, world) => {
    if (args.length > 0) return err(`usage: ${authStatusCommand.usage}`);
    const envSnapshot = world.env.read();
    const readOnlyEnv = parseReadOnlyEnv(envSnapshot);
    if (!readOnlyEnv.ok) return err(readOnlyEnv.error.message);
    const clientConfig = await loadClientConfig(world);
    const credsPathRes = resolveCredentialsPath(envSnapshot);
    const credentialsPath = credsPathRes.ok ? credsPathRes.value : '<invalid>';
    const loadedCreds = await loadStoredCredentials(world);
    const credentialsResult: Result<OAuthCredentials | undefined, AuthError> = loadedCreds.ok
      ? ok(loadedCreds.value.credentials)
      : loadedCreds;

    const status = authStatus({
      clientConfig,
      credentialsPath,
      credentials: credentialsResult,
      envReadOnly: readOnlyEnv.value,
      now: world.clock.now(),
    });

    const lines: string[] = [`configured: ${status.configured}`];
    if (status.configSource !== undefined) lines.push(`configSource: ${status.configSource}`);
    if (status.configPath !== undefined) lines.push(`configPath: ${status.configPath}`);
    if (status.configError !== undefined) lines.push(`configError: ${status.configError}`);
    lines.push(`authenticated: ${status.authenticated}`);
    lines.push(`credentialsPath: ${status.credentialsPath}`);
    if (status.credentialsError !== undefined) lines.push(`credentialsError: ${status.credentialsError}`);
    lines.push(`accessMode: ${status.accessMode}`);
    if (status.expired !== undefined) lines.push(`expired: ${status.expired}`);
    if (status.expiresAt !== undefined) lines.push(`expiresAt: ${status.expiresAt}`);
    return ok(lines);
  },
};

export const authenticateCommand: Command = {
  kind: 'domain',
  usage: 'authenticate [--no-browser] [--read-only]',
  summary: 'run loopback OAuth 2.0 login and persist 0600 credentials',
  run: async (args, world) => {
    const noBrowser = args.includes('--no-browser');
    const flagReadOnly = args.includes('--read-only');
    if (args.some((arg) => arg !== '--no-browser' && arg !== '--read-only')) {
      return err(`usage: ${authenticateCommand.usage}`);
    }

    const envSnapshot = world.env.read();
    const readOnlyEnv = parseReadOnlyEnv(envSnapshot);
    if (!readOnlyEnv.ok) return err(readOnlyEnv.error.message);
    const readOnly = flagReadOnly || readOnlyEnv.value;

    const configResult = await loadClientConfig(world);
    if (!configResult.ok) return err(configResult.error.message);
    const config = configResult.value;

    const credsPathResult = resolveCredentialsPath(envSnapshot);
    if (!credsPathResult.ok) return err(credsPathResult.error.message);
    const credsPath = credsPathResult.value;

    const authReq = buildAuthorizationRequest(config, {
      redirectUri: 'http://127.0.0.1:41234/oauth2callback',
      state: 'harness-csrf-state',
      codeChallenge: 'harness-pkce-challenge',
      readOnly,
    });
    if (!authReq.ok) return err(authReq.error.message);

    const callback = await world.oauth.runLoopback(authReq.value, {
      noBrowser,
      timeoutMs: LOOPBACK_TIMEOUT_MS,
    });
    const codeResult = validateLoopbackCallback(authReq.value.state, callback, [config.clientSecret]);
    if (!codeResult.ok) return err(codeResult.error.message);

    const exchanged = await world.oauth.exchangeCode({
      config,
      code: codeResult.value,
      redirectUri: authReq.value.redirectUri,
      codeVerifier: 'harness-pkce-verifier',
    });
    if (!exchanged.ok) {
      return err(`OAuth token exchange failed: ${redactSecrets(exchanged.error, [config.clientSecret])}`);
    }

    const finalized = finalizeAuthenticatedCredentials(exchanged.value, authReq.value.scope);
    if (!finalized.ok) return err(finalized.error.message);

    const written = await world.fs.writeFile(
      credsPath,
      serializeCredentialsFile(finalized.value),
      CREDENTIALS_FILE_MODE,
    );
    if (!written.ok) {
      return err(
        `Failed to save OAuth credentials at ${credsPath}: ${redactSecrets(written.error, [
          config.clientSecret,
          finalized.value.accessToken,
          finalized.value.refreshToken,
        ])}`,
      );
    }

    const browserLabel = noBrowser ? 'skipped' : 'opened';
    return ok([
      `authenticated scope=${finalized.value.scope ?? authReq.value.scope} browser=${browserLabel} path=${credsPath}`,
    ]);
  },
};

export const logoutCommand: Command = {
  kind: 'domain',
  usage: 'logout',
  summary: 'best-effort revoke stored token and delete local credentials file',
  run: async (args, world) => {
    if (args.length > 0) return err(`usage: ${logoutCommand.usage}`);
    const credsPathResult = resolveCredentialsPath(world.env.read());
    if (!credsPathResult.ok) return err(credsPathResult.error.message);
    const credsPath = credsPathResult.value;

    const existing = await world.fs.readFile(credsPath);
    let revokedStatus: 'true' | 'false' | 'skipped' = 'skipped';
    if (existing.ok && existing.value !== undefined) {
      const parsed = parseCredentialsFile(existing.value, credsPath);
      const token = parsed.ok ? selectRevocationToken(parsed.value) : undefined;
      if (token !== undefined) {
        const revoked = await world.oauth.revokeToken(token);
        revokedStatus = revoked.ok ? 'true' : 'false';
      }
    }

    const removed = await world.fs.removeFile(credsPath);
    if (!removed.ok) {
      return err(`Failed to remove OAuth credentials at ${credsPath}: ${removed.error}`);
    }
    return ok([`logged-out revoked=${revokedStatus} removed=${removed.value} path=${credsPath}`]);
  },
};

export const refreshCredentialsCommand: Command = {
  kind: 'domain',
  usage: 'refresh-credentials',
  summary: 'headlessly load active OAuth Credentials, refreshing proactively within 60s of expiry',
  run: async (args, world) => {
    if (args.length > 0) return err(`usage: ${refreshCredentialsCommand.usage}`);

    const configResult = await loadClientConfig(world);
    if (!configResult.ok) return err(configResult.error.message);
    const config = configResult.value;

    const loaded = await loadStoredCredentials(world);
    if (!loaded.ok) return err(loaded.error.message);
    const { path: credsPath, credentials } = loaded.value;

    const actionResult = planCredentialRefresh(credentials, world.clock.now());
    if (!actionResult.ok) return err(actionResult.error.message);

    const action = actionResult.value;
    switch (action.kind) {
      case 'use': {
        const expiresAt =
          action.credentials.expiryDate !== undefined
            ? new Date(action.credentials.expiryDate).toISOString()
            : 'unknown';
        return ok([`active refreshed=false expiresAt=${expiresAt} browserOpens=${world.oauth.browserOpenCount()}`]);
      }
      case 'refresh': {
        const existing = credentials;
        if (!existing) {
          return err('Not authenticated: OAuth credentials not found. Run `gtasks auth login` first.');
        }
        const refreshed = await world.oauth.refreshToken({
          config,
          refreshToken: action.refreshToken,
        });
        if (!refreshed.ok) {
          const mapped = mapRefreshError(refreshed.error, [
            config.clientSecret,
            existing.accessToken,
            existing.refreshToken,
          ]);
          return err(mapped.message);
        }

        const merged = mergeRefreshedCredentials(existing, refreshed.value);
        if (!merged.ok) return err(merged.error.message);

        const written = await world.fs.writeFile(
          credsPath,
          serializeCredentialsFile(merged.value),
          CREDENTIALS_FILE_MODE,
        );
        if (!written.ok) {
          return err(
            `Failed to save OAuth credentials at ${credsPath}: ${redactSecrets(written.error, [
              config.clientSecret,
              merged.value.accessToken,
              merged.value.refreshToken,
            ])}`,
          );
        }

        const rotated = merged.value.refreshToken !== undefined && merged.value.refreshToken !== existing.refreshToken;
        const expiresAt =
          merged.value.expiryDate !== undefined ? new Date(merged.value.expiryDate).toISOString() : 'unknown';
        return ok([
          `active refreshed=true hasRefreshToken=${merged.value.refreshToken !== undefined} rotated=${rotated} expiresAt=${expiresAt} browserOpens=${world.oauth.browserOpenCount()}`,
        ]);
      }
      default:
        return action satisfies never;
    }
  },
};
