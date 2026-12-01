import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { type Credentials, OAuth2Client } from 'google-auth-library';
import type { LoopbackCallbackResult, OAuthClientConfig, OAuthCredentials } from '../../auth/nouns.ts';
import type { ExchangeAuthCode, Now, RefreshAccessToken, RevokeToken } from '../../auth/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';

export type PkceAndState = {
  readonly state: string;
  readonly codeVerifier: string;
  readonly codeChallenge: string;
};

export const generatePkceAndState = (): PkceAndState => {
  const state = randomBytes(32).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { state, codeVerifier, codeChallenge };
};

export type LoopbackServerOptions = {
  readonly timeoutMs: number;
  readonly onListen: (redirectUri: string) => Promise<void> | void;
};

const CALLBACK_PATH = '/oauth2callback';

const SUCCESS_HTML =
  '<!doctype html><html><body><h1>Google Tasks MCP</h1><p>Authentication received. You may close this tab and return to your terminal.</p></body></html>';
const ERROR_HTML =
  '<!doctype html><html><body><h1>Google Tasks MCP</h1><p>Authentication was cancelled or failed. Check your terminal for details.</p></body></html>';

/** Starts an ephemeral 127.0.0.1:0 loopback callback server with an explicit timeout (D16). */
export const runLoopbackCallbackServer = (options: LoopbackServerOptions): Promise<LoopbackCallbackResult> =>
  new Promise<LoopbackCallbackResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: LoopbackCallbackResult, server: http.Server): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      server.close();
      resolve(result);
    };

    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const oauthError = parsed.searchParams.get('error');
      if (oauthError) {
        const description = parsed.searchParams.get('error_description') ?? undefined;
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(ERROR_HTML);
        finish(
          {
            kind: 'error',
            error: oauthError,
            ...(description !== undefined ? { description } : {}),
          },
          server,
        );
        return;
      }

      const code = parsed.searchParams.get('code') ?? '';
      const state = parsed.searchParams.get('state') ?? undefined;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(SUCCESS_HTML);
      finish({ kind: 'code', code, state }, server);
    });

    server.on('error', (error: Error) => {
      finish({ kind: 'error', error: error.message }, server);
    });

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        finish({ kind: 'error', error: 'Failed to bind loopback callback server' }, server);
        return;
      }

      timer = setTimeout(() => {
        finish({ kind: 'timeout' }, server);
      }, options.timeoutMs);

      const redirectUri = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`;
      Promise.resolve(options.onListen(redirectUri)).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        finish({ kind: 'error', error: message }, server);
      });
    });
  });

export const openSystemBrowser = (url: string): Promise<boolean> =>
  new Promise<boolean>((resolve) => {
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    execFile(command, args, (error) => {
      resolve(error === null);
    });
  });

const fromGoogleCredentials = (tokens: Credentials, now: Now): OAuthCredentials => {
  const accessToken = typeof tokens.access_token === 'string' ? tokens.access_token : undefined;
  const refreshToken = typeof tokens.refresh_token === 'string' ? tokens.refresh_token : undefined;
  let expiryDate =
    typeof tokens.expiry_date === 'number' && Number.isFinite(tokens.expiry_date) ? tokens.expiry_date : undefined;
  if (expiryDate === undefined && 'expires_in' in tokens && typeof tokens.expires_in === 'number') {
    expiryDate = now().getTime() + tokens.expires_in * 1000;
  }
  const scope = typeof tokens.scope === 'string' ? tokens.scope : undefined;
  const tokenType = typeof tokens.token_type === 'string' ? tokens.token_type : undefined;

  return {
    ...(accessToken !== undefined ? { accessToken } : {}),
    ...(refreshToken !== undefined ? { refreshToken } : {}),
    ...(expiryDate !== undefined ? { expiryDate } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(tokenType !== undefined ? { tokenType } : {}),
  };
};

const extractErrorDetails = (error: unknown): { readonly message: string; readonly invalidGrant: boolean } => {
  const parts: string[] = [];
  if (error instanceof Error) {
    parts.push(error.message);
  } else {
    parts.push(String(error));
  }

  let responseError = '';
  if (typeof error === 'object' && error !== null && 'response' in error) {
    const resp = error.response;
    if (typeof resp === 'object' && resp !== null && 'data' in resp) {
      const data = resp.data;
      if (typeof data === 'object' && data !== null) {
        if ('error' in data && typeof data.error === 'string') {
          responseError = data.error;
          parts.push(data.error);
        }
        if ('error_description' in data && typeof data.error_description === 'string') {
          parts.push(data.error_description);
        }
      } else if (typeof data === 'string') {
        parts.push(data);
      }
    }
  }

  const combined = parts.join(' ');
  const invalidGrant = responseError === 'invalid_grant' || /\binvalid_grant\b/i.test(combined);
  return { message: combined, invalidGrant };
};

export type GoogleOAuthAdapter = {
  readonly exchangeCode: ExchangeAuthCode;
  readonly refreshToken: RefreshAccessToken;
  readonly revokeToken: RevokeToken;
};

export type GoogleOAuthAdapterOptions = {
  readonly tokenEndpoint?: string;
  readonly revokeEndpoint?: string;
  readonly now?: Now;
};

const createClient = (
  config: OAuthClientConfig,
  redirectUri: string | undefined,
  options: GoogleOAuthAdapterOptions,
): OAuth2Client => {
  const endpoints =
    options.tokenEndpoint !== undefined || options.revokeEndpoint !== undefined
      ? {
          ...(options.tokenEndpoint !== undefined ? { oauth2TokenUrl: options.tokenEndpoint } : {}),
          ...(options.revokeEndpoint !== undefined ? { oauth2RevokeUrl: options.revokeEndpoint } : {}),
        }
      : undefined;

  return new OAuth2Client({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    ...(redirectUri !== undefined ? { redirectUri } : {}),
    ...(endpoints !== undefined ? { endpoints } : {}),
  });
};

export const createGoogleOAuthAdapter = (options: GoogleOAuthAdapterOptions = {}): GoogleOAuthAdapter => {
  const now: Now = options.now ?? (() => new Date());

  return {
    exchangeCode: async ({ config, code, redirectUri, codeVerifier }): Promise<Result<OAuthCredentials, string>> => {
      try {
        const client = createClient(config, redirectUri, options);
        const { tokens } = await client.getToken({
          code,
          codeVerifier,
          redirect_uri: redirectUri,
        });
        return ok(fromGoogleCredentials(tokens, now));
      } catch (error: unknown) {
        return err(extractErrorDetails(error).message);
      }
    },

    refreshToken: async ({ config, refreshToken }) => {
      try {
        const client = createClient(config, config.redirectUri, options);
        client.setCredentials({ refresh_token: refreshToken });
        const refreshed = await client.refreshAccessToken();
        return ok(fromGoogleCredentials(refreshed.credentials, now));
      } catch (error: unknown) {
        const details = extractErrorDetails(error);
        if (details.invalidGrant) {
          return err({ kind: 'invalid_grant', message: details.message });
        }
        return err({ kind: 'network', message: details.message });
      }
    },

    revokeToken: async (token: string): Promise<Result<void, string>> => {
      try {
        const endpoints =
          options.revokeEndpoint !== undefined ? { oauth2RevokeUrl: options.revokeEndpoint } : undefined;
        const client = new OAuth2Client(endpoints !== undefined ? { endpoints } : {});
        await client.revokeToken(token);
        return ok(undefined);
      } catch (error: unknown) {
        return err(extractErrorDetails(error).message);
      }
    },
  };
};
