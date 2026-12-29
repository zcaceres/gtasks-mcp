import { chmod, mkdir, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import { dirname } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { AuthRequest } from '../../access/nouns.ts';
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, MCP_HTTP_ENDPOINT } from '../../http/nouns.ts';
import { checkRequestSize, validateHttpRequest } from '../../http/verbs.ts';
import type { McpService } from '../../mcp/ports.ts';
import { redactSecrets } from '../../shared/redact.ts';
import { ok, type Result } from '../../shared/types.ts';
import { createGTasksMcpServer } from './server.ts';

export type StartStreamableHttpOptions = {
  readonly service: McpService;
  readonly host?: string;
  readonly port?: number;
  readonly readOnly?: boolean;
  readonly allowedHosts?: readonly string[];
  readonly allowedOrigins?: readonly string[];
  /** Listen on this unix socket instead of TCP; its folder is created 0700 (D47). */
  readonly socketPath?: string;
  /** Decides who may call, per request (D46); without it every request that passes the guards is served. */
  readonly authorize?: (request: AuthRequest) => Promise<
    Result<
      { readonly service: McpService; readonly readOnly: boolean },
      {
        readonly status: 401 | 403 | 429 | 503;
        readonly message: string;
        readonly wwwAuthenticate?: string;
        readonly retryAfterSeconds?: number;
      }
    >
  >;
  /** Refuse a body of unstated length (D56); set by `--public`. */
  readonly requireContentLength?: boolean;
  /** An RFC 9728 Protected Resource Metadata document, served on GET at `path` without authentication (D49). */
  readonly resourceMetadata?: { readonly path: string; readonly body: unknown };
  /**
   * RFC 8414 Authorization Server Metadata this server publishes as its own (D60), served on GET at each of
   * `paths` without authentication; a body it cannot build is `502`.
   */
  readonly authorizationServerMetadata?: {
    readonly paths: readonly string[];
    readonly body: () => Promise<Result<unknown, string>>;
  };
};

export type RunningHttpMcpServer = {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly close: () => Promise<void>;
};

const flattenIncomingHeaders = (headers: http.IncomingHttpHeaders): Readonly<Record<string, string | undefined>> => {
  const flat: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    flat[key] = Array.isArray(value) ? value.join(', ') : value;
  }
  return flat;
};

/**
 * Starts a stateless MCP 2025-11-25 Streamable HTTP server on `POST /mcp` with Host/Origin DNS-rebinding guards
 * (`D12`, `D26`, `I5`, `I6`).
 */
export const startStreamableHttpServer = (options: StartStreamableHttpOptions): Promise<RunningHttpMcpServer> =>
  new Promise((resolve, reject) => {
    const host = options.host ?? DEFAULT_HTTP_HOST;
    const requestedPort = options.port ?? DEFAULT_HTTP_PORT;
    let actualPort = requestedPort;

    const listener = options.socketPath !== undefined ? 'unix' : 'tcp';
    const httpServer = http.createServer((req, res) => {
      if (
        options.resourceMetadata !== undefined &&
        req.method === 'GET' &&
        (req.url ?? '').split('?')[0] === options.resourceMetadata.path
      ) {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=300' });
        res.end(JSON.stringify(options.resourceMetadata.body));
        return;
      }
      const asMetadata = options.authorizationServerMetadata;
      if (
        asMetadata !== undefined &&
        req.method === 'GET' &&
        asMetadata.paths.includes((req.url ?? '').split('?')[0] ?? '')
      ) {
        void asMetadata.body().then((body) => {
          if (body.ok) {
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=300' });
            res.end(JSON.stringify(body.value));
          } else {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'authorization server metadata unavailable' }));
          }
        });
        return;
      }
      const headers = flattenIncomingHeaders(req.headers);
      const decision = validateHttpRequest(
        {
          method: req.method ?? '',
          path: req.url ?? '/',
          // `tailscale serve` sends `Host: localhost` to a unix socket and the caller's host as X-Forwarded-Host,
          // which it always overwrites; only something that can open the socket could set it otherwise (D47).
          headers:
            listener === 'unix' && headers['x-forwarded-host'] !== undefined
              ? { ...headers, host: headers['x-forwarded-host'] }
              : headers,
        },
        {
          boundHost: host,
          boundPort: actualPort,
          ...(options.allowedHosts && options.allowedHosts.length > 0 ? { allowedHosts: options.allowedHosts } : {}),
          ...(options.allowedOrigins && options.allowedOrigins.length > 0
            ? { allowedOrigins: options.allowedOrigins }
            : {}),
        },
      );

      if (!decision.ok) {
        const errInfo = decision.error;
        switch (errInfo.status) {
          case 405:
            res.writeHead(405, { 'content-type': 'text/plain', allow: errInfo.allow });
            res.end(errInfo.message);
            return;
          case 403:
          case 404:
            res.writeHead(errInfo.status, { 'content-type': 'text/plain' });
            res.end(errInfo.message);
            return;
          default:
            return errInfo satisfies never;
        }
      }

      // The size cap is part of the access layer (D56): without an Access Policy, requests are served as before.
      const gated = options.authorize !== undefined || options.requireContentLength === true;
      const size = gated
        ? checkRequestSize(headers['content-length'], options.requireContentLength === true)
        : ok(true);
      if (!size.ok) {
        res.writeHead(size.error.status, { 'content-type': 'text/plain', connection: 'close' });
        res.end(size.error.message);
        return;
      }

      void (async () => {
        let service = options.service;
        let readOnly = options.readOnly === true;
        if (options.authorize !== undefined) {
          const access = await options.authorize({ headers, listener });
          if (!access.ok) {
            res.writeHead(access.error.status, {
              'content-type': 'text/plain',
              ...(access.error.wwwAuthenticate !== undefined
                ? { 'www-authenticate': access.error.wwwAuthenticate }
                : {}),
              ...(access.error.retryAfterSeconds !== undefined
                ? { 'retry-after': String(access.error.retryAfterSeconds) }
                : {}),
            });
            res.end(access.error.message);
            return;
          }
          service = access.value.service;
          readOnly = readOnly || access.value.readOnly;
        }
        const mcpServer = createGTasksMcpServer(service, { ...(readOnly ? { readOnly: true } : {}) });
        const transport = new StreamableHTTPServerTransport({
          enableJsonResponse: true,
        });

        res.on('close', () => {
          void transport.close();
          void mcpServer.close();
        });

        try {
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res);
        } catch (error: unknown) {
          if (!res.headersSent) {
            const detail = redactSecrets(error instanceof Error ? error.message : String(error));
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32603, message: `Internal error: ${detail}` },
              }),
            );
          }
        }
      })();
    });

    httpServer.on('error', reject);
    const socketPath = options.socketPath;
    if (socketPath !== undefined) {
      void (async () => {
        try {
          const folder = dirname(socketPath);
          const created = await mkdir(folder, { recursive: true, mode: 0o700 });
          if (created !== undefined) {
            await chmod(folder, 0o700);
          } else if (((await stat(folder)).mode & 0o077) !== 0) {
            // Never loosen or tighten a folder this server did not make (such as /tmp): refuse it instead (D47).
            throw new Error(`--socket folder ${folder} must be accessible to its owner only (chmod 700)`);
          }
          await rm(socketPath, { force: true });
        } catch (error: unknown) {
          reject(error);
          return;
        }
        httpServer.listen(socketPath, () => {
          void chmod(socketPath, 0o600).finally(() =>
            resolve({
              host: 'unix',
              port: 0,
              url: `unix:${socketPath}${MCP_HTTP_ENDPOINT}`,
              close: () =>
                new Promise<void>((resolveClose) => {
                  httpServer.close(() => resolveClose());
                }),
            }),
          );
        });
      })();
      return;
    }
    httpServer.listen(requestedPort, host, () => {
      const addr = httpServer.address();
      if (typeof addr === 'object' && addr !== null) {
        actualPort = addr.port;
      }
      const displayHost = host.includes(':') ? `[${host}]` : host;
      resolve({
        host,
        port: actualPort,
        url: `http://${displayHost}:${actualPort}${MCP_HTTP_ENDPOINT}`,
        close: () =>
          new Promise<void>((resolveClose) => {
            httpServer.close(() => resolveClose());
          }),
      });
    });
  });
