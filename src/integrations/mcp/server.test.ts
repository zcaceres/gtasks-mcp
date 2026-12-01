import { describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpService } from '../../app/mcp-service.ts';
import { err } from '../../shared/types.ts';
import { createGTasksRestClient } from '../gtasks/client.ts';
import { createGTasksMock } from '../gtasks/mock.ts';
import { createGTasksMcpServer } from './server.ts';

describe('createGTasksMcpServer over MCP SDK InMemoryTransport (MC-1..MC-5, D8, D9, D12, D23, D25)', () => {
  it('handles tools/list, tools/call, resources/templates/list, resources/list pagination, and O(1) resources/read', async () => {
    const mock = createGTasksMock();
    const service = createMcpService({ gtasks: mock, defaultResourcePageSize: 2 });
    const server = createGTasksMcpServer(service);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-agent', version: '1.0.0' });

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const toolsRes = await client.listTools();
      expect(toolsRes.tools.length).toBe(13);
      expect(toolsRes.tools.map((t) => t.name)).toContain('tasks_list');
      expect(toolsRes.tools.map((t) => t.name)).toContain('tasklists_delete');

      const templatesRes = await client.listResourceTemplates();
      expect(templatesRes.resourceTemplates).toEqual([
        {
          uriTemplate: 'gtasks:///lists/{taskListId}/tasks/{taskId}',
          name: 'Google Task',
          description: 'Read a Google Task directly by taskListId and taskId',
          mimeType: 'text/plain',
        },
      ]);

      const listCall = await client.callTool({ name: 'tasks_list', arguments: {} });
      expect(listCall.isError).toBe(false);
      expect(listCall.content).toEqual([
        {
          type: 'text',
          text: 'Found 2 tasks:\n- [ ] Buy milk (id: task_1, due: 2026-01-10)\n- [ ] Check pantry (id: task_3, parent: task_1)',
        },
      ]);

      const badDelete = await client.callTool({ name: 'tasklists_delete', arguments: { taskListId: '@default' } });
      expect(badDelete.isError).toBe(true);
      expect(badDelete.content).toEqual([{ type: 'text', text: 'Cannot delete the @default task list' }]);

      const page1 = await client.listResources();
      expect(page1.resources.map((r) => r.uri)).toEqual([
        'gtasks:///lists/list_default/tasks/task_1',
        'gtasks:///lists/list_default/tasks/task_3',
      ]);
      expect(page1.nextCursor).toBe('eyJsIjoxfQ');

      const page2 = await client.listResources({ cursor: page1.nextCursor });
      expect(page2.resources.map((r) => r.uri)).toEqual([
        'gtasks:///lists/list_work/tasks/task_w1',
        'gtasks:///lists/list_groceries/tasks/task_g1',
      ]);
      expect('nextCursor' in page2).toBe(false);

      const readRes = await client.readResource({ uri: 'gtasks:///lists/list_work/tasks/task_w1' });
      expect(readRes.contents.length).toBe(1);
      const first = readRes.contents[0];
      expect(first?.uri).toBe('gtasks:///lists/list_work/tasks/task_w1');
      expect(first?.mimeType).toBe('text/plain');
      if (first && 'text' in first) {
        expect(first.text).toContain('title: Ship v2 release');
      }

      await expect(client.readResource({ uri: 'gtasks:///invalid' })).rejects.toThrow('Invalid Task Resource URI');
      await expect(client.listResources({ cursor: 'bad-cursor' })).rejects.toThrow('Invalid resource cursor');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('returns actionable lazy auth isError without leaking secrets when getAccessToken fails (D23, I6)', async () => {
    const restClient = createGTasksRestClient({
      getAccessToken: async () => err('Not authenticated: OAuth credentials not found. Run `gtasks auth login` first.'),
    });
    const service = createMcpService({ gtasks: restClient });
    const server = createGTasksMcpServer(service);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-agent', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const res = await client.callTool({ name: 'tasks_list', arguments: {} });
      expect(res.isError).toBe(true);
      expect(res.content).toEqual([
        {
          type: 'text',
          text: 'Not authenticated: OAuth credentials not found. Run `gtasks auth login` first.',
        },
      ]);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('gtasks-mcp stdio subprocess hygiene & lazy auth (MC-1, MC-3, D23, I3, I6)', () => {
  it('emits strictly valid JSON-RPC on stdout and serves tools/list & lazy auth error without credentials', async () => {
    const tempConfigDir = await mkdtemp(join(tmpdir(), 'gtasks-stdio-test-'));
    try {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined && !k.startsWith('GTASKS_')) {
          env[k] = v;
        }
      }
      env.XDG_CONFIG_HOME = tempConfigDir;
      env.HOME = tempConfigDir;

      const child = spawn(process.execPath, ['run', 'src/index.ts'], {
        cwd: process.cwd(),
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const stdoutLines: string[] = [];
      let stdoutBuf = '';
      const waiters: (() => void)[] = [];

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdoutBuf += chunk;
        let idx = stdoutBuf.indexOf('\n');
        while (idx !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (line.length > 0) stdoutLines.push(line);
          idx = stdoutBuf.indexOf('\n');
        }
        while (waiters.length > 0) {
          waiters.shift()?.();
        }
      });

      const waitForResponses = async (count: number): Promise<void> => {
        const deadline = Date.now() + 5000;
        while (stdoutLines.length < count) {
          if (Date.now() > deadline) {
            throw new Error(`Timed out waiting for ${count} JSON-RPC responses (got ${stdoutLines.length})`);
          }
          await new Promise<void>((resolve) => {
            waiters.push(resolve);
            setTimeout(resolve, 50);
          });
        }
      };

      const send = (msg: unknown): void => {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      };

      try {
        send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'stdio-test', version: '1.0.0' },
          },
        });
        await waitForResponses(1);

        send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        send({ jsonrpc: '2.0', id: 3, method: 'resources/templates/list', params: {} });
        send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'tasks_list', arguments: {} } });
        await waitForResponses(4);

        const parsed = stdoutLines.map((line) => JSON.parse(line));
        expect(parsed.every((msg) => msg.jsonrpc === '2.0')).toBe(true);
        expect(parsed[0]?.result?.serverInfo?.name).toBe('gtasks-mcp');
        expect(parsed[1]?.result?.tools?.length).toBe(13);
        expect(parsed[2]?.result?.resourceTemplates?.[0]?.uriTemplate).toBe(
          'gtasks:///lists/{taskListId}/tasks/{taskId}',
        );
        expect(parsed[3]?.result?.isError).toBe(true);
        expect(parsed[3]?.result?.content?.[0]?.text).toContain('gcp-oauth.keys.json');
      } finally {
        child.stdin.end();
        child.kill('SIGTERM');
      }
    } finally {
      await rm(tempConfigDir, { recursive: true, force: true });
    }
  });
});
