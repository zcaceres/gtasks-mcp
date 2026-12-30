import http from 'node:http';
import { z } from 'zod';
import { type GTasksApiError, type Result, TaskId, TaskListId } from '../../shared/types.ts';
import type { Task, TaskPage } from '../../tasks/nouns.ts';
import { createGTasksMock } from '../gtasks/mock.ts';
import { fromWireDeadline, toWireDeadline } from '../gtasks/wire.ts';

export const REPLAY_ACCESS_TOKEN = 'ya29.replay-deterministic-token';

const wireDeadlineSchema = z.object({
  date: z
    .object({
      year: z.number().optional(),
      month: z.number().optional(),
      day: z.number().optional(),
    })
    .optional(),
});

const titleBodySchema = z.object({ title: z.string().optional() });
const createTaskBodySchema = z.object({
  title: z.string().optional(),
  notes: z.string().optional(),
  due: z.string().optional(),
  deadline: wireDeadlineSchema.optional(),
});
const patchTaskBodySchema = z.object({
  title: z.string().optional(),
  notes: z.union([z.string(), z.null()]).optional(),
  due: z.union([z.string(), z.null()]).optional(),
  deadline: z.union([wireDeadlineSchema, z.null()]).optional(),
  deleted: z.literal(false).optional(),
  status: z.enum(['needsAction', 'completed']).optional(),
  completed: z.null().optional(),
});

const toWireTask = (task: Task): Readonly<Record<string, unknown>> => ({
  ...task,
  ...(task.deadline !== undefined ? { deadline: toWireDeadline(task.deadline) } : {}),
});

const toWireTaskPage = (page: TaskPage): Readonly<Record<string, unknown>> => ({
  items: page.items.map(toWireTask),
  ...(page.nextPageToken !== undefined ? { nextPageToken: page.nextPageToken } : {}),
});

const readBody = (req: http.IncomingMessage): Promise<string> =>
  new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

const sendJson = (res: http.ServerResponse, status: number, payload: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
};

const sendApiError = (res: http.ServerResponse, error: GTasksApiError): void => {
  sendJson(res, error.kind === 'http' ? error.status : 500, { error: { message: error.message } });
};

const sendResult = <T>(res: http.ServerResponse, result: Result<T, GTasksApiError>): void => {
  if (!result.ok) {
    sendApiError(res, result.error);
    return;
  }
  sendJson(res, 200, result.value);
};

const sendNoContent = (res: http.ServerResponse, result: Result<void, GTasksApiError>): void => {
  if (!result.ok) {
    sendApiError(res, result.error);
    return;
  }
  res.writeHead(204);
  res.end();
};

export const startReplayGoogleTasksServer = async (options?: {
  readonly accessToken?: string;
  readonly onRequest?: (req: { readonly method: string; readonly path: string; readonly body: string }) => void;
}): Promise<{
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}> => {
  const mock = createGTasksMock();

  const server = http.createServer((req, res) => {
    void (async () => {
      const expectedToken = options?.accessToken ?? REPLAY_ACCESS_TOKEN;
      if (req.headers.authorization !== `Bearer ${expectedToken}`) {
        sendJson(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
        return;
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname.replace(/^\/tasks\/v1/, '');
      const method = (req.method ?? 'GET').toUpperCase();
      const bodyStr = method === 'POST' || method === 'PATCH' ? await readBody(req) : '';
      options?.onRequest?.({ method, path, body: bodyStr });

      // /users/@me/lists
      if (path === '/users/@me/lists' && method === 'GET') {
        const maxResults = Number.parseInt(url.searchParams.get('maxResults') ?? '20', 10);
        const pageToken = url.searchParams.get('pageToken') ?? undefined;
        sendResult(
          res,
          await mock.listTaskLists({
            maxResults,
            ...(pageToken !== undefined ? { pageToken } : {}),
          }),
        );
        return;
      }

      if (path === '/users/@me/lists' && method === 'POST') {
        const parsed = titleBodySchema.parse(JSON.parse(bodyStr));
        sendResult(res, await mock.createTaskList({ title: parsed.title ?? '' }));
        return;
      }

      const listMatch = /^\/users\/@me\/lists\/([^/]+)$/.exec(path);
      if (listMatch?.[1]) {
        const listId = TaskListId(decodeURIComponent(listMatch[1]));
        if (method === 'GET') {
          sendResult(res, await mock.getTaskList(listId));
          return;
        }
        if (method === 'PATCH') {
          const parsed = titleBodySchema.parse(JSON.parse(bodyStr));
          sendResult(res, await mock.updateTaskList({ taskListId: listId, title: parsed.title ?? '' }));
          return;
        }
        if (method === 'DELETE') {
          sendNoContent(res, await mock.deleteTaskList(listId));
          return;
        }
      }

      const clearMatch = /^\/lists\/([^/]+)\/clear$/.exec(path);
      if (clearMatch?.[1] && method === 'POST') {
        const listId = TaskListId(decodeURIComponent(clearMatch[1]));
        sendNoContent(res, await mock.clearTasks(listId));
        return;
      }

      const tasksCollectionMatch = /^\/lists\/([^/]+)\/tasks$/.exec(path);
      if (tasksCollectionMatch?.[1]) {
        const listId = TaskListId(decodeURIComponent(tasksCollectionMatch[1]));
        if (method === 'GET') {
          const maxResults = Number.parseInt(url.searchParams.get('maxResults') ?? '20', 10);
          const pageToken = url.searchParams.get('pageToken') ?? undefined;
          const dueMin = url.searchParams.get('dueMin') ?? undefined;
          const dueMax = url.searchParams.get('dueMax') ?? undefined;
          const completedMin = url.searchParams.get('completedMin') ?? undefined;
          const completedMax = url.searchParams.get('completedMax') ?? undefined;
          const updatedMin = url.searchParams.get('updatedMin') ?? undefined;
          const listed = await mock.listTasks({
            taskListId: listId,
            maxResults,
            showCompleted: url.searchParams.get('showCompleted') === 'true',
            showHidden: url.searchParams.get('showHidden') === 'true',
            showDeleted: url.searchParams.get('showDeleted') === 'true',
            showAssigned: url.searchParams.get('showAssigned') === 'true',
            ...(pageToken !== undefined ? { pageToken } : {}),
            ...(dueMin !== undefined ? { dueMin } : {}),
            ...(dueMax !== undefined ? { dueMax } : {}),
            ...(completedMin !== undefined ? { completedMin } : {}),
            ...(completedMax !== undefined ? { completedMax } : {}),
            ...(updatedMin !== undefined ? { updatedMin } : {}),
          });
          sendResult(res, listed.ok ? { ok: true, value: toWireTaskPage(listed.value) } : listed);
          return;
        }
        if (method === 'POST') {
          const parsed = createTaskBodySchema.parse(JSON.parse(bodyStr));
          const parent = url.searchParams.get('parent') ?? undefined;
          const previous = url.searchParams.get('previous') ?? undefined;
          const deadline = fromWireDeadline(parsed.deadline);
          const created = await mock.createTask({
            taskListId: listId,
            title: parsed.title ?? '',
            ...(parsed.notes !== undefined ? { notes: parsed.notes } : {}),
            ...(parsed.due !== undefined ? { due: parsed.due } : {}),
            ...(deadline !== undefined ? { deadline } : {}),
            ...(parent !== undefined ? { parent: TaskId(parent) } : {}),
            ...(previous !== undefined ? { previous: TaskId(previous) } : {}),
          });
          sendResult(res, created.ok ? { ok: true, value: toWireTask(created.value) } : created);
          return;
        }
      }

      const moveMatch = /^\/lists\/([^/]+)\/tasks\/([^/]+)\/move$/.exec(path);
      if (moveMatch?.[1] && moveMatch[2] && method === 'POST') {
        const listId = TaskListId(decodeURIComponent(moveMatch[1]));
        const taskId = TaskId(decodeURIComponent(moveMatch[2]));
        const destinationTasklist = url.searchParams.get('destinationTasklist') ?? undefined;
        const parent = url.searchParams.get('parent') ?? undefined;
        const previous = url.searchParams.get('previous') ?? undefined;
        const moved = await mock.moveTask({
          taskListId: listId,
          taskId,
          ...(destinationTasklist !== undefined ? { destinationTasklist: TaskListId(destinationTasklist) } : {}),
          ...(parent !== undefined ? { parent: TaskId(parent) } : {}),
          ...(previous !== undefined ? { previous: TaskId(previous) } : {}),
        });
        sendResult(res, moved.ok ? { ok: true, value: toWireTask(moved.value) } : moved);
        return;
      }

      const taskItemMatch = /^\/lists\/([^/]+)\/tasks\/([^/]+)$/.exec(path);
      if (taskItemMatch?.[1] && taskItemMatch[2]) {
        const listId = TaskListId(decodeURIComponent(taskItemMatch[1]));
        const taskId = TaskId(decodeURIComponent(taskItemMatch[2]));
        if (method === 'GET') {
          const found = await mock.getTask(listId, taskId);
          sendResult(res, found.ok ? { ok: true, value: toWireTask(found.value) } : found);
          return;
        }
        if (method === 'PATCH') {
          const parsed = patchTaskBodySchema.parse(JSON.parse(bodyStr));
          const deadline =
            parsed.deadline === undefined
              ? undefined
              : parsed.deadline === null
                ? null
                : fromWireDeadline(parsed.deadline);
          const patch = {
            ...(parsed.title !== undefined ? { title: parsed.title } : {}),
            ...(parsed.notes !== undefined ? { notes: parsed.notes } : {}),
            ...(parsed.due !== undefined ? { due: parsed.due } : {}),
            ...(deadline !== undefined ? { deadline } : {}),
            ...(parsed.deleted === false ? { deleted: false as const } : {}),
            ...(parsed.status !== undefined ? { status: parsed.status } : {}),
            ...(parsed.completed === null ? { completed: null } : {}),
          };
          const updated = await mock.updateTask({ taskListId: listId, taskId, patch });
          sendResult(res, updated.ok ? { ok: true, value: toWireTask(updated.value) } : updated);
          return;
        }
        if (method === 'DELETE') {
          sendNoContent(res, await mock.deleteTask(listId, taskId));
          return;
        }
      }

      sendJson(res, 404, { error: { code: 404, message: `Not Found: ${method} ${path}` } });
    })();
  });

  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Expected TCP port for replay server');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/tasks/v1`,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
};
