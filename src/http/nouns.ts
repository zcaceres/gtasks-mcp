export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 3000;
export const MCP_HTTP_ENDPOINT = '/mcp' as const;

export type ServerMode =
  | { readonly kind: 'stdio'; readonly readOnly?: boolean }
  | { readonly kind: 'http'; readonly host: string; readonly port: number; readonly readOnly?: boolean };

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
