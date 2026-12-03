import { redactSecrets } from '../shared/redact.ts';
import type { Result } from '../shared/types.ts';
import {
  type AccessMode,
  type AuthError,
  type AuthStatus,
  type OAuthClientConfig,
  type OAuthCredentials,
  TASKS_READONLY_SCOPE,
  TASKS_RW_SCOPE,
} from './nouns.ts';

/** Returns true iff scope carries tasks.readonly without full tasks read-write scope (D30). */
export const isReadOnlyScope = (scope: string | undefined): boolean => {
  if (scope === undefined) return false;
  const scopes = new Set(
    scope
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
  return scopes.has(TASKS_READONLY_SCOPE) && !scopes.has(TASKS_RW_SCOPE);
};

/** Derives effective Access Mode from explicit flag, env setting, and stored credentials scope (D30). */
export const accessMode = (input: {
  readonly flagReadOnly: boolean;
  readonly envReadOnly: boolean;
  readonly credentials?: OAuthCredentials;
}): AccessMode => {
  if (input.flagReadOnly || input.envReadOnly || isReadOnlyScope(input.credentials?.scope)) {
    return 'read-only';
  }
  return 'read-write';
};

export type AuthStatusInput = {
  readonly clientConfig: Result<OAuthClientConfig, AuthError>;
  readonly credentialsPath: string;
  readonly credentials: Result<OAuthCredentials | undefined, AuthError>;
  readonly envReadOnly?: boolean;
  readonly flagReadOnly?: boolean;
  readonly now: Date;
};

/** Derived noun Auth Status: summarizes config, credentials, Access Mode, and expiry without secrets (D6, D13, D30, I6). */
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
  const effectiveAccessMode = accessMode({
    flagReadOnly: input.flagReadOnly ?? false,
    envReadOnly: input.envReadOnly ?? false,
    ...(creds !== undefined ? { credentials: creds } : {}),
  });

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
    accessMode: effectiveAccessMode,
    ...(expired !== undefined ? { expired } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
};
