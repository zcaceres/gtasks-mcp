import { z } from 'zod';
import { redactSecrets } from '../../shared/redact.ts';
import { err, type GTasksApiError, ok, type Result, TaskListId } from '../../shared/types.ts';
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

const encodeSegment = (segment: string): string => (segment === '@default' ? '@default' : encodeURIComponent(segment));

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
    const tokenResult = await options.getAccessToken();
    if (!tokenResult.ok) {
      return err({ kind: 'http', status: 401, message: redactSecrets(tokenResult.error) });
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
  };
};
