import { z } from 'zod';
import { redactSecrets } from '../../shared/redact.ts';
import { getActiveCallTimeLimitMs } from '../../shared/time-limit.ts';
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
/** Retry policy for transient Google Tasks API failures (D36). */
export const GOOGLE_TASKS_MAX_RETRIES = 3;
export const GOOGLE_TASKS_RETRY_BASE_DELAY_MS = 500;
export const GOOGLE_TASKS_RETRY_MAX_DELAY_MS = 8_000;
export const GOOGLE_TASKS_RETRY_AFTER_CAP_MS = 30_000;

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
  deadline: z
    .object({
      date: z
        .object({ year: z.number().optional(), month: z.number().optional(), day: z.number().optional() })
        .optional(),
    })
    .optional(),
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
      status: z.string().optional(),
      errors: z.array(z.object({ reason: z.string().optional() })).optional(),
    })
    .optional(),
});

const RATE_LIMIT_REASONS: ReadonlySet<string> = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** What a failed attempt was, as far as the retry policy cares (D36). */
export type AttemptFailure =
  | { readonly kind: 'rate-limited'; readonly retryAfterMs?: number }
  | { readonly kind: 'server-error' }
  | { readonly kind: 'network' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'final' };

/**
 * Whether a failed attempt may be retried (D36): rate limits for every method (Google rejected the request before
 * acting on it); 5xx and network failures only for GET, PATCH and DELETE (repeating them is safe); timeouts only for
 * GET. POST (create, move, clear) is never retried after it may have reached Google.
 */
export const isRetryableAttempt = (method: HttpMethod, failure: AttemptFailure): boolean => {
  switch (failure.kind) {
    case 'rate-limited':
      return true;
    case 'server-error':
    case 'network':
      return method !== 'POST';
    case 'timeout':
      return method === 'GET';
    case 'final':
      return false;
    default:
      return failure satisfies never;
  }
};

/** Delay before retry number `retry` (0-based): Retry-After when given (capped), else full-jitter exponential backoff (D36). */
export const retryDelayMs = (retry: number, failure: AttemptFailure, random: number): number => {
  if (failure.kind === 'rate-limited' && failure.retryAfterMs !== undefined) {
    return Math.min(Math.max(failure.retryAfterMs, 0), GOOGLE_TASKS_RETRY_AFTER_CAP_MS);
  }
  const ceiling = Math.min(GOOGLE_TASKS_RETRY_MAX_DELAY_MS, GOOGLE_TASKS_RETRY_BASE_DELAY_MS * 2 ** retry);
  return Math.floor(random * ceiling);
};

/** Parses a Retry-After header (delta-seconds or HTTP-date) relative to `nowMs`. */
export const parseRetryAfterMs = (header: string | null, nowMs: number): number | undefined => {
  if (header === null) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(at - nowMs, 0);
};

const classifyHttpFailure = (
  status: number,
  body: z.infer<typeof googleErrorBodySchema> | undefined,
  retryAfterMs: number | undefined,
): AttemptFailure => {
  const rateLimitedBy403 =
    status === 403 &&
    (body?.error?.status === 'RESOURCE_EXHAUSTED' ||
      (body?.error?.errors ?? []).some((e) => e.reason !== undefined && RATE_LIMIT_REASONS.has(e.reason)));
  if (status === 429 || rateLimitedBy403) {
    return { kind: 'rate-limited', ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
  }
  if (status >= 500 && status <= 599) return { kind: 'server-error' };
  return { kind: 'final' };
};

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

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

/** Google's `Deadline { date: { year, month, day } }` as a calendar date, when all three are set (D41). */
const fromWireDeadline = (raw: z.infer<typeof taskWireSchema>['deadline']): string | undefined => {
  const date = raw?.date;
  if (date?.year === undefined || date.month === undefined || date.day === undefined) return undefined;
  return `${pad(date.year, 4)}-${pad(date.month, 2)}-${pad(date.day, 2)}`;
};

/**
 * A calendar date `YYYY-MM-DD` as Google's `Deadline`; `null` stays `null`, which is what clears it on `tasks.patch`
 * (an empty `{}` is ignored there, checked live 2026-12-19) (D41).
 */
const toWireDeadline = (
  deadline: string | null,
): { readonly date: { readonly year: number; readonly month: number; readonly day: number } } | null => {
  if (deadline === null) return null;
  const [year, month, day] = deadline.split('-').map((part) => Number.parseInt(part, 10));
  if (year === undefined || month === undefined || day === undefined) return null;
  return { date: { year, month, day } };
};

const toTask = (raw: z.infer<typeof taskWireSchema>, taskListId: TaskListId): Task => {
  const deadline = fromWireDeadline(raw.deadline);
  return {
    id: TaskId(raw.id),
    taskListId,
    title: raw.title ?? '',
    status: raw.status ?? 'needsAction',
    ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
    ...(raw.due !== undefined ? { due: raw.due } : {}),
    ...(deadline !== undefined ? { deadline } : {}),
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
  };
};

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
  const maxRetries = options.maxRetries ?? GOOGLE_TASKS_MAX_RETRIES;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const nowMs = options.nowMs ?? Date.now;

  const sendRaw = async (
    method: HttpMethod,
    path: string,
    reqOptions: {
      readonly query?: Readonly<Record<string, string | undefined>>;
      readonly body?: unknown;
    } = {},
  ): Promise<Result<string, GTasksApiError>> => {
    if (hasDotSegment(path)) {
      return err({ kind: 'http', status: 400, message: 'refused locally: an id must not be "." or ".."' });
    }
    const timeLimitAtMs = options.getTimeLimitAtMs?.() ?? getActiveCallTimeLimitMs();
    for (let retry = 0; ; retry++) {
      let attemptTimeoutMs = timeoutMs;
      if (timeLimitAtMs !== undefined) {
        const remaining = timeLimitAtMs - nowMs();
        if (remaining <= 0) {
          return err({
            kind: 'time_limit',
            message: 'Stopped: this tool call reached its 120s limit and sent nothing more',
          });
        }
        attemptTimeoutMs = Math.min(timeoutMs, remaining);
      }
      const attempt = await sendOnce(method, path, reqOptions, attemptTimeoutMs);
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
    reqOptions: {
      readonly query?: Readonly<Record<string, string | undefined>>;
      readonly body?: unknown;
    },
    attemptTimeoutMs: number,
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
      let body: z.infer<typeof googleErrorBodySchema> | undefined;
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
