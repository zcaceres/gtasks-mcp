export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 3000;
export const MCP_HTTP_ENDPOINT = '/mcp' as const;

export type HttpAllowlist = {
  readonly boundHost: string;
  readonly boundPort: number;
  /** Listener type (`'tcp'` by default; `'unix'` validates `X-Forwarded-Host` and accepts loopback without a TCP port) (D26, D47). */
  readonly listener?: 'tcp' | 'unix';
  readonly allowedHosts?: readonly string[];
  readonly allowedOrigins?: readonly string[];
  /** Enabled unauthenticated OAuth `GET /.well-known/*` paths guarded by the same Host/Origin rules (D26, D48, D49, I5). */
  readonly allowedMetadataPaths?: readonly string[];
};

export type HttpRequestMeta = {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
};

export type HttpGuardError =
  | { readonly status: 403; readonly message: string }
  | { readonly status: 404; readonly message: string }
  | { readonly status: 405; readonly message: string; readonly allow: 'POST' | 'GET' };

/** Maximum gated request body size in bytes (1 MiB) (D51). */
export const MAX_REQUEST_BYTES = 1_048_576;

export type HttpSizeError =
  | { readonly status: 411; readonly message: string }
  | { readonly status: 413; readonly message: string };

/** Preconditions checked at startup for `--public` mode (D50). */
export type PublicStartupFacts = {
  readonly hasAccessPolicy: boolean;
  readonly noAuth: boolean;
  /** All configured OAuth issuer, resource, JWKS, and introspection URLs; at least one issuer is required. */
  readonly oauthUrls: readonly string[];
  readonly listensOnSocket: boolean;
};
