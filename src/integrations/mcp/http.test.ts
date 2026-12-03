import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpService } from '../../app/mcp-service.ts';
import { createGTasksMock } from '../gtasks/mock.ts';
import { type RunningHttpMcpServer, startStreamableHttpServer } from './http.ts';

const runningServers: RunningHttpMcpServer[] = [];

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    if (srv) await srv.close();
  }
});

const rawHttpRequest = (options: {
  readonly port: number;
  readonly method: string;
  readonly path: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}): Promise<{ readonly status: number; readonly headers: http.IncomingHttpHeaders; readonly body: string }> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });

describe('startStreamableHttpServer end-to-end (SH-1..SH-4, D12, D23, D26, I5, I6)', () => {
  it('enforces 404 (/sse), 405 (Allow: POST), 403 (Host/Origin DNS rebinding) and serves stateless MCP via StreamableHTTPClientTransport', async () => {
    const mock = createGTasksMock();
    const service = createMcpService({ gtasks: mock, defaultResourcePageSize: 2 });
    const server = await startStreamableHttpServer({ service, host: '127.0.0.1', port: 0 });
    runningServers.push(server);

    // 404 on legacy /sse and unknown paths (I5)
    const sseRes = await rawHttpRequest({
      port: server.port,
      method: 'GET',
      path: '/sse',
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(sseRes.status).toBe(404);

    // 405 + Allow: POST on GET and DELETE /mcp (D12, D26)
    for (const method of ['GET', 'DELETE']) {
      const disallowed = await rawHttpRequest({
        port: server.port,
        method,
        path: '/mcp',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      expect(disallowed.status).toBe(405);
      expect(disallowed.headers.allow).toBe('POST');
    }

    // Direct JSON response (enableJsonResponse: true) on POST /mcp (SH-4, D26)
    const rawInit = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: '/mcp',
      headers: {
        Host: `127.0.0.1:${server.port}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'raw-probe', version: '1.0.0' },
        },
      }),
    });
    expect(rawInit.status).toBe(200);
    expect(rawInit.headers['content-type']).toContain('application/json');

    // 403 on evil Host header (DNS rebinding guard; I5)
    const evilHost = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: '/mcp',
      headers: { Host: `evil.example:${server.port}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(evilHost.status).toBe(403);
    expect(evilHost.body).toContain('Forbidden Host header');

    // 403 on evil Origin header (I5)
    const evilOrigin = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: '/mcp',
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.body).toContain('Forbidden Origin header');

    // Full MCP 2025-11-25 client handshake over StreamableHTTPClientTransport
    const client = new Client({ name: 'http-test-agent', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(server.url));
    await client.connect(transport);

    try {
      const tools = await client.listTools();
      expect(tools.tools.length).toBe(13);

      const templates = await client.listResourceTemplates();
      expect(templates.resourceTemplates[0]?.uriTemplate).toBe('gtasks:///lists/{taskListId}/tasks/{taskId}');

      const listRes = await client.callTool({ name: 'tasks_list', arguments: {} });
      expect(listRes.isError).toBe(false);
      expect(listRes.content).toEqual([
        {
          type: 'text',
          text: 'Found 2 tasks:\n- [ ] Buy milk (id: task_1, due: 2026-01-10)\n- [ ] Check pantry (id: task_3, parent: task_1)',
        },
      ]);

      const delDefault = await client.callTool({ name: 'tasklists_delete', arguments: { taskListId: '@default' } });
      expect(delDefault.isError).toBe(true);

      const page1 = await client.listResources();
      expect(page1.resources.length).toBe(2);
      expect(page1.nextCursor).toBe('eyJsIjoxfQ');

      const page2 = await client.listResources({ cursor: page1.nextCursor });
      expect(page2.resources.length).toBe(2);
      expect('nextCursor' in page2).toBe(false);

      const readRes = await client.readResource({ uri: 'gtasks:///lists/list_work/tasks/task_w1' });
      const first = readRes.contents[0];
      expect(first && 'text' in first ? first.text : '').toContain('title: Ship v2 release');

      // Upstream error secret redaction over HTTP (I6)
      mock.failNext({ kind: 'http', status: 500, message: 'boom Bearer ya29.http-secret-tok' });
      const failed = await client.callTool({ name: 'tasks_list', arguments: {} });
      expect(failed.isError).toBe(true);
      const errText =
        Array.isArray(failed.content) && failed.content[0] && 'text' in failed.content[0] ? failed.content[0].text : '';
      expect(errText).toBe('Google Tasks API error: boom Bearer [REDACTED]');

      // Lazy auth error over HTTP without crashing or leaking secrets (SH-4, D23, I6)
      mock.failNext({
        kind: 'auth',
        message: 'No OAuth credentials found. Run `gtasks auth login` first. Bearer ya29.http-auth-leak',
      });
      const lazyAuth = await client.callTool({ name: 'tasks_list', arguments: {} });
      expect(lazyAuth.isError).toBe(true);
      const authText =
        Array.isArray(lazyAuth.content) && lazyAuth.content[0] && 'text' in lazyAuth.content[0]
          ? lazyAuth.content[0].text
          : '';
      expect(authText).toContain('gtasks auth login');
      expect(authText).not.toContain('ya29.http-auth-leak');
    } finally {
      await client.close();
    }
  });

  it('exits 1 with stderr message when invalid startup flags are passed to src/index.ts (SH-1, D26)', () => {
    const res = spawnSync(process.execPath, ['run', 'src/index.ts', '--port', '3000'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toBe('');
    expect(res.stderr.trim()).toBe('--port requires --http');
  });
});
