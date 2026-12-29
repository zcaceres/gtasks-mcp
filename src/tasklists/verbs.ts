import { redactSecrets } from '../shared/redact.ts';
import { err, type GTasksApiError, ok, type Result, TaskListId } from '../shared/types.ts';
import {
  type CreateTaskListRequest,
  DEFAULT_MAX_RESULTS,
  DEFAULT_TASK_LIST_ID,
  type DeleteTaskListRequest,
  type GetTaskListRequest,
  type ListTaskListsRequest,
  MAX_LISTED_TITLES,
  MAX_TASK_LIST_RESULTS,
  MAX_TASK_LIST_TITLE_LENGTH,
  type TaskList,
  type TaskListError,
  type UpdateTaskListRequest,
} from './nouns.ts';

/**
 * Why a trimmed id (a task list) is refused: blank, or a "." or ".." path
 * segment a URL would collapse (D18, D34). Undefined when it is usable.
 */
const refuseId = (trimmed: string, field: string): TaskListError | undefined => {
  if (trimmed.length === 0) return { code: 'invalid_request', message: `${field} must not be blank` };
  if (trimmed === '.' || trimmed === '..') {
    return { code: 'invalid_request', message: `${field} must not be "${trimmed}"` };
  }
  return undefined;
};

export const validateListTaskListsRequest = (input: {
  readonly maxResults?: number;
  readonly pageToken?: string;
}): Result<ListTaskListsRequest, TaskListError> => {
  const maxResults = input.maxResults ?? DEFAULT_MAX_RESULTS;
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > MAX_TASK_LIST_RESULTS) {
    return err({
      code: 'invalid_request',
      message: `maxResults must be an integer between 1 and ${MAX_TASK_LIST_RESULTS}`,
    });
  }

  if (input.pageToken !== undefined) {
    const trimmed = input.pageToken.trim();
    if (trimmed.length === 0) {
      return err({ code: 'invalid_request', message: 'pageToken must not be blank' });
    }
    return ok({ maxResults, pageToken: trimmed });
  }

  return ok({ maxResults });
};

export const validateGetTaskListRequest = (input: {
  readonly taskListId: string;
}): Result<GetTaskListRequest, TaskListError> => {
  const trimmed = input.taskListId.trim();
  const trimmedRefused = refuseId(trimmed, 'taskListId');
  if (trimmedRefused !== undefined) return err(trimmedRefused);
  return ok({ taskListId: TaskListId(trimmed) });
};

const validateTaskListTitle = (raw: string): Result<string, TaskListError> => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return err({ code: 'invalid_request', message: 'Task list title must not be empty' });
  }
  if (trimmed.length > MAX_TASK_LIST_TITLE_LENGTH) {
    return err({
      code: 'invalid_request',
      message: `Task list title must be at most ${MAX_TASK_LIST_TITLE_LENGTH} characters`,
    });
  }
  return ok(trimmed);
};

export const validateCreateTaskListRequest = (input: {
  readonly title: string;
}): Result<CreateTaskListRequest, TaskListError> => {
  const title = validateTaskListTitle(input.title);
  if (!title.ok) return title;
  return ok({ title: title.value });
};

export const validateUpdateTaskListRequest = (input: {
  readonly taskListId: string;
  readonly title: string;
}): Result<UpdateTaskListRequest, TaskListError> => {
  const id = validateGetTaskListRequest({ taskListId: input.taskListId });
  if (!id.ok) return id;
  const title = validateTaskListTitle(input.title);
  if (!title.ok) return title;
  return ok({ taskListId: id.value.taskListId, title: title.value });
};

export const validateDeleteTaskListRequest = (input: {
  readonly taskListId: string;
}): Result<DeleteTaskListRequest, TaskListError> => {
  const id = validateGetTaskListRequest({ taskListId: input.taskListId });
  if (!id.ok) return id;
  if (id.value.taskListId === DEFAULT_TASK_LIST_ID) {
    return err({ code: 'invalid_request', message: 'Cannot delete the @default task list' });
  }
  return ok({ taskListId: id.value.taskListId });
};

export const mapTaskListApiError = (error: GTasksApiError, taskListId?: string): TaskListError => {
  switch (error.kind) {
    case 'auth':
      return {
        code: 'unauthorized',
        message: redactSecrets(error.message),
      };
    case 'timeout':
      return {
        code: 'timeout',
        message: 'Google Tasks API request timed out after 30s',
      };
    case 'time_limit':
      return { code: 'timeout', message: error.message };
    case 'network':
    case 'parse':
      return {
        code: 'upstream_error',
        message: `Google Tasks API error: ${redactSecrets(error.message)}`,
      };
    case 'http': {
      if (error.status === 404) {
        return {
          code: 'not_found',
          message: taskListId ? `Task list not found: ${taskListId}` : 'Task list not found',
        };
      }
      if (error.status === 401) {
        return {
          code: 'unauthorized',
          message: 'Unauthorized: Google Tasks API rejected credentials. Run `gtasks auth login` to re-authenticate.',
        };
      }
      if (error.status === 403) {
        return {
          code: 'forbidden',
          message: 'Forbidden: insufficient Google Tasks API permissions',
        };
      }
      if (error.status === 429) {
        return {
          code: 'rate_limited',
          message: 'Rate limited by Google Tasks API: try again later',
        };
      }
      if (error.status === 400) {
        return {
          code: 'invalid_request',
          message: `Google Tasks API rejected request: ${redactSecrets(error.message)}`,
        };
      }
      return {
        code: 'upstream_error',
        message: `Google Tasks API error: ${redactSecrets(error.message)}`,
      };
    }
    default:
      return error satisfies never;
  }
};

const normalizeTitle = (title: string): string => title.trim().normalize('NFC').toLowerCase();

/**
 * Resolves a Task List title to its id (D38): one exact match after trimming and ignoring case. An ambiguous title
 * names every match with its id; an unknown one lists the available titles. Partial matches never count.
 */
export const resolveTaskListTitle = (
  lists: readonly Pick<TaskList, 'id' | 'title'>[],
  title: string,
): Result<TaskListId, TaskListError> => {
  const wanted = normalizeTitle(title);
  if (wanted.length === 0) {
    return err({ code: 'invalid_request', message: 'taskListTitle must not be blank' });
  }
  const matches = lists.filter((list) => normalizeTitle(list.title) === wanted);
  const [only] = matches;
  if (matches.length === 1 && only !== undefined) return ok(only.id);
  const shown = title.trim();
  if (matches.length > 1) {
    const named = matches.map((list) => `"${list.title}" (id: ${list.id})`).join(', ');
    return err({
      code: 'invalid_request',
      message: `Task list title "${shown}" matches ${matches.length} task lists: ${named}. Pass taskListId instead.`,
    });
  }
  const available = lists.slice(0, MAX_LISTED_TITLES).map((list) => `"${list.title}"`);
  const more = lists.length > MAX_LISTED_TITLES ? `, and ${lists.length - MAX_LISTED_TITLES} more` : '';
  return err({
    code: 'not_found',
    message: `No task list titled "${shown}". Available: ${available.join(', ')}${more}.`,
  });
};
