import type { AccessMode, Nominal } from '../shared/types.ts';

export type { AccessMode };

export const TASKS_RW_SCOPE = 'https://www.googleapis.com/auth/tasks' as const;
export const TASKS_READONLY_SCOPE = 'https://www.googleapis.com/auth/tasks.readonly' as const;

export type Platform = 'darwin' | 'linux' | 'win32';

export type EnvSnapshot = {
  readonly platform: Platform;
  readonly homeDir: string;
  readonly vars: Readonly<Record<string, string | undefined>>;
};

export type OAuthClientConfigSource = 'env-inline' | 'env-path' | 'default-config-dir';

export type OAuthClientConfig = {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri?: string;
  readonly source: OAuthClientConfigSource;
  readonly path?: string;
};

export type ClientConfigLookup =
  | {
      readonly kind: 'inline';
      readonly config: OAuthClientConfig;
    }
  | {
      readonly kind: 'file';
      readonly source: 'env-path' | 'default-config-dir';
      readonly path: string;
    };

export type AccessPolicyLookup = {
  readonly path: string;
  readonly explicit: boolean;
};

/**
 * Account: a name for one set of OAuth Credentials, so one installation can reach several Google accounts (D43).
 * `default` is the credentials file every earlier version used.
 */
export type AccountName = Nominal<string, 'AccountName'>;
export const AccountName = (name: string): AccountName => name as AccountName;
export const DEFAULT_ACCOUNT: AccountName = AccountName('default');

export type OAuthCredentials = {
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly expiryDate?: number;
  readonly scope?: string;
  readonly tokenType?: string;
};

export type AuthStatus = {
  readonly configured: boolean;
  readonly configSource?: OAuthClientConfigSource;
  readonly configPath?: string;
  readonly configError?: string;
  readonly authenticated: boolean;
  /** Set when a named Account is in use, never for `default` (D43). */
  readonly account?: AccountName;
  readonly credentialsPath: string;
  readonly credentialsError?: string;
  readonly accessMode: AccessMode;
  readonly expired?: boolean;
  readonly expiresAt?: string;
};

export type AuthErrorCode =
  | 'invalid_config'
  | 'missing_config'
  | 'invalid_credentials'
  | 'missing_credentials'
  | 'oauth_failed'
  | 'oauth_timeout'
  | 'invalid_grant'
  | 'storage_failed';

export type AuthError = {
  readonly code: AuthErrorCode;
  readonly message: string;
};

export type AuthorizationRequest = {
  readonly authUrl: string;
  readonly redirectUri: string;
  readonly scope: string;
  readonly state: string;
  readonly codeChallenge: string;
};

export type LoopbackCallbackResult =
  | {
      readonly kind: 'code';
      readonly code: string;
      readonly state: string | undefined;
    }
  | {
      readonly kind: 'error';
      readonly error: string;
      readonly description?: string;
    }
  | {
      readonly kind: 'timeout';
    };

export type CredentialAction =
  | {
      readonly kind: 'use';
      readonly credentials: OAuthCredentials;
    }
  | {
      readonly kind: 'refresh';
      readonly refreshToken: string;
    };
