import type { Result } from '../shared/types.ts';
import type {
  AuthorizationRequest,
  EnvSnapshot,
  LoopbackCallbackResult,
  OAuthClientConfig,
  OAuthCredentials,
} from './nouns.ts';

export type Now = () => Date;

export type ReadEnv = () => EnvSnapshot;

export type FileStat = {
  readonly mode: number;
};

export type ReadFile = (path: string) => Promise<Result<string | undefined, string>>;

export type WriteFile = (path: string, content: string, mode: number) => Promise<Result<void, string>>;

/** Names of the files directly in a directory; an absent directory has none (D43). */
export type ListFiles = (dir: string) => Promise<Result<readonly string[], string>>;

export type RemoveFile = (path: string) => Promise<Result<boolean, string>>;

export type RunLoopbackCallback = (
  request: AuthorizationRequest,
  options: { readonly noBrowser: boolean; readonly timeoutMs: number },
) => Promise<LoopbackCallbackResult>;

export type ExchangeAuthCode = (input: {
  readonly config: OAuthClientConfig;
  readonly code: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
}) => Promise<Result<OAuthCredentials, string>>;

export type RefreshAccessToken = (input: {
  readonly config: OAuthClientConfig;
  readonly refreshToken: string;
}) => Promise<
  Result<OAuthCredentials, { readonly kind: 'invalid_grant' | 'network' | 'other'; readonly message: string }>
>;

export type RevokeToken = (token: string) => Promise<Result<void, string>>;
