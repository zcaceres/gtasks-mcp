import { z } from 'zod';
import { redactSecrets } from '../../shared/redact.ts';
import { err, type GTasksApiError, ok, type Result, TaskId, TaskListId } from '../../shared/types.ts';
import type {
  CreateTaskListRequest,
  ListTaskListsRequest,
  TaskList,
  TaskListPage,
  UpdateTaskListRequest,
} from '../../tasklists/nouns.ts';
import type {
  CreateTaskListPort,
  DeleteTaskListPort,
  GetTaskListPort,
  ListTaskListsPort,
  UpdateTaskListPort,
} from '../../tasklists/ports.ts';
import type {
  AssignmentInfo,
  CreateTaskRequest,
  MoveTaskRequest,
  Task,
  TaskLink,
  TaskPage,
  UpdateTaskRequest,
} from '../../tasks/nouns.ts';
import type {
  ClearTasksPort,
  CreateTaskPort,
  DeleteTaskPort,
  GetTaskPort,
  ListTasksPort,
  ListTasksQuery,
  MoveTaskPort,
  UpdateTaskPort,
} from '../../tasks/ports.ts';

export const GOOGLE_TASKS_BASE_URL = 'https://tasks.googleapis.com/tasks/v1';
export const GOOGLE_TASKS_TIMEOUT_MS = 30_000;

const taskListWireSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  updated: z.string().optional(),
  selfLink: z.string().optional(),
  etag: z.string().optional(),
});

const taskListsPageWireSchema = z.object({
  items: z.array(taskListWireSchema).optional(),
  nextPageToken: z.string().optional(),
});

const taskLinkWireSchema = z.object({
  type: z.string().optional(),
  description: z.string().optional(),
  link: z.string().optional(),
});

const assignmentInfoWireSchema = z.object({
  surfaceType: z.string().optional(),
  linkToTask: z.string().optional(),
  driveResourceInfo: z
    .object({
      driveFileId: z.string().optional(),
      resourceKey: z.string().optional(),
    })
    .optional(),
  spaceInfo: z
    .object({
      space: z.string().optional(),
    })
    .optional(),
});

const taskWireSchema = z.object({
  id: z.string().min(1),
  title: z.string().optional(),
  notes: z.string().optional(),
  status: z.enum(['needsAction', 'completed']).optional(),
  due: z.string().optional(),
  completed: z.string().optional(),
  parent: z.string().min(1).optional(),
  position: z.string().optional(),
  hidden: z.boolean().optional(),
  deleted: z.boolean().optional(),
  links: z.array(taskLinkWireSchema).optional(),
  webViewLink: z.string().optional(),
  assignmentInfo: assignmentInfoWireSchema.optional(),
  updated: z.string().optional(),
  etag: z.string().optional(),
});

const tasksPageWireSchema = z.object({
  items: z.array(taskWireSchema).optional(),
  nextPageToken: z.string().optional(),
});

const googleErrorBodySchema = z.object({
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

const toTaskList = (raw: z.infer<typeof taskListWireSchema>): TaskList => ({
  id: TaskListId(raw.id),
  title: raw.title,
  ...(raw.updated !== undefined ? { updated: raw.updated } : {}),
  ...(raw.selfLink !== undefined ? { selfLink: raw.selfLink } : {}),
  ...(raw.etag !== undefined ? { etag: raw.etag } : {}),
});

const toTaskLink = (raw: z.infer<typeof taskLinkWireSchema>): TaskLink => ({
  ...(raw.type !== undefined ? { type: raw.type } : {}),
  ...(raw.description !== undefined ? { description: raw.description } : {}),
  ...(raw.link !== undefined ? { link: raw.link } : {}),
});

const toAssignmentInfo = (raw: z.infer<typeof assignmentInfoWireSchema>): AssignmentInfo => ({
  ...(raw.surfaceType !== undefined ? { surfaceType: raw.surfaceType } : {}),
  ...(raw.linkToTask !== undefined ? { linkToTask: raw.linkToTask } : {}),
  ...(raw.driveResourceInfo !== undefined
    ? {
        driveResourceInfo: {
          ...(raw.driveResourceInfo.driveFileId !== undefined
            ? { driveFileId: raw.driveResourceInfo.driveFileId }
            : {}),
          ...(raw.driveResourceInfo.resourceKey !== undefined
            ? { resourceKey: raw.driveResourceInfo.resourceKey }
            : {}),
        },
      }
    : {}),
  ...(raw.spaceInfo !== undefined
    ? {
        spaceInfo: {
          ...(raw.spaceInfo.space !== undefined ? { space: raw.spaceInfo.space } : {}),
        },
      }
    : {}),
});

const toTask = (raw: z.infer<typeof taskWireSchema>, taskListId: TaskListId): Task => ({
  id: TaskId(raw.id),
  taskListId,
  title: raw.title ?? '',
  status: raw.status ?? 'needsAction',
  ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
  ...(raw.due !== undefined ? { due: raw.due } : {}),
  ...(raw.completed !== undefined ? { completed: raw.completed } : {}),
  ...(raw.parent !== undefined ? { parent: TaskId(raw.parent) } : {}),
  ...(raw.position !== undefined ? { position: raw.position } : {}),
  ...(raw.hidden !== undefined ? { hidden: raw.hidden } : {}),
  ...(raw.deleted !== undefined ? { deleted: raw.deleted } : {}),
  ...(raw.links !== undefined ? { links: raw.links.map(toTaskLink) } : {}),
  ...(raw.webViewLink !== undefined ? { webViewLink: raw.webViewLink } : {}),
  ...(raw.assignmentInfo !== undefined ? { assignmentInfo: toAssignmentInfo(raw.assignmentInfo) } : {}),
  ...(raw.updated !== undefined ? { updated: raw.updated } : {}),
  ...(raw.etag !== undefined ? { etag: raw.etag } : {}),
});

/** Encodes one path segment; `@default` stays literal. */
const encodeSegment = (segment: string): string => (segment === '@default' ? '@default' : encodeURIComponent(segment));

/**
 * A "." or ".." path segment, also percent-encoded: `new URL()` collapses all of them into another path, so a
 * request whose path holds one is never sent (D44).
 */
const DOT_SEGMENT_RE = /^(?:\.|%2e){1,2}$/i;
const hasDotSegment = (path: string): boolean => path.split('/').some((segment) => DOT_SEGMENT_RE.test(segment));

const isAbortError = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');

export type GTasksRestClientOptions = {
  readonly getAccessToken: () => Promise<Result<string, string>>;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
};

export type GTasksRestClient = {
  readonly listTaskLists: ListTaskListsPort;
  readonly getTaskList: GetTaskListPort;
  readonly createTaskList: CreateTaskListPort;
  readonly updateTaskList: UpdateTaskListPort;
  readonly deleteTaskList: DeleteTaskListPort;
  readonly listTasks: ListTasksPort;
  readonly getTask: GetTaskPort;
  readonly createTask: CreateTaskPort;
  readonly updateTask: UpdateTaskPort;
  readonly moveTask: MoveTaskPort;
  readonly deleteTask: DeleteTaskPort;
  readonly clearTasks: ClearTasksPort;
  readonly requestJson: <T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    options?: {
      readonly query?: Readonly<Record<string, string | undefined>>;
      readonly body?: unknown;
    },
  ) => Promise<Result<T, GTasksApiError>>;
  readonly requestEmpty: (
    method: 'POST' | 'DELETE',
    path: string,
    options?: {
      readonly query?: Readonly<Record<string, string | undefined>>;
      readonly body?: unknown;
    },
  ) => Promise<Result<void, GTasksApiError>>;
};

export const createGTasksRestClient = (options: GTasksRestClientOptions): GTasksRestClient => {
  const baseUrl = (options.baseUrl ?? GOOGLE_TASKS_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? GOOGLE_TASKS_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;

  const sendRaw = async (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    reqOptions: {
      readonly query?: Readonly<Record<string, string | undefined>>;
      readonly body?: unknown;
    } = {},
  ): Promise<Result<string, GTasksApiError>> => {
    if (hasDotSegment(path)) {
      return err({ kind: 'http', status: 400, message: 'refused locally: an id must not be "." or ".."' });
    }
    const tokenResult = await options.getAccessToken();
    if (!tokenResult.ok) {
      return err({ kind: 'auth', message: redactSecrets(tokenResult.error) });
    }
    const accessToken = tokenResult.value;

    const url = new URL(`${baseUrl}${path}`);
    if (reqOptions.query) {
      for (const [key, value] of Object.entries(reqOptions.query)) {
        if (value !== undefined) {
          url.searchParams.set(key, value);
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    };
    const init: RequestInit = {
      method,
      headers,
      signal: controller.signal,
    };
    if (reqOptions.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(reqOptions.body);
    }

    let response: Response;
    try {
      response = await fetchFn(url, init);
    } catch (error: unknown) {
      clearTimeout(timer);
      if (isAbortError(error) || controller.signal.aborted) {
        return err({ kind: 'timeout', message: `Request timed out after ${timeoutMs}ms` });
      }
      const message = error instanceof Error ? error.message : String(error);
      return err({ kind: 'network', message: redactSecrets(message, [accessToken]) });
    }

    let rawText: string;
    try {
      rawText = await response.text();
    } catch (error: unknown) {
      clearTimeout(timer);
      if (isAbortError(error) || controller.signal.aborted) {
        return err({ kind: 'timeout', message: `Request timed out after ${timeoutMs}ms` });
      }
      const message = error instanceof Error ? error.message : String(error);
      return err({ kind: 'network', message: redactSecrets(message, [accessToken]) });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      let detail = response.statusText || `HTTP ${response.status}`;
      if (rawText.trim().length > 0) {
        try {
          const parsedErr = googleErrorBodySchema.safeParse(JSON.parse(rawText));
          if (parsedErr.success && parsedErr.data.error?.message) {
            detail = parsedErr.data.error.message;
          } else {
            detail = rawText.slice(0, 300);
          }
        } catch {
          detail = rawText.slice(0, 300);
        }
      }
      return err({
        kind: 'http',
        status: response.status,
        message: redactSecrets(detail, [accessToken]),
      });
    }

    return ok(rawText);
  };

  const requestJson = async <T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    reqOptions: {
      readonly query?: Readonly<Record<string, string | undefined>>;
      readonly body?: unknown;
    } = {},
  ): Promise<Result<T, GTasksApiError>> => {
    const rawResult = await sendRaw(method, path, reqOptions);
    if (!rawResult.ok) return rawResult;

    let parsedJson: unknown;
    try {
      parsedJson = rawResult.value.trim().length > 0 ? JSON.parse(rawResult.value) : {};
    } catch {
      return err({ kind: 'parse', message: 'Invalid JSON returned by Google Tasks API' });
    }

    const validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      return err({ kind: 'parse', message: 'Unexpected response shape returned by Google Tasks API' });
    }

    return ok(validated.data);
  };

  const requestEmpty = async (
    method: 'POST' | 'DELETE',
    path: string,
    reqOptions: {
      readonly query?: Readonly<Record<string, string | undefined>>;
      readonly body?: unknown;
    } = {},
  ): Promise<Result<void, GTasksApiError>> => {
    const rawResult = await sendRaw(method, path, reqOptions);
    if (!rawResult.ok) return rawResult;
    return ok(undefined);
  };

  return {
    requestJson,
    requestEmpty,

    listTaskLists: async (request: ListTaskListsRequest): Promise<Result<TaskListPage, GTasksApiError>> => {
      const res = await requestJson('GET', '/users/@me/lists', taskListsPageWireSchema, {
        query: {
          maxResults: String(request.maxResults),
          pageToken: request.pageToken,
        },
      });
      if (!res.ok) return res;
      return ok({
        items: (res.value.items ?? []).map(toTaskList),
        ...(res.value.nextPageToken !== undefined && res.value.nextPageToken.length > 0
          ? { nextPageToken: res.value.nextPageToken }
          : {}),
      });
    },

    getTaskList: async (taskListId: TaskListId): Promise<Result<TaskList, GTasksApiError>> => {
      const res = await requestJson('GET', `/users/@me/lists/${encodeSegment(taskListId)}`, taskListWireSchema);
      if (!res.ok) return res;
      return ok(toTaskList(res.value));
    },

    createTaskList: async (request: CreateTaskListRequest): Promise<Result<TaskList, GTasksApiError>> => {
      const res = await requestJson('POST', '/users/@me/lists', taskListWireSchema, {
        body: { title: request.title },
      });
      if (!res.ok) return res;
      return ok(toTaskList(res.value));
    },

    updateTaskList: async (request: UpdateTaskListRequest): Promise<Result<TaskList, GTasksApiError>> => {
      const res = await requestJson(
        'PATCH',
        `/users/@me/lists/${encodeSegment(request.taskListId)}`,
        taskListWireSchema,
        {
          body: { title: request.title },
        },
      );
      if (!res.ok) return res;
      return ok(toTaskList(res.value));
    },

    deleteTaskList: async (taskListId: TaskListId): Promise<Result<void, GTasksApiError>> => {
      return requestEmpty('DELETE', `/users/@me/lists/${encodeSegment(taskListId)}`);
    },

    listTasks: async (query: ListTasksQuery): Promise<Result<TaskPage, GTasksApiError>> => {
      const res = await requestJson('GET', `/lists/${encodeSegment(query.taskListId)}/tasks`, tasksPageWireSchema, {
        query: {
          maxResults: String(query.maxResults),
          showCompleted: String(query.showCompleted),
          showHidden: String(query.showHidden),
          showDeleted: String(query.showDeleted),
          showAssigned: String(query.showAssigned),
          pageToken: query.pageToken,
          dueMin: query.dueMin,
          dueMax: query.dueMax,
          completedMin: query.completedMin,
          completedMax: query.completedMax,
          updatedMin: query.updatedMin,
        },
      });
      if (!res.ok) return res;
      return ok({
        items: (res.value.items ?? []).map((item) => toTask(item, query.taskListId)),
        ...(res.value.nextPageToken !== undefined && res.value.nextPageToken.length > 0
          ? { nextPageToken: res.value.nextPageToken }
          : {}),
      });
    },

    getTask: async (taskListId: TaskListId, taskId: TaskId): Promise<Result<Task, GTasksApiError>> => {
      const res = await requestJson(
        'GET',
        `/lists/${encodeSegment(taskListId)}/tasks/${encodeSegment(taskId)}`,
        taskWireSchema,
      );
      if (!res.ok) return res;
      return ok(toTask(res.value, taskListId));
    },

    createTask: async (request: CreateTaskRequest): Promise<Result<Task, GTasksApiError>> => {
      const res = await requestJson('POST', `/lists/${encodeSegment(request.taskListId)}/tasks`, taskWireSchema, {
        query: {
          parent: request.parent,
          previous: request.previous,
        },
        body: {
          title: request.title,
          ...(request.notes !== undefined ? { notes: request.notes } : {}),
          ...(request.due !== undefined ? { due: request.due } : {}),
        },
      });
      if (!res.ok) return res;
      return ok(toTask(res.value, request.taskListId));
    },

    updateTask: async (request: UpdateTaskRequest): Promise<Result<Task, GTasksApiError>> => {
      const res = await requestJson(
        'PATCH',
        `/lists/${encodeSegment(request.taskListId)}/tasks/${encodeSegment(request.taskId)}`,
        taskWireSchema,
        {
          body: request.patch,
        },
      );
      if (!res.ok) return res;
      return ok(toTask(res.value, request.taskListId));
    },

    moveTask: async (request: MoveTaskRequest): Promise<Result<Task, GTasksApiError>> => {
      const res = await requestJson(
        'POST',
        `/lists/${encodeSegment(request.taskListId)}/tasks/${encodeSegment(request.taskId)}/move`,
        taskWireSchema,
        {
          query: {
            destinationTasklist: request.destinationTasklist,
            parent: request.parent,
            previous: request.previous,
          },
        },
      );
      if (!res.ok) return res;
      return ok(toTask(res.value, request.destinationTasklist ?? request.taskListId));
    },

    deleteTask: async (taskListId: TaskListId, taskId: TaskId): Promise<Result<void, GTasksApiError>> => {
      return requestEmpty('DELETE', `/lists/${encodeSegment(taskListId)}/tasks/${encodeSegment(taskId)}`);
    },

    clearTasks: async (taskListId: TaskListId): Promise<Result<void, GTasksApiError>> => {
      return requestEmpty('POST', `/lists/${encodeSegment(taskListId)}/clear`);
    },
  };
};
