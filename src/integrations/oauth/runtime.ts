import {
  type AccessMode,
  type AccountName,
  type AuthError,
  type AuthStatus,
  DEFAULT_ACCOUNT,
  type OAuthClientConfig,
  type OAuthCredentials,
} from '../../auth/nouns.ts';
import type { ListFiles, Now, ReadEnv, ReadFile, RemoveFile, WriteFile } from '../../auth/ports.ts';
import { accessMode, authStatus } from '../../auth/queries.ts';
import {
  accountNamesFromFiles,
  accountsDir,
  buildAuthorizationRequest,
  CREDENTIALS_FILE_MODE,
  finalizeAuthenticatedCredentials,
  hasExplicitCredentialsPath,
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
} from '../../auth/verbs.ts';
import { redactSecrets } from '../../shared/redact.ts';
import { err, ok, type Result } from '../../shared/types.ts';
import {
  type GoogleOAuthAdapter,
  generatePkceAndState,
  openSystemBrowser,
  runLoopbackCallbackServer,
} from './client.ts';

export type AuthRuntimeDeps = {
  readonly readEnv: ReadEnv;
  readonly fs: {
    readonly readFile: ReadFile;
    readonly writeFile: WriteFile;
    readonly removeFile: RemoveFile;
    readonly listFiles: ListFiles;
  };
  readonly oauth: GoogleOAuthAdapter;
  readonly now?: Now;
  readonly openBrowser?: (url: string) => Promise<boolean>;
  /** Which Account's OAuth Credentials to use; `default` when left out (D43). */
  readonly account?: AccountName;
};

export type ActiveSession = {
  readonly accessToken: string;
  readonly refreshed: boolean;
  readonly credentialsPath: string;
};

export type LoginOptions = {
  readonly noBrowser: boolean;
  readonly readOnly?: boolean;
  readonly timeoutMs?: number;
  readonly onAuthUrl?: (authUrl: string) => Promise<void> | void;
};

export type LoginResult = {
  readonly scope: string;
  readonly credentialsPath: string;
  readonly browserOpened: boolean;
};

export type LogoutResult = {
  readonly revoked: boolean | 'skipped';
  readonly removed: boolean;
  readonly credentialsPath: string;
};

export type AuthRuntime = {
  readonly getStatus: (flagReadOnly?: boolean) => Promise<Result<AuthStatus, AuthError>>;
  readonly getAccessMode: (flagReadOnly?: boolean) => Promise<Result<AccessMode, AuthError>>;
  readonly loadActiveSession: () => Promise<Result<ActiveSession, AuthError>>;
  /** The Accounts with stored OAuth Credentials: `default` first when it has some, then named ones (D43). */
  readonly listAccounts: () => Promise<Result<readonly AccountName[], AuthError>>;
  readonly login: (options: LoginOptions) => Promise<Result<LoginResult, AuthError>>;
  readonly logout: () => Promise<Result<LogoutResult, AuthError>>;
};

export const createAuthRuntime = (deps: AuthRuntimeDeps): AuthRuntime => {
  const account = deps.account ?? DEFAULT_ACCOUNT;
  /** Points a "run `gtasks auth login`" hint at this Account (D43). */
  const forAccount = <T>(result: Result<T, AuthError>): Result<T, AuthError> =>
    result.ok || account === DEFAULT_ACCOUNT
      ? result
      : err({
          ...result.error,
          message: result.error.message.replaceAll('`gtasks auth login`', `\`gtasks auth login --account ${account}\``),
        });
  const now: Now = deps.now ?? (() => new Date());
  const openBrowser = deps.openBrowser ?? openSystemBrowser;

  const loadClientConfig = async (): Promise<Result<OAuthClientConfig, AuthError>> => {
    const envSnapshot = deps.readEnv();
    const lookup = planClientConfigLookup(envSnapshot);
    if (!lookup.ok) return lookup;
    if (lookup.value.kind === 'inline') {
      return resolveClientConfig(lookup.value, undefined);
    }
    const file = await deps.fs.readFile(lookup.value.path);
    if (!file.ok) {
      return err({ code: 'storage_failed', message: file.error });
    }
    return resolveClientConfig(lookup.value, file.value);
  };

  const loadCredentials = async (): Promise<
    Result<{ readonly path: string; readonly credentials: OAuthCredentials | undefined }, AuthError>
  > => {
    const pathResult = resolveCredentialsPath(deps.readEnv(), account);
    if (!pathResult.ok) return pathResult;
    const file = await deps.fs.readFile(pathResult.value);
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

  const runtime: AuthRuntime = {
    getStatus: async (flagReadOnly = false): Promise<Result<AuthStatus, AuthError>> => {
      const envSnapshot = deps.readEnv();
      const readOnlyEnv = parseReadOnlyEnv(envSnapshot);
      if (!readOnlyEnv.ok) return readOnlyEnv;
      const clientConfig = await loadClientConfig();
      const pathRes = resolveCredentialsPath(envSnapshot, account);
      const credentialsPath = pathRes.ok ? pathRes.value : '<invalid>';
      const loaded = await loadCredentials();
      const credentials: Result<OAuthCredentials | undefined, AuthError> = loaded.ok
        ? ok(loaded.value.credentials)
        : loaded;

      return ok(
        authStatus({
          clientConfig,
          credentialsPath,
          credentials,
          envReadOnly: readOnlyEnv.value,
          flagReadOnly,
          now: now(),
        }),
      );
    },

    getAccessMode: async (flagReadOnly = false): Promise<Result<AccessMode, AuthError>> => {
      const envSnapshot = deps.readEnv();
      const readOnlyEnv = parseReadOnlyEnv(envSnapshot);
      if (!readOnlyEnv.ok) return readOnlyEnv;
      const loaded = await loadCredentials();
      if (!loaded.ok) return loaded;
      return ok(
        accessMode({
          flagReadOnly,
          envReadOnly: readOnlyEnv.value,
          ...(loaded.value.credentials !== undefined ? { credentials: loaded.value.credentials } : {}),
        }),
      );
    },

    loadActiveSession: async (): Promise<Result<ActiveSession, AuthError>> => {
      const configResult = await loadClientConfig();
      if (!configResult.ok) return configResult;
      const config = configResult.value;

      const loaded = await loadCredentials();
      if (!loaded.ok) return loaded;
      const { path: credentialsPath, credentials } = loaded.value;

      const actionResult = planCredentialRefresh(credentials, now());
      if (!actionResult.ok) return actionResult;

      const action = actionResult.value;
      switch (action.kind) {
        case 'use': {
          const accessToken = action.credentials.accessToken;
          if (!accessToken) {
            return err({
              code: 'missing_credentials',
              message: 'Not authenticated: OAuth credentials not found. Run `gtasks auth login` first.',
            });
          }
          return ok({
            accessToken,
            refreshed: false,
            credentialsPath,
          });
        }
        case 'refresh': {
          if (!credentials) {
            return err({
              code: 'missing_credentials',
              message: 'Not authenticated: OAuth credentials not found. Run `gtasks auth login` first.',
            });
          }
          const refreshed = await deps.oauth.refreshToken({
            config,
            refreshToken: action.refreshToken,
          });
          if (!refreshed.ok) {
            return err(
              mapRefreshError(refreshed.error, [
                config.clientSecret,
                credentials.accessToken,
                credentials.refreshToken,
              ]),
            );
          }

          const merged = mergeRefreshedCredentials(credentials, refreshed.value);
          if (!merged.ok) return merged;

          const written = await deps.fs.writeFile(
            credentialsPath,
            serializeCredentialsFile(merged.value),
            CREDENTIALS_FILE_MODE,
          );
          if (!written.ok) {
            return err({
              code: 'storage_failed',
              message: `Failed to save OAuth credentials at ${credentialsPath}: ${redactSecrets(written.error, [
                config.clientSecret,
                merged.value.accessToken,
                merged.value.refreshToken,
              ])}`,
            });
          }

          const accessToken = merged.value.accessToken;
          if (!accessToken) {
            return err({ code: 'oauth_failed', message: 'OAuth token refresh returned no access token' });
          }

          return ok({
            accessToken,
            refreshed: true,
            credentialsPath,
          });
        }
        default:
          return action satisfies never;
      }
    },

    login: async (options: LoginOptions): Promise<Result<LoginResult, AuthError>> => {
      const envSnapshot = deps.readEnv();
      const readOnlyEnv = parseReadOnlyEnv(envSnapshot);
      if (!readOnlyEnv.ok) return readOnlyEnv;
      const readOnly = options.readOnly === true || readOnlyEnv.value;

      const configResult = await loadClientConfig();
      if (!configResult.ok) return configResult;
      const config = configResult.value;

      const credsPathResult = resolveCredentialsPath(envSnapshot, account);
      if (!credsPathResult.ok) return credsPathResult;
      const credentialsPath = credsPathResult.value;

      const pkce = generatePkceAndState();
      let builtRedirectUri = '';
      let requestedScope = '';
      let browserOpened = false;
      let buildError: AuthError | undefined;

      const callback = await runLoopbackCallbackServer({
        timeoutMs: options.timeoutMs ?? LOOPBACK_TIMEOUT_MS,
        onListen: async (redirectUri) => {
          builtRedirectUri = redirectUri;
          const reqResult = buildAuthorizationRequest(config, {
            redirectUri,
            state: pkce.state,
            codeChallenge: pkce.codeChallenge,
            readOnly,
          });
          if (!reqResult.ok) {
            buildError = reqResult.error;
            throw new Error(reqResult.error.message);
          }
          requestedScope = reqResult.value.scope;
          if (options.onAuthUrl) {
            await options.onAuthUrl(reqResult.value.authUrl);
          }
          if (!options.noBrowser) {
            browserOpened = await openBrowser(reqResult.value.authUrl);
          }
        },
      });

      if (buildError !== undefined) {
        return err(buildError);
      }

      const codeResult = validateLoopbackCallback(pkce.state, callback, [config.clientSecret]);
      if (!codeResult.ok) return codeResult;

      const exchanged = await deps.oauth.exchangeCode({
        config,
        code: codeResult.value,
        redirectUri: builtRedirectUri,
        codeVerifier: pkce.codeVerifier,
      });
      if (!exchanged.ok) {
        return err({
          code: 'oauth_failed',
          message: `OAuth token exchange failed: ${redactSecrets(exchanged.error, [config.clientSecret])}`,
        });
      }

      const finalized = finalizeAuthenticatedCredentials(exchanged.value, requestedScope);
      if (!finalized.ok) return finalized;

      const written = await deps.fs.writeFile(
        credentialsPath,
        serializeCredentialsFile(finalized.value),
        CREDENTIALS_FILE_MODE,
      );
      if (!written.ok) {
        return err({
          code: 'storage_failed',
          message: `Failed to save OAuth credentials at ${credentialsPath}: ${redactSecrets(written.error, [
            config.clientSecret,
            finalized.value.accessToken,
            finalized.value.refreshToken,
          ])}`,
        });
      }

      return ok({
        scope: finalized.value.scope ?? requestedScope,
        credentialsPath,
        browserOpened,
      });
    },

    logout: async (): Promise<Result<LogoutResult, AuthError>> => {
      const pathResult = resolveCredentialsPath(deps.readEnv(), account);
      if (!pathResult.ok) return pathResult;
      const credentialsPath = pathResult.value;

      const existing = await deps.fs.readFile(credentialsPath);
      let revoked: boolean | 'skipped' = 'skipped';
      if (existing.ok && existing.value !== undefined) {
        const parsed = parseCredentialsFile(existing.value, credentialsPath);
        const token = parsed.ok ? selectRevocationToken(parsed.value) : undefined;
        if (token !== undefined) {
          const revokeResult = await deps.oauth.revokeToken(token);
          revoked = revokeResult.ok;
        }
      }

      const removed = await deps.fs.removeFile(credentialsPath);
      if (!removed.ok) {
        return err({
          code: 'storage_failed',
          message: `Failed to remove OAuth credentials at ${credentialsPath}: ${removed.error}`,
        });
      }

      return ok({
        revoked,
        removed: removed.value,
        credentialsPath,
      });
    },
    listAccounts: async (): Promise<Result<readonly AccountName[], AuthError>> => {
      const env = deps.readEnv();
      const defaultPath = resolveCredentialsPath(env, DEFAULT_ACCOUNT);
      if (!defaultPath.ok) return defaultPath;
      const defaultFile = await deps.fs.readFile(defaultPath.value);
      if (!defaultFile.ok) return err({ code: 'storage_failed', message: defaultFile.error });
      if (hasExplicitCredentialsPath(env)) {
        return ok(defaultFile.value !== undefined ? [DEFAULT_ACCOUNT] : []);
      }
      const files = await deps.fs.listFiles(accountsDir(env));
      if (!files.ok) return err({ code: 'storage_failed', message: files.error });
      return ok([...(defaultFile.value !== undefined ? [DEFAULT_ACCOUNT] : []), ...accountNamesFromFiles(files.value)]);
    },
  };

  return {
    ...runtime,
    getStatus: async (flagReadOnly) => {
      const status = await runtime.getStatus(flagReadOnly);
      return status.ok && account !== DEFAULT_ACCOUNT ? ok({ ...status.value, account }) : forAccount(status);
    },
    getAccessMode: async (flagReadOnly) => forAccount(await runtime.getAccessMode(flagReadOnly)),
    loadActiveSession: async () => forAccount(await runtime.loadActiveSession()),
  };
};
