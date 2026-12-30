import { chmod, mkdir, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import { dirname } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { AuthRequest } from '../../access/nouns.ts';
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, MAX_REQUEST_BYTES, MCP_HTTP_ENDPOINT } from '../../http/nouns.ts';
import { checkRequestSize, validateHttpRequest } from '../../http/verbs.ts';
import type { McpService } from '../../mcp/ports.ts';
import { redactSecrets } from '../../shared/redact.ts';
import { err, ok, type Result } from '../../shared/types.ts';
import { createGTasksMcpServer } from './server.ts';

export type HttpAccessRefusal = {
  readonly status: 401 | 403 | 429 | 503;
  readonly message: string;
  readonly wwwAuthenticate?: string;
  readonly retryAfterSeconds?: number;
};

export type StartStreamableHttpOptions = {
  readonly service: McpService;
  readonly host?: string;
  readonly port?: number;
  readonly readOnly?: boolean;
  readonly allowedHosts?: readonly string[];
  readonly allowedOrigins?: readonly string[];
  /** Listen on an owner-only unix socket (`0700` dir, `0600` socket) instead of TCP (D47). */
  readonly socketPath?: string;
  /** Per-request access gate (D46); when omitted, every request passing Host/Origin guards is served openly. */
  readonly authorize?: (
    request: AuthRequest,
  ) => Promise<Result<{ readonly service: McpService; readonly readOnly: boolean }, HttpAccessRefusal>>;
  /** Optional pre-auth per-client rate check applied to guarded `/.well-known/*` metadata endpoints (D48, D49, D51). */
  readonly checkClientLimit?: (request: AuthRequest) => HttpAccessRefusal | undefined;
  /** Refuse bodies omitting `Content-Length` with `411` (`--public`) (D50, D51). */
  readonly requireContentLength?: boolean;
  /** Unauthenticated RFC 9728 Protected Resource Metadata document, served on `GET` under Host/Origin + rate guards (D48, I5). */
  readonly resourceMetadata?: { readonly path: string; readonly body: unknown };
  /** Opt-in RFC 8414 Authorization Server Metadata (`offlineAccess`), served on `GET` under Host/Origin + rate guards (D49, I5). */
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

const writeRefusal = (res: http.ServerResponse, refusal: HttpAccessRefusal): void => {
  res.writeHead(refusal.status, {
    'content-type': 'text/plain',
    ...(refusal.wwwAuthenticate !== undefined ? { 'www-authenticate': refusal.wwwAuthenticate } : {}),
    ...(refusal.retryAfterSeconds !== undefined ? { 'retry-after': String(refusal.retryAfterSeconds) } : {}),
  });
  res.end(refusal.message);
};

/**
 * Reads a gated JSON request body while strictly enforcing `MAX_REQUEST_BYTES` on actual streamed bytes so chunked
 * requests or understated `Content-Length` headers cannot exceed 1 MiB (D51).
 */
const readBoundedJsonBody = (
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Result<unknown, { readonly status: 400 | 413; readonly message: string }>> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (result: Result<unknown, { readonly status: 400 | 413; readonly message: string }>): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.resume();
        finish(err({ status: 413, message: 'Payload Too Large' }));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim().length === 0) {
        finish(ok(undefined));
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        finish(ok(parsed));
      } catch {
        finish(err({ status: 400, message: 'Invalid JSON request body' }));
      }
    });
    req.on('error', () => {
      finish(err({ status: 400, message: 'Failed to read request body' }));
    });
  });

/**
 * Starts a stateless MCP 2025-11-25 Streamable HTTP server on `POST /mcp` (TCP or `--socket`) with Host/Origin
 * DNS-rebinding guards, optional Access Policy gating, guarded `/.well-known/*` metadata routes, and streamed 1 MiB
 * body caps (`D12`, `D26`, `D46`–`D52`, `I5`, `I6`, `I7`).
 */
export const startStreamableHttpServer = (options: StartStreamableHttpOptions): Promise<RunningHttpMcpServer> =>
  new Promise((resolve, reject) => {
    const host = options.host ?? DEFAULT_HTTP_HOST;
    const requestedPort = options.port ?? DEFAULT_HTTP_PORT;
    let actualPort = requestedPort;
    const listener: 'tcp' | 'unix' = options.socketPath !== undefined ? 'unix' : 'tcp';

    const allowedMetadataPaths: string[] = [];
    if (options.resourceMetadata !== undefined) allowedMetadataPaths.push(options.resourceMetadata.path);
    if (options.authorizationServerMetadata !== undefined) {
      allowedMetadataPaths.push(...options.authorizationServerMetadata.paths);
    }

    const httpServer = http.createServer((req, res) => {
      const headers = flattenIncomingHeaders(req.headers);
      const pathname = (req.url ?? '/').split('?', 1)[0] ?? '/';

      // Enforce Host/Origin DNS-rebinding, path, and method guards across /mcp AND enabled /.well-known/* routes (I5).
      const guard = validateHttpRequest(
        {
          method: req.method ?? '',
          path: req.url ?? '/',
          headers,
        },
        {
          boundHost: host,
          boundPort: actualPort,
          listener,
          ...(options.allowedHosts && options.allowedHosts.length > 0 ? { allowedHosts: options.allowedHosts } : {}),
          ...(options.allowedOrigins && options.allowedOrigins.length > 0
            ? { allowedOrigins: options.allowedOrigins }
            : {}),
          ...(allowedMetadataPaths.length > 0 ? { allowedMetadataPaths } : {}),
        },
      );

      if (!guard.ok) {
        const errInfo = guard.error;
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

      if (options.resourceMetadata !== undefined && pathname === options.resourceMetadata.path) {
        const limited = options.checkClientLimit?.({ headers, listener });
        if (limited !== undefined) {
          writeRefusal(res, limited);
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=300' });
        res.end(JSON.stringify(options.resourceMetadata.body));
        return;
      }

      const asMetadata = options.authorizationServerMetadata;
      if (asMetadata?.paths.includes(pathname)) {
        const limited = options.checkClientLimit?.({ headers, listener });
        if (limited !== undefined) {
          writeRefusal(res, limited);
          return;
        }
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
            writeRefusal(res, access.error);
            return;
          }
          service = access.value.service;
          readOnly = readOnly || access.value.readOnly;
        }

        let parsedBody: unknown;
        if (gated) {
          const bodyRes = await readBoundedJsonBody(req, MAX_REQUEST_BYTES);
          if (!bodyRes.ok) {
            res.writeHead(bodyRes.error.status, { 'content-type': 'text/plain', connection: 'close' });
            res.end(bodyRes.error.message);
            return;
          }
          parsedBody = bodyRes.value;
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
          await transport.handleRequest(req, res, parsedBody);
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
            // Never change permissions on a pre-existing directory; refuse group/world-accessible ones (D47).
            throw new Error(`--socket folder ${folder} must be accessible to its owner only (chmod 700)`);
          }
          await rm(socketPath, { force: true });
        } catch (error: unknown) {
          reject(error);
          return;
        }
        httpServer.listen(socketPath, () => {
          void (async () => {
            try {
              await chmod(socketPath, 0o600);
            } catch (error: unknown) {
              httpServer.close(() => reject(error));
              return;
            }
            resolve({
              host: 'unix',
              port: 0,
              url: `unix:${socketPath}${MCP_HTTP_ENDPOINT}`,
              close: () =>
                new Promise<void>((resolveClose) => {
                  httpServer.close(() => resolveClose());
                }),
            });
          })();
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
