import { z } from 'zod';
import { redactSecrets } from '../shared/redact.ts';
import { err, type GTasksApiError, ok, type Result, TaskId, TaskListId } from '../shared/types.ts';
import {
  type AllListsPosition,
  type ClearTasksRequest,
  type CreateTaskRequest,
  DEFAULT_TASKS_LIST_ID,
  DEFAULT_TASKS_MAX_RESULTS,
  type Deadline,
  type DeleteTaskRequest,
  type DueDate,
  type GetTaskRequest,
  type IndentPlan,
  type ListTasksRequest,
  MAX_CREATE_MANY_TASKS,
  MAX_TASK_NOTES_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  MAX_TASKS_RESULTS,
  type MoveTaskRequest,
  type OutlineItem,
  type SearchTasksRequest,
  type Task,
  type TaskError,
  type TaskStatus,
  type TaskTreeRequest,
  type UpdateTaskPatch,
  type UpdateTaskRequest,
} from './nouns.ts';
import { ALL_LISTS_PAGE_TOKEN_PREFIX, allListsFilterKey, subtasksOf } from './queries.ts';

/**
 * Why a trimmed id (task list, task, parent, previous, destination) is refused: blank, or a "." or ".." path
 * segment a URL would collapse (D18, D22, D44). Undefined when it is usable.
 */
const refuseId = (trimmed: string, field: string): TaskError | undefined => {
  if (trimmed.length === 0) return { code: 'invalid_request', message: `${field} must not be blank` };
  if (trimmed === '.' || trimmed === '..') {
    return { code: 'invalid_request', message: `${field} must not be "${trimmed}"` };
  }
  return undefined;
};

const ISO_DATE_PREFIX_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const RFC3339_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const isValidCalendarDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() + 1 === month && check.getUTCDate() === day;
};

const isValidTime = (hour: number, minute: number, second: number): boolean =>
  hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;

/** Parses calendar Due Date (YYYY-MM-DD or ISO 8601 prefix) without local-timezone drift (D10). */
export const parseDueDate = (raw: string): Result<DueDate, TaskError> => {
  const trimmed = raw.trim();
  const match = ISO_DATE_PREFIX_RE.exec(trimmed);
  if (!match) {
    return err({
      code: 'invalid_request',
      message: `Invalid due date "${raw}": expected YYYY-MM-DD or ISO 8601 date`,
    });
  }
  const yearStr = match[1];
  const monthStr = match[2];
  const dayStr = match[3];
  if (!yearStr || !monthStr || !dayStr) {
    return err({
      code: 'invalid_request',
      message: `Invalid due date "${raw}": expected YYYY-MM-DD or ISO 8601 date`,
    });
  }

  const year = Number.parseInt(yearStr, 10);
  const month = Number.parseInt(monthStr, 10);
  const day = Number.parseInt(dayStr, 10);
  if (!isValidCalendarDate(year, month, day)) {
    return err({
      code: 'invalid_request',
      message: `Invalid due date "${raw}": expected YYYY-MM-DD or ISO 8601 date`,
    });
  }

  if (match[4] !== undefined && match[5] !== undefined) {
    const hour = Number.parseInt(match[4], 10);
    const minute = Number.parseInt(match[5], 10);
    const second = match[6] !== undefined ? Number.parseInt(match[6], 10) : 0;
    if (!isValidTime(hour, minute, second)) {
      return err({
        code: 'invalid_request',
        message: `Invalid due date "${raw}": expected YYYY-MM-DD or ISO 8601 date`,
      });
    }
  }

  return ok(`${yearStr}-${monthStr}-${dayStr}T00:00:00.000Z`);
};

/** Undelete (D42): restore a deleted Task by patching `deleted: false`. */
export const validateUndeleteTaskRequest = (input: {
  readonly taskListId?: string;
  readonly taskId: string;
}): Result<UpdateTaskRequest, TaskError> => {
  const validated = validateGetTaskRequest(input);
  if (!validated.ok) return validated;
  return ok({ ...validated.value, patch: { deleted: false } });
};

/** Parses a Deadline (YYYY-MM-DD or ISO 8601 prefix) into a calendar date (D41). */
export const parseDeadline = (raw: string): Result<Deadline, TaskError> => {
  const parsed = parseDueDate(raw);
  if (!parsed.ok) {
    return err({ code: 'invalid_request', message: `Invalid deadline "${raw}": expected YYYY-MM-DD or ISO 8601 date` });
  }
  return ok(parsed.value.slice(0, 10));
};

const parseFilterTimestamp = (
  raw: string,
  field: string,
  dateOnlyBoundary: 'start' | 'end',
): Result<string, TaskError> => {
  const trimmed = raw.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly?.[1] && dateOnly[2] && dateOnly[3]) {
    const year = Number.parseInt(dateOnly[1], 10);
    const month = Number.parseInt(dateOnly[2], 10);
    const day = Number.parseInt(dateOnly[3], 10);
    if (!isValidCalendarDate(year, month, day)) {
      return err({
        code: 'invalid_request',
        message: `Invalid ${field} timestamp "${raw}": expected YYYY-MM-DD or RFC 3339 timestamp`,
      });
    }
    const suffix = dateOnlyBoundary === 'start' ? 'T00:00:00.000Z' : 'T23:59:59.999Z';
    return ok(`${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}${suffix}`);
  }

  const rfc = RFC3339_RE.exec(trimmed);
  if (rfc?.[1] && rfc[2] && rfc[3] && rfc[4] && rfc[5] && rfc[6]) {
    const year = Number.parseInt(rfc[1], 10);
    const month = Number.parseInt(rfc[2], 10);
    const day = Number.parseInt(rfc[3], 10);
    const hour = Number.parseInt(rfc[4], 10);
    const minute = Number.parseInt(rfc[5], 10);
    const second = Number.parseInt(rfc[6], 10);
    if (isValidCalendarDate(year, month, day) && isValidTime(hour, minute, second)) {
      return ok(trimmed);
    }
  }

  return err({
    code: 'invalid_request',
    message: `Invalid ${field} timestamp "${raw}": expected YYYY-MM-DD or RFC 3339 timestamp`,
  });
};

export const validateListTasksRequest = (input: {
  readonly taskListId?: string;
  readonly allLists?: boolean;
  readonly includeCompleted?: boolean;
  readonly showDeleted?: boolean;
  readonly showAssigned?: boolean;
  readonly maxResults?: number;
  readonly pageToken?: string;
  readonly dueMin?: string;
  readonly dueMax?: string;
  readonly completedMin?: string;
  readonly completedMax?: string;
  readonly updatedMin?: string;
}): Result<ListTasksRequest, TaskError> => {
  const allLists = input.allLists ?? false;
  if (allLists && input.taskListId !== undefined) {
    return err({ code: 'invalid_request', message: 'Cannot combine allLists with taskListId' });
  }
  const maxResults = input.maxResults ?? DEFAULT_TASKS_MAX_RESULTS;
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > MAX_TASKS_RESULTS) {
    return err({
      code: 'invalid_request',
      message: `maxResults must be an integer between 1 and ${MAX_TASKS_RESULTS}`,
    });
  }

  let taskListId: TaskListId = TaskListId(DEFAULT_TASKS_LIST_ID);
  if (input.taskListId !== undefined) {
    const trimmed = input.taskListId.trim();
    const trimmedRefused = refuseId(trimmed, 'taskListId');
    if (trimmedRefused !== undefined) return err(trimmedRefused);
    taskListId = TaskListId(trimmed);
  }

  let pageToken: string | undefined;
  if (input.pageToken !== undefined) {
    const trimmed = input.pageToken.trim();
    if (trimmed.length === 0) {
      return err({ code: 'invalid_request', message: 'pageToken must not be blank' });
    }
    pageToken = trimmed;
  }

  const dueMin = input.dueMin !== undefined ? parseFilterTimestamp(input.dueMin, 'dueMin', 'start') : undefined;
  if (dueMin && !dueMin.ok) return dueMin;

  const dueMax = input.dueMax !== undefined ? parseFilterTimestamp(input.dueMax, 'dueMax', 'end') : undefined;
  if (dueMax && !dueMax.ok) return dueMax;

  const completedMin =
    input.completedMin !== undefined ? parseFilterTimestamp(input.completedMin, 'completedMin', 'start') : undefined;
  if (completedMin && !completedMin.ok) return completedMin;

  const completedMax =
    input.completedMax !== undefined ? parseFilterTimestamp(input.completedMax, 'completedMax', 'end') : undefined;
  if (completedMax && !completedMax.ok) return completedMax;

  const updatedMin =
    input.updatedMin !== undefined ? parseFilterTimestamp(input.updatedMin, 'updatedMin', 'start') : undefined;
  if (updatedMin && !updatedMin.ok) return updatedMin;

  const includeCompleted = input.includeCompleted ?? false;
  const filters = {
    maxResults,
    showCompleted: includeCompleted,
    showHidden: includeCompleted,
    showDeleted: input.showDeleted ?? false,
    showAssigned: input.showAssigned ?? false,
    ...(dueMin?.ok ? { dueMin: dueMin.value } : {}),
    ...(dueMax?.ok ? { dueMax: dueMax.value } : {}),
    ...(completedMin?.ok ? { completedMin: completedMin.value } : {}),
    ...(completedMax?.ok ? { completedMax: completedMax.value } : {}),
    ...(updatedMin?.ok ? { updatedMin: updatedMin.value } : {}),
  };

  if (allLists) {
    const filterKey = allListsFilterKey(filters);
    if (pageToken === undefined) return ok({ kind: 'all-lists', ...filters });
    const resume = parseAllListsPageToken(pageToken, filterKey);
    if (!resume.ok) return resume;
    return ok({ kind: 'all-lists', ...filters, resume: resume.value });
  }
  if (pageToken?.startsWith(ALL_LISTS_PAGE_TOKEN_PREFIX) === true) {
    return err({
      code: 'invalid_request',
      message: 'This pageToken is from an allLists=true read: pass allLists=true',
    });
  }

  return ok({
    kind: 'single-list',
    taskListId,
    ...filters,
    ...(pageToken !== undefined ? { pageToken } : {}),
  });
};

const allListsTokenSchema = z.object({ l: z.string().min(1), t: z.string().min(1).optional(), f: z.string() });

/** Reads back a page token from an all-lists read (D61), refusing one from another read or with other filters. */
const parseAllListsPageToken = (token: string, filterKey: string): Result<AllListsPosition, TaskError> => {
  const refused = (message: string): Result<AllListsPosition, TaskError> => err({ code: 'invalid_request', message });
  if (!token.startsWith(ALL_LISTS_PAGE_TOKEN_PREFIX)) {
    return refused('This pageToken is not from an allLists=true read: drop allLists, or start again without pageToken');
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(token.slice(ALL_LISTS_PAGE_TOKEN_PREFIX.length), 'base64url').toString('utf8'));
  } catch {
    return refused('pageToken is not valid');
  }
  const parsed = allListsTokenSchema.safeParse(decoded);
  if (!parsed.success) return refused('pageToken is not valid');
  if (parsed.data.f !== filterKey) {
    return refused('pageToken was made with other filters: send the same filters as the first page');
  }
  const idRefused = refuseId(parsed.data.l, 'taskListId');
  if (idRefused !== undefined) return refused('pageToken is not valid');
  return ok({
    taskListId: TaskListId(parsed.data.l),
    ...(parsed.data.t !== undefined ? { pageToken: parsed.data.t } : {}),
  });
};

export const validateGetTaskRequest = (input: {
  readonly taskListId?: string;
  readonly taskId: string;
}): Result<GetTaskRequest, TaskError> => {
  const listRaw = input.taskListId ?? DEFAULT_TASKS_LIST_ID;
  const listTrimmed = listRaw.trim();
  const listTrimmedRefused = refuseId(listTrimmed, 'taskListId');
  if (listTrimmedRefused !== undefined) return err(listTrimmedRefused);
  const taskTrimmed = input.taskId.trim();
  const taskTrimmedRefused = refuseId(taskTrimmed, 'taskId');
  if (taskTrimmedRefused !== undefined) return err(taskTrimmedRefused);
  return ok({ taskListId: TaskListId(listTrimmed), taskId: TaskId(taskTrimmed) });
};

export const validateSearchTasksRequest = (input: {
  readonly query: string;
  readonly taskListId?: string;
  readonly allLists?: boolean;
  readonly includeCompleted?: boolean;
  readonly maxResults?: number;
}): Result<SearchTasksRequest, TaskError> => {
  const query = input.query.trim();
  if (query.length === 0) {
    return err({ code: 'invalid_request', message: 'Search query must not be blank' });
  }

  const allLists = input.allLists ?? false;
  if (allLists && input.taskListId !== undefined) {
    return err({ code: 'invalid_request', message: 'Cannot combine allLists with taskListId' });
  }

  const maxResults = input.maxResults ?? DEFAULT_TASKS_MAX_RESULTS;
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > MAX_TASKS_RESULTS) {
    return err({
      code: 'invalid_request',
      message: `maxResults must be an integer between 1 and ${MAX_TASKS_RESULTS}`,
    });
  }

  const includeCompleted = input.includeCompleted ?? false;
  if (allLists) {
    return ok({ kind: 'all-lists', query, includeCompleted, maxResults });
  }

  const listRaw = input.taskListId ?? DEFAULT_TASKS_LIST_ID;
  const listTrimmed = listRaw.trim();
  const listTrimmedRefused = refuseId(listTrimmed, 'taskListId');
  if (listTrimmedRefused !== undefined) return err(listTrimmedRefused);

  return ok({
    kind: 'single-list',
    taskListId: TaskListId(listTrimmed),
    query,
    includeCompleted,
    maxResults,
  });
};

export const validateClearTasksRequest = (input: {
  readonly taskListId?: string;
}): Result<ClearTasksRequest, TaskError> => {
  const listRaw = input.taskListId ?? DEFAULT_TASKS_LIST_ID;
  const listTrimmed = listRaw.trim();
  const listTrimmedRefused = refuseId(listTrimmed, 'taskListId');
  if (listTrimmedRefused !== undefined) return err(listTrimmedRefused);
  return ok({ taskListId: TaskListId(listTrimmed) });
};

export const validateCreateTaskRequest = (input: {
  readonly taskListId?: string;
  readonly title: string;
  readonly notes?: string;
  readonly due?: string;
  readonly deadline?: string;
  readonly parent?: string;
  readonly previous?: string;
}): Result<CreateTaskRequest, TaskError> => {
  const listTrimmed = (input.taskListId ?? DEFAULT_TASKS_LIST_ID).trim();
  const listTrimmedRefused = refuseId(listTrimmed, 'taskListId');
  if (listTrimmedRefused !== undefined) return err(listTrimmedRefused);

  const title = input.title.trim();
  if (title.length === 0) {
    return err({ code: 'invalid_request', message: 'Task title must not be empty' });
  }
  if (title.length > MAX_TASK_TITLE_LENGTH) {
    return err({
      code: 'invalid_request',
      message: `Task title must be at most ${MAX_TASK_TITLE_LENGTH} characters`,
    });
  }

  if (input.notes !== undefined && input.notes.length > MAX_TASK_NOTES_LENGTH) {
    return err({
      code: 'invalid_request',
      message: `Task notes must be at most ${MAX_TASK_NOTES_LENGTH} characters`,
    });
  }

  let due: string | undefined;
  if (input.due !== undefined) {
    const parsedDue = parseDueDate(input.due);
    if (!parsedDue.ok) return parsedDue;
    due = parsedDue.value;
  }

  let deadline: Deadline | undefined;
  if (input.deadline !== undefined) {
    const parsed = parseDeadline(input.deadline);
    if (!parsed.ok) return parsed;
    deadline = parsed.value;
  }

  let parent: TaskId | undefined;
  if (input.parent !== undefined) {
    const trimmed = input.parent.trim();
    const trimmedRefused = refuseId(trimmed, 'parent');
    if (trimmedRefused !== undefined) return err(trimmedRefused);
    parent = TaskId(trimmed);
  }

  let previous: TaskId | undefined;
  if (input.previous !== undefined) {
    const trimmed = input.previous.trim();
    const trimmedRefused = refuseId(trimmed, 'previous');
    if (trimmedRefused !== undefined) return err(trimmedRefused);
    previous = TaskId(trimmed);
  }

  return ok({
    taskListId: TaskListId(listTrimmed),
    title,
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(due !== undefined ? { due } : {}),
    ...(deadline !== undefined ? { deadline } : {}),
    ...(parent !== undefined ? { parent } : {}),
    ...(previous !== undefined ? { previous } : {}),
  });
};

export const validateUpdateTaskRequest = (input: {
  readonly taskListId?: string;
  readonly taskId: string;
  readonly title?: string;
  readonly notes?: string | null;
  readonly due?: string | null;
  readonly deadline?: string | null;
  readonly status?: TaskStatus;
}): Result<UpdateTaskRequest, TaskError> => {
  const listTrimmed = (input.taskListId ?? DEFAULT_TASKS_LIST_ID).trim();
  const listTrimmedRefused = refuseId(listTrimmed, 'taskListId');
  if (listTrimmedRefused !== undefined) return err(listTrimmedRefused);

  const taskTrimmed = input.taskId.trim();
  const taskTrimmedRefused = refuseId(taskTrimmed, 'taskId');
  if (taskTrimmedRefused !== undefined) return err(taskTrimmedRefused);

  if (
    input.title === undefined &&
    input.notes === undefined &&
    input.due === undefined &&
    input.deadline === undefined &&
    input.status === undefined
  ) {
    return err({
      code: 'invalid_request',
      message: 'At least one field (title, notes, due, deadline, or status) must be provided to update a task',
    });
  }

  let title: string | undefined;
  if (input.title !== undefined) {
    const trimmed = input.title.trim();
    if (trimmed.length === 0) {
      return err({ code: 'invalid_request', message: 'Task title must not be empty' });
    }
    if (trimmed.length > MAX_TASK_TITLE_LENGTH) {
      return err({
        code: 'invalid_request',
        message: `Task title must be at most ${MAX_TASK_TITLE_LENGTH} characters`,
      });
    }
    title = trimmed;
  }

  let notes: string | null | undefined;
  if (input.notes !== undefined) {
    if (input.notes === null || input.notes === '') {
      notes = null;
    } else if (input.notes.length > MAX_TASK_NOTES_LENGTH) {
      return err({
        code: 'invalid_request',
        message: `Task notes must be at most ${MAX_TASK_NOTES_LENGTH} characters`,
      });
    } else {
      notes = input.notes;
    }
  }

  let due: string | null | undefined;
  if (input.due !== undefined) {
    if (input.due === null || input.due === '') {
      due = null;
    } else {
      const parsedDue = parseDueDate(input.due);
      if (!parsedDue.ok) return parsedDue;
      due = parsedDue.value;
    }
  }

  let deadline: Deadline | null | undefined;
  if (input.deadline !== undefined) {
    if (input.deadline === null || input.deadline === '') {
      deadline = null;
    } else {
      const parsed = parseDeadline(input.deadline);
      if (!parsed.ok) return parsed;
      deadline = parsed.value;
    }
  }

  const patch: UpdateTaskPatch = {
    ...(title !== undefined ? { title } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(due !== undefined ? { due } : {}),
    ...(deadline !== undefined ? { deadline } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.status === 'needsAction' ? { completed: null } : {}),
  };

  return ok({
    taskListId: TaskListId(listTrimmed),
    taskId: TaskId(taskTrimmed),
    patch,
  });
};

export const validateMoveTaskRequest = (input: {
  readonly taskListId?: string;
  readonly taskId: string;
  readonly destinationTasklist?: string;
  readonly parent?: string;
  readonly previous?: string;
}): Result<MoveTaskRequest, TaskError> => {
  const listTrimmed = (input.taskListId ?? DEFAULT_TASKS_LIST_ID).trim();
  const listTrimmedRefused = refuseId(listTrimmed, 'taskListId');
  if (listTrimmedRefused !== undefined) return err(listTrimmedRefused);

  const taskTrimmed = input.taskId.trim();
  const taskTrimmedRefused = refuseId(taskTrimmed, 'taskId');
  if (taskTrimmedRefused !== undefined) return err(taskTrimmedRefused);

  let destinationTasklist: TaskListId | undefined;
  if (input.destinationTasklist !== undefined) {
    const trimmed = input.destinationTasklist.trim();
    const trimmedRefused = refuseId(trimmed, 'destinationTasklist');
    if (trimmedRefused !== undefined) return err(trimmedRefused);
    destinationTasklist = TaskListId(trimmed);
  }

  let parent: TaskId | undefined;
  if (input.parent !== undefined) {
    const trimmed = input.parent.trim();
    const trimmedRefused = refuseId(trimmed, 'parent');
    if (trimmedRefused !== undefined) return err(trimmedRefused);
    if (trimmed === taskTrimmed) {
      return err({ code: 'invalid_request', message: 'Cannot move a task under itself as parent' });
    }
    parent = TaskId(trimmed);
  }

  let previous: TaskId | undefined;
  if (input.previous !== undefined) {
    const trimmed = input.previous.trim();
    const trimmedRefused = refuseId(trimmed, 'previous');
    if (trimmedRefused !== undefined) return err(trimmedRefused);
    previous = TaskId(trimmed);
  }

  return ok({
    taskListId: TaskListId(listTrimmed),
    taskId: TaskId(taskTrimmed),
    ...(destinationTasklist !== undefined ? { destinationTasklist } : {}),
    ...(parent !== undefined ? { parent } : {}),
    ...(previous !== undefined ? { previous } : {}),
  });
};

export const validateDeleteTaskRequest = (input: {
  readonly taskListId?: string;
  readonly taskId: string;
}): Result<DeleteTaskRequest, TaskError> => {
  const listTrimmed = (input.taskListId ?? DEFAULT_TASKS_LIST_ID).trim();
  const listTrimmedRefused = refuseId(listTrimmed, 'taskListId');
  if (listTrimmedRefused !== undefined) return err(listTrimmedRefused);
  const taskTrimmed = input.taskId.trim();
  const taskTrimmedRefused = refuseId(taskTrimmed, 'taskId');
  if (taskTrimmedRefused !== undefined) return err(taskTrimmedRefused);
  return ok({ taskListId: TaskListId(listTrimmed), taskId: TaskId(taskTrimmed) });
};

export const mapTaskApiError = (
  error: GTasksApiError,
  resourceId?: string,
  resourceKind: 'task' | 'task-list' = 'task',
): TaskError => {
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
    case 'deadline':
      return { code: 'timeout', message: error.message };
    case 'network':
    case 'parse':
      return {
        code: 'upstream_error',
        message: `Google Tasks API error: ${redactSecrets(error.message)}`,
      };
    case 'http': {
      if (error.status === 404) {
        const detail = redactSecrets(error.message).trim();
        if (detail.length > 0 && !/^(not found|http 404)$/i.test(detail)) {
          return { code: 'not_found', message: detail };
        }
        const label = resourceKind === 'task-list' ? 'Task list' : 'Task';
        return {
          code: 'not_found',
          message: resourceId ? `${label} not found: ${resourceId}` : `${label} not found`,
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

/** Validates a `tasks_tree` request: one Task List (default `@default`) or all of them (D36, D22). */
export const validateTaskTreeRequest = (input: {
  readonly taskListId?: string;
  readonly allLists?: boolean;
  readonly includeCompleted?: boolean;
}): Result<TaskTreeRequest, TaskError> => {
  const includeCompleted = input.includeCompleted ?? false;
  if (input.allLists === true) {
    if (input.taskListId !== undefined) {
      return err({ code: 'invalid_request', message: 'Cannot combine allLists with taskListId' });
    }
    return ok({ kind: 'all-lists', includeCompleted });
  }
  const listTrimmed = (input.taskListId ?? DEFAULT_TASKS_LIST_ID).trim();
  const listTrimmedRefused = refuseId(listTrimmed, 'taskListId');
  if (listTrimmedRefused !== undefined) return err(listTrimmedRefused);
  return ok({ kind: 'single-list', taskListId: TaskListId(listTrimmed), includeCompleted });
};

const findTask = (tasks: readonly Task[], taskId: TaskId): Result<Task, TaskError> => {
  const found = tasks.find((task) => task.id === taskId && task.deleted !== true);
  return found !== undefined ? ok(found) : err({ code: 'not_found', message: `Task not found: ${taskId}` });
};

/**
 * Plans `tasks_indent` (D37): a top-level task becomes the last subtask of the open top-level task above it. Refused
 * for a subtask, a task that has subtasks (Google Tasks nests one level), and the first open task.
 */
export const planIndent = (tasks: readonly Task[], taskId: TaskId): Result<IndentPlan, TaskError> => {
  const found = findTask(tasks, taskId);
  if (!found.ok) return found;
  const task = found.value;
  if (task.parent !== undefined) {
    return err({
      code: 'invalid_request',
      message: `Task ${taskId} is already a subtask; Google Tasks nests one level`,
    });
  }
  if (subtasksOf(tasks, taskId).length > 0) {
    return err({
      code: 'invalid_request',
      message: `Task ${taskId} has subtasks; Google Tasks nests one level, so it cannot become a subtask`,
    });
  }
  const openTopLevel = tasks
    .filter((t) => t.parent === undefined && t.deleted !== true && (t.status !== 'completed' || t.id === taskId))
    .sort((a, b) => ((a.position ?? '') < (b.position ?? '') ? -1 : (a.position ?? '') > (b.position ?? '') ? 1 : 0));
  const index = openTopLevel.findIndex((t) => t.id === taskId);
  const above = index > 0 ? openTopLevel[index - 1] : undefined;
  if (above === undefined) {
    return err({ code: 'invalid_request', message: `Task ${taskId} has no open task above it to nest under` });
  }
  const lastChild = subtasksOf(tasks, above.id).at(-1);
  return ok({ parent: above.id, ...(lastChild !== undefined ? { previous: lastChild.id } : {}) });
};

/** Plans `tasks_outdent` (D37): a subtask becomes a top-level task right after its former parent. */
export const planOutdent = (
  tasks: readonly Task[],
  taskId: TaskId,
): Result<{ readonly previous: TaskId }, TaskError> => {
  const found = findTask(tasks, taskId);
  if (!found.ok) return found;
  if (found.value.parent === undefined) {
    return err({ code: 'invalid_request', message: `Task ${taskId} is not a subtask` });
  }
  return ok({ previous: found.value.parent });
};

/** Plans `tasks_move_tree` (D38): only a top-level task moves with its subtasks, which are returned in order. */
export const planMoveTree = (tasks: readonly Task[], taskId: TaskId): Result<readonly Task[], TaskError> => {
  const found = findTask(tasks, taskId);
  if (!found.ok) return found;
  if (found.value.parent !== undefined) {
    return err({ code: 'invalid_request', message: `Task ${taskId} is a subtask; use tasks_move to move it alone` });
  }
  return ok(subtasksOf(tasks, taskId));
};

/**
 * Plans `tasks_complete_tree` (D39): the open subtasks in order, then the task itself if open. Refused when
 * everything is already completed.
 */
export const planCompleteTree = (tasks: readonly Task[], taskId: TaskId): Result<readonly Task[], TaskError> => {
  const found = findTask(tasks, taskId);
  if (!found.ok) return found;
  const open = [...subtasksOf(tasks, taskId), found.value].filter((t) => t.status !== 'completed');
  if (open.length === 0) {
    return err({ code: 'invalid_request', message: `Task ${taskId} and its subtasks are already completed` });
  }
  return ok(open);
};

const BULLET_RE = /^(?:[-*•]\s+|\[[ xX]?\]\s+)/;

/**
 * Parses a `tasks_create_many` outline (D40): one task title per line, an indented line is a subtask of the
 * top-level line above it, a leading "- ", "* " or "[ ] " is dropped, and blank lines are skipped.
 */
export const parseTaskOutline = (outline: string): Result<readonly OutlineItem[], TaskError> => {
  const items: { title: string; subtasks: string[] }[] = [];
  let count = 0;
  const lines = outline.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (line.trim().length === 0) continue;
    const indented = /^\s/.test(line);
    const title = line.trim().replace(BULLET_RE, '').trim();
    const where = `line ${index + 1}`;
    if (title.length === 0) return err({ code: 'invalid_request', message: `Outline ${where} has no title` });
    if (title.length > MAX_TASK_TITLE_LENGTH) {
      return err({
        code: 'invalid_request',
        message: `Outline ${where}: task title must be at most ${MAX_TASK_TITLE_LENGTH} characters`,
      });
    }
    count += 1;
    if (count > MAX_CREATE_MANY_TASKS) {
      return err({
        code: 'invalid_request',
        message: `Outline has more than ${MAX_CREATE_MANY_TASKS} tasks; split it into several calls`,
      });
    }
    if (indented) {
      const parent = items.at(-1);
      if (parent === undefined) {
        return err({ code: 'invalid_request', message: `Outline ${where} is indented but has no task above it` });
      }
      parent.subtasks.push(title);
    } else {
      items.push({ title, subtasks: [] });
    }
  }
  if (items.length === 0) return err({ code: 'invalid_request', message: 'Outline has no tasks' });
  return ok(items);
};
