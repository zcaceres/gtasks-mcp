import type { AuthorizationRequest, LoopbackCallbackResult, OAuthCredentials } from '../../auth/nouns.ts';
import type { ExchangeAuthCode, Now, RefreshAccessToken, RevokeToken, RunLoopbackCallback } from '../../auth/ports.ts';
import { err, ok } from '../../shared/types.ts';

export type CallbackFailureKind = 'state-mismatch' | 'access_denied' | 'timeout';
export type RefreshFailureKind = 'invalid_grant' | 'network';

export type OAuthMock = {
  readonly runLoopback: RunLoopbackCallback;
  readonly exchangeCode: ExchangeAuthCode;
  readonly refreshToken: RefreshAccessToken;
  readonly revokeToken: RevokeToken;
  readonly failNextCallback: (kind: CallbackFailureKind) => void;
  readonly failNextExchange: (reason: string) => void;
  readonly failNextRevoke: (reason: string) => void;
  readonly failNextRefresh: (kind: RefreshFailureKind, reason?: string) => void;
  readonly omitRefreshTokenOnNextRefresh: () => void;
  readonly rotateRefreshTokenOnNextRefresh: (token: string) => void;
  readonly lastRequestedScope: () => string | undefined;
  readonly browserOpenCount: () => number;
  readonly refreshCallCount: () => number;
};

const ONE_HOUR_MS = 3_600_000;

export const createOAuthMock = (now: Now): OAuthMock => {
  let nextCallbackFailure: CallbackFailureKind | undefined;
  let nextExchangeError: string | undefined;
  let nextRevokeError: string | undefined;
  let nextRefreshFailure: { readonly kind: RefreshFailureKind; readonly reason: string } | undefined;
  let omitRefreshOnRefresh = false;
  let rotatedRefreshOnRefresh: string | undefined;
  let lastScope: string | undefined;
  let browserOpens = 0;
  let refreshCalls = 0;
  let tokenSeq = 1;

  return {
    runLoopback: async (
      request: AuthorizationRequest,
      options: { readonly noBrowser: boolean; readonly timeoutMs: number },
    ): Promise<LoopbackCallbackResult> => {
      lastScope = request.scope;
      if (!options.noBrowser) {
        browserOpens += 1;
      }
      const failure = nextCallbackFailure;
      nextCallbackFailure = undefined;
      if (failure === 'timeout') {
        return { kind: 'timeout' };
      }
      if (failure === 'access_denied') {
        return { kind: 'error', error: 'access_denied' };
      }
      if (failure === 'state-mismatch') {
        return { kind: 'code', code: 'mock-code', state: 'tampered-state' };
      }
      return { kind: 'code', code: `mock-code-${tokenSeq}`, state: request.state };
    },
    exchangeCode: async () => {
      if (nextExchangeError !== undefined) {
        const message = nextExchangeError;
        nextExchangeError = undefined;
        return err(message);
      }
      const seq = tokenSeq++;
      const creds: OAuthCredentials = {
        accessToken: `ya29.mock-access-${seq}`,
        refreshToken: `1//mock-refresh-${seq}`,
        expiryDate: now().getTime() + ONE_HOUR_MS,
        ...(lastScope !== undefined ? { scope: lastScope } : {}),
        tokenType: 'Bearer',
      };
      return ok(creds);
    },
    refreshToken: async () => {
      refreshCalls += 1;
      if (nextRefreshFailure !== undefined) {
        const failure = nextRefreshFailure;
        nextRefreshFailure = undefined;
        return err({ kind: failure.kind, message: failure.reason });
      }
      const seq = tokenSeq++;
      const omit = omitRefreshOnRefresh;
      omitRefreshOnRefresh = false;
      const rotated = rotatedRefreshOnRefresh;
      rotatedRefreshOnRefresh = undefined;
      const creds: OAuthCredentials = {
        accessToken: `ya29.mock-refreshed-${seq}`,
        ...(!omit && rotated !== undefined ? { refreshToken: rotated } : {}),
        expiryDate: now().getTime() + ONE_HOUR_MS,
        tokenType: 'Bearer',
      };
      return ok(creds);
    },
    revokeToken: async () => {
      if (nextRevokeError !== undefined) {
        const message = nextRevokeError;
        nextRevokeError = undefined;
        return err(message);
      }
      return ok(undefined);
    },
    failNextCallback: (kind) => {
      nextCallbackFailure = kind;
    },
    failNextExchange: (reason) => {
      nextExchangeError = reason;
    },
    failNextRevoke: (reason) => {
      nextRevokeError = reason;
    },
    failNextRefresh: (kind, reason) => {
      nextRefreshFailure = {
        kind,
        reason:
          reason ?? (kind === 'invalid_grant' ? 'invalid_grant: Token has been expired or revoked.' : 'ECONNREFUSED'),
      };
    },
    omitRefreshTokenOnNextRefresh: () => {
      omitRefreshOnRefresh = true;
    },
    rotateRefreshTokenOnNextRefresh: (token) => {
      rotatedRefreshOnRefresh = token;
    },
    lastRequestedScope: () => lastScope,
    browserOpenCount: () => browserOpens,
    refreshCallCount: () => refreshCalls,
  };
};
