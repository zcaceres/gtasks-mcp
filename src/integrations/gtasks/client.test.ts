import { afterEach, describe, expect, it } from 'bun:test';
import http from 'node:http';
import { ok, TaskListId } from '../../shared/types.ts';
import { createGTasksRestClient } from './client.ts';

const servers: http.Server[] = [];

const startMockApi = async (
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
): Promise<string> => {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  return `http://127.0.0.1:${address.port}/tasks/v1`;
};

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv?.listening) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

describe('createGTasksRestClient — tasklists (TL-1..TL-6, D11, D19, I6)', () => {
  it('executes list, get, create, patch update, and delete with Bearer auth and strict Zod parsing', async () => {
    const calls: { method: string; url: string; auth: string | undefined; body: string }[] = [];
    const baseUrl = await startMockApi((req, body, res) => {
      calls.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: req.headers.authorization,
        body,
      });

      if (req.method === 'GET' && req.url?.startsWith('/tasks/v1/users/@me/lists?')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            items: [{ id: 'list_1', title: 'My Tasks', updated: '2026-01-05T08:00:00.000Z' }],
            nextPageToken: 'tok_2',
          }),
        );
        return;
      }
      if (req.method === 'GET' && req.url === '/tasks/v1/users/@me/lists/@default') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'list_1', title: 'My Tasks' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/tasks/v1/users/@me/lists') {
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'list_new', title: parsed.title, updated: '2026-01-05T09:00:00.000Z' }));
        return;
      }
      if (req.method === 'PATCH' && req.url === '/tasks/v1/users/@me/lists/list_new') {
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'list_new', title: parsed.title, updated: '2026-01-05T09:05:00.000Z' }));
        return;
      }
      if (req.method === 'DELETE' && req.url === '/tasks/v1/users/@me/lists/list_new') {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 404, message: 'Not Found' } }));
    });

    const client = createGTasksRestClient({
      baseUrl,
      getAccessToken: async () => ok('ya29.test-token-123'),
    });

    const listed = await client.listTaskLists({ maxResults: 10, pageToken: 'tok_1' });
    expect(listed).toEqual({
      ok: true,
      value: {
        items: [{ id: TaskListId('list_1'), title: 'My Tasks', updated: '2026-01-05T08:00:00.000Z' }],
        nextPageToken: 'tok_2',
      },
    });

    const got = await client.getTaskList(TaskListId('@default'));
    expect(got).toEqual({ ok: true, value: { id: TaskListId('list_1'), title: 'My Tasks' } });

    const created = await client.createTaskList({ title: 'Reading' });
    expect(created.ok).toBe(true);
    if (created.ok) expect(created.value.id).toBe(TaskListId('list_new'));

    const updated = await client.updateTaskList({ taskListId: TaskListId('list_new'), title: 'Books' });
    expect(updated.ok).toBe(true);
    if (updated.ok) expect(updated.value.title).toBe('Books');

    const deleted = await client.deleteTaskList(TaskListId('list_new'));
    expect(deleted).toEqual({ ok: true, value: undefined });

    expect(calls.every((c) => c.auth === 'Bearer ya29.test-token-123')).toBe(true);
    expect(calls[0]?.url).toBe('/tasks/v1/users/@me/lists?maxResults=10&pageToken=tok_1');
  });

  it('maps HTTP errors with secret redaction, rejects malformed payloads, and enforces single-attempt timeout', async () => {
    let requestCount = 0;
    const baseUrl = await startMockApi((req, _body, res) => {
      requestCount += 1;
      if (req.url?.includes('err500')) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'boom for Bearer ya29.secret-tok' } }));
        return;
      }
      if (req.url?.includes('badjson')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"items":[{"missing_id":true}]}');
        return;
      }
      if (req.url?.includes('slow')) {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{}');
        }, 200);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const client = createGTasksRestClient({
      baseUrl,
      timeoutMs: 50,
      getAccessToken: async () => ok('ya29.secret-tok'),
    });

    const err500 = await client.getTaskList(TaskListId('err500'));
    expect(err500.ok).toBe(false);
    if (!err500.ok) {
      expect(err500.error.kind).toBe('http');
      expect(err500.error.message).toBe('boom for Bearer [REDACTED]');
    }
    expect(requestCount).toBe(1);

    const bad = await client.getTaskList(TaskListId('badjson'));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.kind).toBe('parse');

    const slow = await client.getTaskList(TaskListId('slow'));
    expect(slow.ok).toBe(false);
    if (!slow.ok) expect(slow.error.kind).toBe('timeout');
    expect(requestCount).toBe(3); // strictly single-attempt, no retries!
  });
});
