import { afterEach, describe, expect, it } from 'bun:test';
import http from 'node:http';
import { runWithCallTimeLimit } from '../../shared/time-limit.ts';
import { ok, TaskId, TaskListId } from '../../shared/types.ts';
import { createGTasksRestClient, isRetryableAttempt, parseRetryAfterMs, retryDelayMs } from './client.ts';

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
      maxRetries: 0,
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
    expect(requestCount).toBe(3); // maxRetries: 0 keeps each call to a single attempt
  });
});

describe('createGTasksRestClient — tasks (TK-1..TK-8, D7, D8, D10, D11, D19, D21, D22)', () => {
  it('executes all 7 tasks REST endpoints with filters, PATCH null clearing, move params, webViewLink & assignmentInfo', async () => {
    const calls: { method: string; url: string; auth: string | undefined; body: string }[] = [];
    const baseUrl = await startMockApi((req, body, res) => {
      calls.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: req.headers.authorization,
        body,
      });

      if (req.method === 'GET' && req.url?.startsWith('/tasks/v1/lists/@default/tasks?')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            items: [
              {
                id: 't_1',
                title: 'Review doc',
                status: 'needsAction',
                due: '2026-03-19T00:00:00.000Z',
                webViewLink: 'https://docs.google.com/document/d/doc_1',
                assignmentInfo: {
                  surfaceType: 'DOCUMENT',
                  linkToTask: 'https://docs.google.com/document/d/doc_1',
                  driveResourceInfo: { driveFileId: 'doc_1', resourceKey: 'rk_1' },
                },
                links: [{ type: 'email', description: 'Thread', link: 'https://mail.google.com/1' }],
                updated: '2026-01-05T08:00:00.000Z',
              },
            ],
            nextPageToken: 'next_t',
          }),
        );
        return;
      }

      if (req.method === 'GET' && req.url === '/tasks/v1/lists/@default/tasks/t_1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 't_1',
            title: 'Review doc',
            status: 'needsAction',
            webViewLink: 'https://tasks.google.com/task/t_1',
          }),
        );
        return;
      }

      if (req.method === 'POST' && req.url?.startsWith('/tasks/v1/lists/@default/tasks?')) {
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 't_new',
            title: parsed.title,
            notes: parsed.notes,
            due: parsed.due,
            deadline: parsed.deadline,
            parent: 't_1',
            status: 'needsAction',
            webViewLink: 'https://tasks.google.com/task/t_new',
          }),
        );
        return;
      }

      if (req.method === 'PATCH' && req.url === '/tasks/v1/lists/@default/tasks/t_new') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 't_new',
            title: 'Updated title',
            status: 'needsAction',
          }),
        );
        return;
      }

      if (req.method === 'POST' && req.url?.startsWith('/tasks/v1/lists/@default/tasks/t_new/move?')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 't_new',
            title: 'Updated title',
            status: 'needsAction',
            parent: 't_parent',
          }),
        );
        return;
      }

      if (req.method === 'DELETE' && req.url === '/tasks/v1/lists/list_work/tasks/t_new') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method === 'POST' && req.url === '/tasks/v1/lists/@default/clear') {
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 404, message: 'Not Found' } }));
    });

    const client = createGTasksRestClient({
      baseUrl,
      getAccessToken: async () => ok('ya29.task-token'),
    });

    const listed = await client.listTasks({
      taskListId: TaskListId('@default'),
      maxResults: 20,
      showCompleted: true,
      showHidden: true,
      showDeleted: false,
      showAssigned: true,
      dueMin: '2026-03-01T00:00:00.000Z',
      dueMax: '2026-03-31T23:59:59.999Z',
    });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.nextPageToken).toBe('next_t');
      expect(listed.value.items[0]).toEqual({
        id: TaskId('t_1'),
        taskListId: TaskListId('@default'),
        title: 'Review doc',
        status: 'needsAction',
        due: '2026-03-19T00:00:00.000Z',
        webViewLink: 'https://docs.google.com/document/d/doc_1',
        assignmentInfo: {
          surfaceType: 'DOCUMENT',
          linkToTask: 'https://docs.google.com/document/d/doc_1',
          driveResourceInfo: { driveFileId: 'doc_1', resourceKey: 'rk_1' },
        },
        links: [{ type: 'email', description: 'Thread', link: 'https://mail.google.com/1' }],
        updated: '2026-01-05T08:00:00.000Z',
      });
    }

    const got = await client.getTask(TaskListId('@default'), TaskId('t_1'));
    expect(got.ok).toBe(true);
    if (got.ok) expect(got.value.webViewLink).toBe('https://tasks.google.com/task/t_1');

    const created = await client.createTask({
      taskListId: TaskListId('@default'),
      title: 'Subtask',
      notes: 'Details',
      due: '2026-03-20T00:00:00.000Z',
      deadline: '2026-03-27',
      parent: TaskId('t_1'),
      previous: TaskId('t_0'),
    });
    expect(created.ok).toBe(true);
    if (created.ok) expect(created.value.id).toBe(TaskId('t_new'));
    // D41: a Deadline goes out as Google's { date: { year, month, day } } and comes back as a calendar date
    expect(JSON.parse(calls[2]?.body ?? '{}').deadline).toEqual({ date: { year: 2026, month: 3, day: 27 } });
    if (created.ok) expect(created.value.deadline).toBe('2026-03-27');

    const updated = await client.updateTask({
      taskListId: TaskListId('@default'),
      taskId: TaskId('t_new'),
      patch: { title: 'Updated title', notes: null, due: null, deadline: null, status: 'needsAction', completed: null },
    });
    expect(updated.ok).toBe(true);
    expect(JSON.parse(calls[3]?.body ?? '{}')).toEqual({
      title: 'Updated title',
      notes: null,
      due: null,
      deadline: null,
      status: 'needsAction',
      completed: null,
    });

    const moved = await client.moveTask({
      taskListId: TaskListId('@default'),
      taskId: TaskId('t_new'),
      destinationTasklist: TaskListId('list_work'),
      parent: TaskId('t_parent'),
      previous: TaskId('t_prev'),
    });
    expect(moved.ok).toBe(true);
    if (moved.ok) {
      expect(moved.value.taskListId).toBe(TaskListId('list_work'));
      expect(moved.value.parent).toBe(TaskId('t_parent'));
    }

    const deleted = await client.deleteTask(TaskListId('list_work'), TaskId('t_new'));
    expect(deleted).toEqual({ ok: true, value: undefined });

    const cleared = await client.clearTasks(TaskListId('@default'));
    expect(cleared).toEqual({ ok: true, value: undefined });

    expect(calls.every((c) => c.auth === 'Bearer ya29.task-token')).toBe(true);
    expect(calls[0]?.url).toBe(
      '/tasks/v1/lists/@default/tasks?maxResults=20&showCompleted=true&showHidden=true&showDeleted=false&showAssigned=true&dueMin=2026-03-01T00%3A00%3A00.000Z&dueMax=2026-03-31T23%3A59%3A59.999Z',
    );
    expect(calls[2]?.url).toBe('/tasks/v1/lists/@default/tasks?parent=t_1&previous=t_0');
    expect(calls[4]?.url).toBe(
      '/tasks/v1/lists/@default/tasks/t_new/move?destinationTasklist=list_work&parent=t_parent&previous=t_prev',
    );
  });
});
describe('createGTasksRestClient — dot-segment ids (D34)', () => {
  it('never sends a request whose path holds a "." or ".." segment, which a URL would collapse', async () => {
    const urls: string[] = [];
    const baseUrl = await startMockApi((req, _body, res) => {
      urls.push(req.url ?? '');
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 404, message: 'Not Found' } }));
    });
    const client = createGTasksRestClient({ baseUrl, getAccessToken: async () => ok('tok') });

    const refused = { kind: 'http' as const, status: 400, message: 'refused locally: an id must not be "." or ".."' };
    expect(await client.getTask(TaskListId('..'), TaskId('t_1'))).toEqual({ ok: false, error: refused });
    expect(await client.getTask(TaskListId('l_1'), TaskId('.'))).toEqual({ ok: false, error: refused });
    expect(await client.deleteTaskList(TaskListId('..'))).toEqual({ ok: false, error: refused });
    expect(await client.clearTasks(TaskListId('..'))).toEqual({ ok: false, error: refused });
    // An id that only looks encoded is encoded again, so it is sent as itself.
    await client.clearTasks(TaskListId('%2E%2e'));
    await client.getTask(TaskListId('@default'), TaskId('a.b'));
    await client.getTask(TaskListId('...'), TaskId('t_1'));

    expect(urls).toEqual([
      '/tasks/v1/lists/%252E%252e/clear',
      '/tasks/v1/lists/@default/tasks/a.b',
      '/tasks/v1/lists/.../tasks/t_1',
    ]);
  });
});

describe('createGTasksRestClient — retries (D36)', () => {
  const statusServer = async (
    statuses: readonly {
      readonly status: number;
      readonly body?: unknown;
      readonly headers?: Record<string, string>;
    }[],
  ): Promise<{ readonly baseUrl: string; readonly count: () => number }> => {
    let n = 0;
    const baseUrl = await startMockApi((_req, _body, res) => {
      const step = statuses[Math.min(n, statuses.length - 1)];
      n += 1;
      res.writeHead(step?.status ?? 500, { 'Content-Type': 'application/json', ...(step?.headers ?? {}) });
      res.end(JSON.stringify(step?.body ?? { id: 'l1', title: 'ok' }));
    });
    return { baseUrl, count: () => n };
  };

  const makeClient = (baseUrl: string, sleeps: number[]) =>
    createGTasksRestClient({
      baseUrl,
      getAccessToken: async () => ok('ya29.tok'),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
      nowMs: () => 0,
    });

  it('retries 429 with Retry-After and succeeds', async () => {
    const api = await statusServer([
      { status: 429, body: { error: { message: 'slow down' } }, headers: { 'Retry-After': '2' } },
      { status: 200 },
    ]);
    const sleeps: number[] = [];
    const res = await makeClient(api.baseUrl, sleeps).getTaskList(TaskListId('l1'));
    expect(res.ok).toBe(true);
    expect(api.count()).toBe(2);
    expect(sleeps).toEqual([2000]);
  });

  it('retries 403 rateLimitExceeded, even for POST', async () => {
    const api = await statusServer([
      { status: 403, body: { error: { message: 'quota', errors: [{ reason: 'userRateLimitExceeded' }] } } },
      { status: 200 },
    ]);
    const sleeps: number[] = [];
    const res = await makeClient(api.baseUrl, sleeps).createTaskList({ title: 'x' });
    expect(res.ok).toBe(true);
    expect(api.count()).toBe(2);
    expect(sleeps).toEqual([250]);
  });

  it('does not retry a plain 403 or a 404', async () => {
    const api = await statusServer([{ status: 403, body: { error: { message: 'forbidden' } } }]);
    const res = await makeClient(api.baseUrl, []).getTaskList(TaskListId('l1'));
    expect(res.ok).toBe(false);
    expect(api.count()).toBe(1);
  });

  it('retries 5xx on GET with growing backoff, giving up after 3 retries', async () => {
    const api = await statusServer([{ status: 503, body: { error: { message: 'unavailable' } } }]);
    const sleeps: number[] = [];
    const res = await makeClient(api.baseUrl, sleeps).getTaskList(TaskListId('l1'));
    expect(res.ok).toBe(false);
    if (!res.ok && res.error.kind === 'http') expect(res.error.status).toBe(503);
    expect(api.count()).toBe(4);
    expect(sleeps).toEqual([250, 500, 1000]);
  });

  it('never retries 5xx on POST, where a retry could create a duplicate', async () => {
    const api = await statusServer([{ status: 500, body: { error: { message: 'boom' } } }]);
    const res = await makeClient(api.baseUrl, []).createTaskList({ title: 'x' });
    expect(res.ok).toBe(false);
    expect(api.count()).toBe(1);
  });

  it('policy helpers: retryable cases, delays and Retry-After parsing', () => {
    expect(isRetryableAttempt('POST', { kind: 'server-error' })).toBe(false);
    expect(isRetryableAttempt('PATCH', { kind: 'server-error' })).toBe(true);
    expect(isRetryableAttempt('DELETE', { kind: 'network' })).toBe(true);
    expect(isRetryableAttempt('PATCH', { kind: 'timeout' })).toBe(false);
    expect(isRetryableAttempt('GET', { kind: 'timeout' })).toBe(true);
    expect(isRetryableAttempt('GET', { kind: 'final' })).toBe(false);
    expect(retryDelayMs(10, { kind: 'server-error' }, 0.999)).toBeLessThan(8000);
    expect(retryDelayMs(0, { kind: 'rate-limited', retryAfterMs: 120_000 }, 0)).toBe(30_000);
    expect(parseRetryAfterMs('3', 0)).toBe(3000);
    expect(parseRetryAfterMs(null, 0)).toBeUndefined();
    expect(parseRetryAfterMs('Thu, 01 Jan 1970 00:00:05 GMT', 0)).toBe(5000);
    expect(parseRetryAfterMs('soon', 0)).toBeUndefined();
  });

  it('stops retrying immediately when Retry-After would exceed the active per-call time limit (D44)', async () => {
    const api = await statusServer([
      { status: 429, body: { error: { message: 'slow down' } }, headers: { 'Retry-After': '30' } },
      { status: 200 },
    ]);
    const sleeps: number[] = [];
    const client = makeClient(api.baseUrl, sleeps);
    const res = await runWithCallTimeLimit(10_000, () => client.getTaskList(TaskListId('l1')));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.kind).toBe('time_limit');
    expect(api.count()).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('reports time_limit instead of timeout when an in-flight POST aborts due to the active per-call time limit (D36, D44)', async () => {
    const now = Date.now();
    const slowClient = createGTasksRestClient({
      baseUrl: 'https://tasks.googleapis.com/tasks/v1',
      timeoutMs: 30_000,
      maxRetries: 3,
      getAccessToken: async () => ({ ok: true, value: 'ya29.test' }),
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      }) as typeof fetch,
    });
    const res = await runWithCallTimeLimit(now + 20, () => slowClient.createTaskList({ title: 'Slow' }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.kind).toBe('time_limit');
      expect(res.error.message).toContain('120s limit');
    }
  });
});
