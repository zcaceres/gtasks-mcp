export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 3000;
export const MCP_HTTP_ENDPOINT = '/mcp' as const;

export type HttpAllowlist = {
  readonly boundHost: string;
  readonly boundPort: number;
  readonly allowedHosts?: readonly string[];
  readonly allowedOrigins?: readonly string[];
};

export type HttpRequestMeta = {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
};

export type HttpGuardError =
  | { readonly status: 403; readonly message: string }
  | { readonly status: 404; readonly message: string }
  | { readonly status: 405; readonly message: string; readonly allow: 'POST' };

/** The largest request body accepted (D56): far above any MCP tool call, far below what could exhaust memory. */
export const MAX_REQUEST_BYTES = 1_048_576;

export type HttpSizeError =
  | { readonly status: 411; readonly message: string }
  | { readonly status: 413; readonly message: string };

/** What `--public` needs to know to decide whether it may start (D54). */
export type PublicStartupFacts = {
  readonly hasAccessPolicy: boolean;
  readonly noAuth: boolean;
  /** Every URL the OAuth issuers are configured with; `--public` needs at least one issuer. */
  readonly oauthUrls: readonly string[];
  readonly listensOnSocket: boolean;
  readonly host: string;
};
