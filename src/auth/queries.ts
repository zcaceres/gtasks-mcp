import type { Result } from '../shared/types.ts';
import type { AuthError, AuthStatus, OAuthClientConfig, OAuthCredentials } from './nouns.ts';
import { redactSecrets } from './verbs.ts';

export type AuthStatusInput = {
  readonly clientConfig: Result<OAuthClientConfig, AuthError>;
  readonly credentialsPath: string;
  readonly credentials: Result<OAuthCredentials | undefined, AuthError>;
  readonly now: Date;
};

/** Derived noun Auth Status: summarizes config, credentials, and expiry without secrets (D6, D13, I6). */
export const authStatus = (input: AuthStatusInput): AuthStatus => {
  const knownSecrets: (string | undefined)[] = [];
  if (input.clientConfig.ok) {
    knownSecrets.push(input.clientConfig.value.clientSecret);
  }
  if (input.credentials.ok && input.credentials.value) {
    knownSecrets.push(input.credentials.value.accessToken, input.credentials.value.refreshToken);
  }

  const configured = input.clientConfig.ok;
  const authenticated = input.credentials.ok && input.credentials.value !== undefined;
  const creds = input.credentials.ok ? input.credentials.value : undefined;
  const expiryDate = creds?.expiryDate;
  const expired = expiryDate !== undefined ? input.now.getTime() >= expiryDate : undefined;
  const expiresAt = expiryDate !== undefined ? new Date(expiryDate).toISOString() : undefined;

  return {
    configured,
    ...(input.clientConfig.ok
      ? {
          configSource: input.clientConfig.value.source,
          ...(input.clientConfig.value.path !== undefined ? { configPath: input.clientConfig.value.path } : {}),
        }
      : {
          configError: redactSecrets(input.clientConfig.error.message, knownSecrets),
        }),
    authenticated,
    credentialsPath: input.credentialsPath,
    ...(!input.credentials.ok
      ? { credentialsError: redactSecrets(input.credentials.error.message, knownSecrets) }
      : {}),
    ...(expired !== undefined ? { expired } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
};
