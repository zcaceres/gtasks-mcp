import { z } from 'zod';
import { mapGTasksApiError } from '../shared/gtasks-error.ts';
import { refuseIdSegment } from '../shared/ids.ts';
import { err, type GTasksApiError, ok, type Result, TaskId, TaskListId } from '../shared/types.ts';
import { parseDeadline, parseDueDate, parseFilterTimestamp } from './_dates.ts';
import {
  type AllListsPosition,
  type ClearTasksRequest,
  type CreateTaskRequest,
  DEFAULT_TASKS_LIST_ID,
  DEFAULT_TASKS_MAX_RESULTS,
  type Deadline,
  type DeleteTaskRequest,
  type GetTaskRequest,
  type ListTasksRequest,
  MAX_TASK_NOTES_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  MAX_TASKS_RESULTS,
  type MoveTaskRequest,
  type SearchTasksRequest,
  type TaskError,
  type TaskStatus,
  type TaskTreeRequest,
  type UpdateTaskPatch,
  type UpdateTaskRequest,
} from './nouns.ts';
import { ALL_LISTS_PAGE_TOKEN_PREFIX, allListsFilterKey } from './queries.ts';

export { parseDeadline, parseDueDate } from './_dates.ts';
export { parseTaskOutline, planCompleteTree, planMoveTree } from './_planning.ts';

const parseTaskListId = (raw: string | undefined, field = 'taskListId'): Result<TaskListId, TaskError> => {
  const trimmed = (raw ?? DEFAULT_TASKS_LIST_ID).trim();
  const refused = refuseIdSegment(trimmed, field);
  if (refused !== undefined) return err(refused);
  return ok(TaskListId(trimmed));
};

const parseTaskId = (raw: string, field = 'taskId'): Result<TaskId, TaskError> => {
  const trimmed = raw.trim();
  const refused = refuseIdSegment(trimmed, field);
  if (refused !== undefined) return err(refused);
  return ok(TaskId(trimmed));
};

const parseOptionalTaskId = (raw: string | undefined, field: string): Result<TaskId | undefined, TaskError> =>
  raw === undefined ? ok(undefined) : parseTaskId(raw, field);

const parseMaxResults = (raw: number | undefined): Result<number, TaskError> => {
  const maxResults = raw ?? DEFAULT_TASKS_MAX_RESULTS;
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > MAX_TASKS_RESULTS) {
    return err({
      code: 'invalid_request',
      message: `maxResults must be an integer between 1 and ${MAX_TASKS_RESULTS}`,
    });
  }
  return ok(maxResults);
};

const parseTaskTitle = (raw: string): Result<string, TaskError> => {
  const title = raw.trim();
  if (title.length === 0) {
    return err({ code: 'invalid_request', message: 'Task title must not be empty' });
  }
  if (title.length > MAX_TASK_TITLE_LENGTH) {
    return err({
      code: 'invalid_request',
      message: `Task title must be at most ${MAX_TASK_TITLE_LENGTH} characters`,
    });
  }
  return ok(title);
};

const validateTaskNotesLength = (notes: string): Result<string, TaskError> => {
  if (notes.length > MAX_TASK_NOTES_LENGTH) {
    return err({
      code: 'invalid_request',
      message: `Task notes must be at most ${MAX_TASK_NOTES_LENGTH} characters`,
    });
  }
  return ok(notes);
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
  const maxResultsRes = parseMaxResults(input.maxResults);
  if (!maxResultsRes.ok) return maxResultsRes;

  const taskListIdRes = parseTaskListId(input.taskListId);
  if (!taskListIdRes.ok) return taskListIdRes;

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
    maxResults: maxResultsRes.value,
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
    taskListId: taskListIdRes.value,
    ...filters,
    ...(pageToken !== undefined ? { pageToken } : {}),
  });
};

const allListsTokenSchema = z.object({ l: z.string().min(1), t: z.string().min(1).optional(), f: z.string() });

/** Reads back a page token from an all-lists read (D35), refusing one from another read or with other filters. */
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
  if (parsed.data.l !== parsed.data.l.trim() || refuseIdSegment(parsed.data.l.trim(), 'taskListId') !== undefined) {
    return refused('pageToken is not valid');
  }
  return ok({
    taskListId: TaskListId(parsed.data.l),
    ...(parsed.data.t !== undefined ? { pageToken: parsed.data.t } : {}),
  });
};

export const validateGetTaskRequest = (input: {
  readonly taskListId?: string;
  readonly taskId: string;
}): Result<GetTaskRequest, TaskError> => {
  const listRes = parseTaskListId(input.taskListId);
  if (!listRes.ok) return listRes;
  const taskRes = parseTaskId(input.taskId);
  if (!taskRes.ok) return taskRes;
  return ok({ taskListId: listRes.value, taskId: taskRes.value });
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

  const maxResultsRes = parseMaxResults(input.maxResults);
  if (!maxResultsRes.ok) return maxResultsRes;

  const includeCompleted = input.includeCompleted ?? false;
  if (allLists) {
    return ok({ kind: 'all-lists', query, includeCompleted, maxResults: maxResultsRes.value });
  }

  const listRes = parseTaskListId(input.taskListId);
  if (!listRes.ok) return listRes;

  return ok({
    kind: 'single-list',
    taskListId: listRes.value,
    query,
    includeCompleted,
    maxResults: maxResultsRes.value,
  });
};

export const validateClearTasksRequest = (input: {
  readonly taskListId?: string;
}): Result<ClearTasksRequest, TaskError> => {
  const listRes = parseTaskListId(input.taskListId);
  if (!listRes.ok) return listRes;
  return ok({ taskListId: listRes.value });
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
  const listRes = parseTaskListId(input.taskListId);
  if (!listRes.ok) return listRes;

  const titleRes = parseTaskTitle(input.title);
  if (!titleRes.ok) return titleRes;

  if (input.notes !== undefined) {
    const notesRes = validateTaskNotesLength(input.notes);
    if (!notesRes.ok) return notesRes;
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

  const parentRes = parseOptionalTaskId(input.parent, 'parent');
  if (!parentRes.ok) return parentRes;

  const previousRes = parseOptionalTaskId(input.previous, 'previous');
  if (!previousRes.ok) return previousRes;

  return ok({
    taskListId: listRes.value,
    title: titleRes.value,
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(due !== undefined ? { due } : {}),
    ...(deadline !== undefined ? { deadline } : {}),
    ...(parentRes.value !== undefined ? { parent: parentRes.value } : {}),
    ...(previousRes.value !== undefined ? { previous: previousRes.value } : {}),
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
  const ids = validateGetTaskRequest(input);
  if (!ids.ok) return ids;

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
    const titleRes = parseTaskTitle(input.title);
    if (!titleRes.ok) return titleRes;
    title = titleRes.value;
  }

  let notes: string | null | undefined;
  if (input.notes !== undefined) {
    if (input.notes === null || input.notes === '') {
      notes = null;
    } else {
      const notesRes = validateTaskNotesLength(input.notes);
      if (!notesRes.ok) return notesRes;
      notes = notesRes.value;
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
    taskListId: ids.value.taskListId,
    taskId: ids.value.taskId,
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
  const ids = validateGetTaskRequest(input);
  if (!ids.ok) return ids;

  let destinationTasklist: TaskListId | undefined;
  if (input.destinationTasklist !== undefined) {
    const destRes = parseTaskListId(input.destinationTasklist, 'destinationTasklist');
    if (!destRes.ok) return destRes;
    destinationTasklist = destRes.value;
  }

  const parentRes = parseOptionalTaskId(input.parent, 'parent');
  if (!parentRes.ok) return parentRes;
  if (parentRes.value === ids.value.taskId) {
    return err({ code: 'invalid_request', message: 'Cannot move a task under itself as parent' });
  }

  const previousRes = parseOptionalTaskId(input.previous, 'previous');
  if (!previousRes.ok) return previousRes;

  return ok({
    taskListId: ids.value.taskListId,
    taskId: ids.value.taskId,
    ...(destinationTasklist !== undefined ? { destinationTasklist } : {}),
    ...(parentRes.value !== undefined ? { parent: parentRes.value } : {}),
    ...(previousRes.value !== undefined ? { previous: previousRes.value } : {}),
  });
};

export const validateDeleteTaskRequest = (input: {
  readonly taskListId?: string;
  readonly taskId: string;
}): Result<DeleteTaskRequest, TaskError> => validateGetTaskRequest(input);

export const mapTaskApiError = (
  error: GTasksApiError,
  resourceId?: string,
  resourceKind: 'task' | 'task-list' = 'task',
): TaskError =>
  mapGTasksApiError(error, {
    resourceLabel: resourceKind === 'task-list' ? 'Task list' : 'Task',
    ...(resourceId !== undefined ? { resourceId } : {}),
  });

/** Validates a `tasks_tree` request: one Task List (default `@default`) or all of them (D39, D22). */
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
  const listRes = parseTaskListId(input.taskListId);
  if (!listRes.ok) return listRes;
  return ok({ kind: 'single-list', taskListId: listRes.value, includeCompleted });
};
