import { afterEach, describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { runCliCommand } from '../../app/cli-runner.ts';
import { createMcpService } from '../../app/mcp-service.ts';
import { TASKS_READONLY_SCOPE } from '../../auth/nouns.ts';
import { ok } from '../../shared/types.ts';
import { createEnvMock } from '../env/mock.ts';
import { createFsMock } from '../fs/mock.ts';
import { createGTasksMock } from '../gtasks/mock.ts';
import { createOAuthMock } from '../oauth/mock.ts';
import { createAuthRuntime } from '../oauth/runtime.ts';
import { parseServerArgs } from './args.ts';
import { type RunningHttpMcpServer, startStreamableHttpServer } from './http.ts';
import { createGTasksMcpServer } from './server.ts';

const runningServers: RunningHttpMcpServer[] = [];

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    if (srv) await srv.close();
  }
});

describe('Read-only mode across MCP stdio/SDK, Streamable HTTP, and CLI (RO-1..RO-4, D30, I1)', () => {
  it('parses --read-only in stdio and --http server startup args', () => {
    expect(parseServerArgs(['--read-only'])).toEqual({ ok: true, value: { kind: 'stdio', readOnly: true } });
    expect(parseServerArgs(['--http', '--read-only', '--port', '4000'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '127.0.0.1', port: 4000, readOnly: true },
    });
  });

  it('hides the 8 mutating tools from tools/list and blocks all 8 mutations locally while allowing reads and resources', async () => {
    const mock = createGTasksMock();
    const service = createMcpService({ gtasks: mock, readOnly: true });
    const server = createGTasksMcpServer(service, { readOnly: true });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'ro-agent', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([
        'tasklists_list',
        'tasklists_get',
        'tasks_list',
        'tasks_get',
        'tasks_search',
        'tasks_tree',
        'accounts_list',
      ]);

      // All 5 read-only tools & both MCP resource operations succeed (RO-4)
      for (const readCall of [
        { name: 'tasklists_list', args: {} },
        { name: 'tasklists_get', args: { taskListId: '@default' } },
        { name: 'tasks_list', args: {} },
        { name: 'tasks_get', args: { taskId: 'task_1' } },
        { name: 'tasks_search', args: { query: 'milk' } },
      ]) {
        const res = await client.callTool({ name: readCall.name, arguments: readCall.args });
        expect(res.isError).toBe(false);
      }
      const listedRes = await client.listResources();
      expect(listedRes.resources.length).toBeGreaterThan(0);
      const readRes = await client.readResource({ uri: 'gtasks:///lists/list_work/tasks/task_w1' });
      expect(readRes.contents.length).toBe(1);

      // All 8 mutations refused locally even if called directly by name (I1)
      const mutatingCalls: readonly { readonly name: string; readonly args: Record<string, unknown> }[] = [
        { name: 'tasklists_create', args: { title: 'Blocked' } },
        { name: 'tasklists_update', args: { taskListId: 'list_work', title: 'Blocked' } },
        { name: 'tasklists_delete', args: { taskListId: 'list_work' } },
        { name: 'tasks_create', args: { title: 'Blocked' } },
        { name: 'tasks_update', args: { taskId: 'task_1', title: 'Blocked' } },
        { name: 'tasks_move', args: { taskId: 'task_1' } },
        { name: 'tasks_delete', args: { taskId: 'task_1' } },
        { name: 'tasks_clear', args: {} },
      ];
      for (const call of mutatingCalls) {
        const res = await client.callTool({ name: call.name, arguments: call.args });
        expect(res.isError).toBe(true);
        const text =
          Array.isArray(res.content) && res.content[0] && 'text' in res.content[0] ? String(res.content[0].text) : '';
        expect(text).toBe(`Read-only mode is active: mutating operation "${call.name}" is refused.`);
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('enforces read-only over live Streamable HTTP and via tasks.readonly credentials in CLI', async () => {
    const mock = createGTasksMock();
    const httpService = createMcpService({
      gtasks: mock,
      getAccessMode: async () => ok('read-only'),
    });
    const httpServer = await startStreamableHttpServer({
      service: httpService,
      host: '127.0.0.1',
      port: 0,
      readOnly: true,
    });
    runningServers.push(httpServer);

    const client = new Client({ name: 'ro-http-agent', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(httpServer.url));
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.length).toBe(7);
      const blocked = await client.callTool({ name: 'tasks_create', arguments: { title: 'Blocked' } });
      expect(blocked.isError).toBe(true);
    } finally {
      await client.close();
    }

    // CLI enforcement via stored tasks.readonly credentials
    const now = () => new Date('2026-01-05T09:00:00.000Z');
    const env = createEnvMock();
    const fs = createFsMock();
    await fs.writeFile(
      '/home/user/.config/gtasks-mcp/credentials.json',
      JSON.stringify({
        access_token: 'ya29.ro',
        refresh_token: '1//ro',
        expiry_date: 1767607200000,
        scope: TASKS_READONLY_SCOPE,
      }),
      0o600,
    );
    const oauth = createOAuthMock(now);
    const auth = createAuthRuntime({
      readEnv: env.read,
      fs,
      oauth: {
        exchangeCode: oauth.exchangeCode,
        refreshToken: oauth.refreshToken,
        revokeToken: oauth.revokeToken,
      },
      now,
    });

    const okRead = await runCliCommand(['tasks', 'list'], { auth, gtasks: mock });
    expect(okRead.exitCode).toBe(0);

    const blockedCli = await runCliCommand(['tasks', 'create', 'Blocked'], { auth, gtasks: mock });
    expect(blockedCli).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'Read-only mode is active: mutating operation "tasks_create" is refused.',
    });
  });

  it('fails fast on invalid GTASKS_READ_ONLY in auth status and enforces --read-only on CLI lists/tasks commands', async () => {
    const now = () => new Date('2026-01-05T09:00:00.000Z');
    const env = createEnvMock();
    const fs = createFsMock();
    const oauth = createOAuthMock(now);
    const mock = createGTasksMock(now);
    const auth = createAuthRuntime({
      readEnv: env.read,
      fs,
      oauth: {
        exchangeCode: oauth.exchangeCode,
        refreshToken: oauth.refreshToken,
        revokeToken: oauth.revokeToken,
      },
      now,
    });

    // B1: invalid GTASKS_READ_ONLY fails fast in `auth status`
    env.set('GTASKS_READ_ONLY', 'maybe');
    const badStatus = await runCliCommand(['auth', 'status'], { auth, gtasks: mock });
    expect(badStatus).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'Invalid GTASKS_READ_ONLY "maybe": expected true, false, 1, or 0',
    });
    env.unset('GTASKS_READ_ONLY');

    // B2: --read-only works on CLI lists/tasks commands and refuses mutations locally before hitting gtasks (I1)
    const allowedRead = await runCliCommand(['tasks', 'list', '--read-only'], { auth, gtasks: mock });
    expect(allowedRead.exitCode).toBe(0);

    mock.failNext({ kind: 'http', status: 500, message: 'should-not-be-called' });
    const blockedTask = await runCliCommand(['tasks', 'create', 'Blocked', '--read-only'], { auth, gtasks: mock });
    expect(blockedTask).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'Read-only mode is active: mutating operation "tasks_create" is refused.',
    });
    const blockedList = await runCliCommand(['lists', 'create', 'Blocked', '--read-only'], { auth, gtasks: mock });
    expect(blockedList).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'Read-only mode is active: mutating operation "tasklists_create" is refused.',
    });
    // Proof that failNext was NOT consumed because mutations were refused locally (I1)
    const afterProbe = await runCliCommand(['tasks', 'list'], { auth, gtasks: mock });
    expect(afterProbe.exitCode).toBe(1);
    expect(afterProbe.stderr).toContain('should-not-be-called');
  });
});
