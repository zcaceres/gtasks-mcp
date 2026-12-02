import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, MCP_HTTP_ENDPOINT } from '../../http/nouns.ts';
import { validateHttpRequest } from '../../http/verbs.ts';
import type { McpService } from '../../mcp/ports.ts';
import { redactSecrets } from '../../shared/redact.ts';
import { createGTasksMcpServer } from './server.ts';

export type StartStreamableHttpOptions = {
  readonly service: McpService;
  readonly host?: string;
  readonly port?: number;
  readonly readOnly?: boolean;
  readonly allowedHosts?: readonly string[];
  readonly allowedOrigins?: readonly string[];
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

    const httpServer = http.createServer((req, res) => {
      const decision = validateHttpRequest(
        {
          method: req.method ?? '',
          path: req.url ?? '/',
          headers: flattenIncomingHeaders(req.headers),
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

      const mcpServer = createGTasksMcpServer(options.service, {
        ...(options.readOnly === true ? { readOnly: true } : {}),
      });
      const transport = new StreamableHTTPServerTransport({
        enableJsonResponse: true,
      });

      res.on('close', () => {
        void transport.close();
        void mcpServer.close();
      });

      void (async () => {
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
