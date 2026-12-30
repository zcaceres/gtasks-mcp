import type { z } from 'zod';
import { redactSecrets } from '../../shared/redact.ts';
import { getActiveCallTimeLimitMs } from '../../shared/time-limit.ts';
import { err, type GTasksApiError, ok, type Result, type TaskId, type TaskListId } from '../../shared/types.ts';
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
import type { CreateTaskRequest, MoveTaskRequest, Task, TaskPage, UpdateTaskRequest } from '../../tasks/nouns.ts';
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
import {
  type AttemptFailure,
  classifyHttpFailure,
  GOOGLE_TASKS_MAX_RETRIES,
  type HttpMethod,
  isRetryableAttempt,
  parseRetryAfterMs,
  retryDelayMs,
} from './retry.ts';
import {
  type GoogleErrorBody,
  googleErrorBodySchema,
  taskListsPageWireSchema,
  taskListWireSchema,
  tasksPageWireSchema,
  taskWireSchema,
  toTask,
  toTaskList,
  toWireDeadline,
} from './wire.ts';

export {
  type AttemptFailure,
  GOOGLE_TASKS_MAX_RETRIES,
  GOOGLE_TASKS_RETRY_AFTER_CAP_MS,
  GOOGLE_TASKS_RETRY_BASE_DELAY_MS,
  GOOGLE_TASKS_RETRY_MAX_DELAY_MS,
  isRetryableAttempt,
  parseRetryAfterMs,
  retryDelayMs,
} from './retry.ts';

export const GOOGLE_TASKS_BASE_URL = 'https://tasks.googleapis.com/tasks/v1';
export const GOOGLE_TASKS_TIMEOUT_MS = 30_000;

/** Encodes one path segment; `@default` stays literal. */
const encodeSegment = (segment: string): string => (segment === '@default' ? '@default' : encodeURIComponent(segment));

/**
 * A "." or ".." path segment, also percent-encoded: `new URL()` collapses all of them into another path, so a
 * request whose path holds one is never sent (D34).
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
  /** Retries after the first attempt (default GOOGLE_TASKS_MAX_RETRIES; 0 disables retries) (D36). */
  readonly maxRetries?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly nowMs?: () => number;
  /** Optional override for the active call time limit (epoch ms) used to bound retries (D44). */
  readonly getTimeLimitAtMs?: () => number | undefined;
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
};

type RequestOptions = {
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
};

export const createGTasksRestClient = (options: GTasksRestClientOptions): GTasksRestClient => {
  const baseUrl = (options.baseUrl ?? GOOGLE_TASKS_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? GOOGLE_TASKS_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;
  const maxRetries = options.maxRetries ?? GOOGLE_TASKS_MAX_RETRIES;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const nowMs = options.nowMs ?? Date.now;

  const sendRaw = async (
    method: HttpMethod,
    path: string,
    reqOptions: RequestOptions = {},
  ): Promise<Result<string, GTasksApiError>> => {
    if (hasDotSegment(path)) {
      return err({ kind: 'http', status: 400, message: 'refused locally: an id must not be "." or ".."' });
    }
    const timeLimitAtMs = options.getTimeLimitAtMs?.() ?? getActiveCallTimeLimitMs();
    for (let retry = 0; ; retry++) {
      let attemptTimeoutMs = timeoutMs;
      let cappedByTimeLimit = false;
      if (timeLimitAtMs !== undefined) {
        const remaining = timeLimitAtMs - nowMs();
        if (remaining <= 0) {
          return err({
            kind: 'time_limit',
            message: 'Stopped: this tool call reached its 120s limit and sent nothing more',
          });
        }
        cappedByTimeLimit = remaining < timeoutMs;
        attemptTimeoutMs = Math.min(timeoutMs, remaining);
      }
      const attempt = await sendOnce(method, path, reqOptions, attemptTimeoutMs, cappedByTimeLimit);
      if (attempt.result.ok || retry >= maxRetries || !isRetryableAttempt(method, attempt.failure)) {
        return attempt.result;
      }
      const delay = retryDelayMs(retry, attempt.failure, random());
      if (timeLimitAtMs !== undefined) {
        const remaining = timeLimitAtMs - nowMs();
        if (remaining <= 0 || delay >= remaining) {
          return err({
            kind: 'time_limit',
            message: 'Stopped: this tool call reached its 120s limit while retrying and sent nothing more',
          });
        }
      }
      await sleep(delay);
    }
  };

  const sendOnce = async (
    method: HttpMethod,
    path: string,
    reqOptions: RequestOptions,
    attemptTimeoutMs: number,
    cappedByTimeLimit: boolean,
  ): Promise<{ readonly result: Result<string, GTasksApiError>; readonly failure: AttemptFailure }> => {
    const final: AttemptFailure = { kind: 'final' };
    const tokenResult = await options.getAccessToken();
    if (!tokenResult.ok) {
      return { result: err({ kind: 'auth', message: redactSecrets(tokenResult.error) }), failure: final };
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
    const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);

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

    const failedTransport = (error: unknown): { result: Result<string, GTasksApiError>; failure: AttemptFailure } => {
      if (isAbortError(error) || controller.signal.aborted) {
        if (cappedByTimeLimit) {
          return {
            result: err({
              kind: 'time_limit',
              message: 'Stopped: this tool call reached its 120s limit and sent nothing more',
            }),
            failure: final,
          };
        }
        return {
          result: err({ kind: 'timeout', message: `Request timed out after ${timeoutMs}ms` }),
          failure: { kind: 'timeout' },
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        result: err({ kind: 'network', message: redactSecrets(message, [accessToken]) }),
        failure: { kind: 'network' },
      };
    };

    let response: Response;
    try {
      response = await fetchFn(url, init);
    } catch (error: unknown) {
      clearTimeout(timer);
      return failedTransport(error);
    }

    let rawText: string;
    try {
      rawText = await response.text();
    } catch (error: unknown) {
      clearTimeout(timer);
      return failedTransport(error);
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      let detail = response.statusText || `HTTP ${response.status}`;
      let body: GoogleErrorBody | undefined;
      if (rawText.trim().length > 0) {
        try {
          const parsedErr = googleErrorBodySchema.safeParse(JSON.parse(rawText));
          if (parsedErr.success) body = parsedErr.data;
          if (parsedErr.success && parsedErr.data.error?.message) {
            detail = parsedErr.data.error.message;
          } else {
            detail = rawText.slice(0, 300);
          }
        } catch {
          detail = rawText.slice(0, 300);
        }
      }
      return {
        result: err({
          kind: 'http',
          status: response.status,
          message: redactSecrets(detail, [accessToken]),
        }),
        failure: classifyHttpFailure(
          response.status,
          body,
          parseRetryAfterMs(response.headers.get('retry-after'), nowMs()),
        ),
      };
    }

    return { result: ok(rawText), failure: final };
  };

  const requestJson = async <T>(
    method: HttpMethod,
    path: string,
    schema: z.ZodType<T>,
    reqOptions: RequestOptions = {},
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
    reqOptions: RequestOptions = {},
  ): Promise<Result<void, GTasksApiError>> => {
    const rawResult = await sendRaw(method, path, reqOptions);
    if (!rawResult.ok) return rawResult;
    return ok(undefined);
  };

  return {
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
          ...(request.deadline !== undefined ? { deadline: toWireDeadline(request.deadline) } : {}),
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
          body: {
            ...request.patch,
            ...(request.patch.deadline !== undefined ? { deadline: toWireDeadline(request.patch.deadline) } : {}),
          },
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
