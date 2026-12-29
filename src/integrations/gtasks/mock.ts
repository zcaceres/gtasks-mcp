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
import { defaultListFixtures, defaultTaskFixtures, type MutableTask, type MutableTaskList } from './fixtures.ts';

export type GTasksMock = {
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
  readonly failNext: (error: GTasksApiError) => void;
  readonly clearLists: () => void;
  /** From now on every tasks.list page is empty yet names a next page, as a misbehaving server might (D20, D39). */
  readonly endlessEmptyPages: () => void;
};

const toTaskList = (entry: MutableTaskList): TaskList => ({
  id: entry.id,
  title: entry.title,
  updated: entry.updated,
});

const toTask = (entry: MutableTask): Task => ({
  id: entry.id,
  taskListId: entry.taskListId,
  title: entry.title,
  status: entry.status,
  position: entry.position,
  updated: entry.updated,
  ...(entry.notes !== undefined ? { notes: entry.notes } : {}),
  ...(entry.due !== undefined ? { due: entry.due } : {}),
  ...(entry.deadline !== undefined ? { deadline: entry.deadline } : {}),
  ...(entry.completed !== undefined ? { completed: entry.completed } : {}),
  ...(entry.parent !== undefined ? { parent: entry.parent } : {}),
  ...(entry.hidden !== undefined ? { hidden: entry.hidden } : {}),
  ...(entry.deleted !== undefined ? { deleted: entry.deleted } : {}),
  ...(entry.webViewLink !== undefined ? { webViewLink: entry.webViewLink } : {}),
  ...(entry.assignmentInfo !== undefined ? { assignmentInfo: entry.assignmentInfo } : {}),
});

const applyNullableField = (
  target: MutableTask,
  key: 'notes' | 'due' | 'deadline',
  value: string | null | undefined,
): void => {
  if (value === undefined) return;
  if (value === null) {
    delete target[key];
  } else {
    target[key] = value;
  }
};

const paginateSlice = <T, R>(
  items: readonly T[],
  offset: number,
  maxResults: number,
  map: (item: T) => R,
): { readonly items: readonly R[]; readonly nextPageToken?: string } => {
  const slice = items.slice(offset, offset + maxResults).map(map);
  const nextOffset = offset + maxResults;
  const nextPageToken = nextOffset < items.length ? `page_${nextOffset}` : undefined;
  return {
    items: slice,
    ...(nextPageToken !== undefined ? { nextPageToken } : {}),
  };
};

export const createGTasksMock = (now: () => Date = () => new Date('2026-01-05T09:00:00.000Z')): GTasksMock => {
  let lists: MutableTaskList[] = defaultListFixtures();
  let tasks: MutableTask[] = defaultTaskFixtures();
  let nextListSeq = 4;
  let nextTaskSeq = 5;
  let nextError: GTasksApiError | undefined;
  let emptyPagesForever = false;

  const consumeError = (): GTasksApiError | undefined => {
    const failure = nextError;
    nextError = undefined;
    return failure;
  };

  const withInjectedError =
    <A extends unknown[], T>(
      fn: (...args: A) => Result<T, GTasksApiError>,
    ): ((...args: A) => Promise<Result<T, GTasksApiError>>) =>
    async (...args: A): Promise<Result<T, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      return fn(...args);
    };

  const requireList = (id: TaskListId): Result<MutableTaskList, GTasksApiError> => {
    const found =
      id === '@default'
        ? (lists.find((item) => item.id === 'list_default') ?? lists[0])
        : lists.find((i) => i.id === id);
    if (!found) {
      return err({ kind: 'http', status: 404, message: `Task list not found: ${id}` });
    }
    return ok(found);
  };

  const parseOffset = (pageToken: string | undefined): Result<number, GTasksApiError> => {
    if (pageToken === undefined) return ok(0);
    const match = /^page_(\d+)$/.exec(pageToken);
    const parsed = match?.[1] ? Number.parseInt(match[1], 10) : Number.NaN;
    if (!Number.isInteger(parsed) || parsed < 0) {
      return err({ kind: 'http', status: 400, message: `Invalid pageToken: ${pageToken}` });
    }
    return ok(parsed);
  };

  return {
    listTaskLists: withInjectedError((request: ListTaskListsRequest): Result<TaskListPage, GTasksApiError> => {
      const offsetRes = parseOffset(request.pageToken);
      if (!offsetRes.ok) return offsetRes;
      return ok(paginateSlice(lists, offsetRes.value, request.maxResults, toTaskList));
    }),

    getTaskList: withInjectedError((taskListId: TaskListId): Result<TaskList, GTasksApiError> => {
      const found = requireList(taskListId);
      if (!found.ok) return found;
      return ok(toTaskList(found.value));
    }),

    createTaskList: withInjectedError((request: CreateTaskListRequest): Result<TaskList, GTasksApiError> => {
      const created: MutableTaskList = {
        id: TaskListId(`list_${nextListSeq++}`),
        title: request.title,
        updated: now().toISOString(),
      };
      lists.push(created);
      return ok(toTaskList(created));
    }),

    updateTaskList: withInjectedError((request: UpdateTaskListRequest): Result<TaskList, GTasksApiError> => {
      const found = requireList(request.taskListId);
      if (!found.ok) return found;
      found.value.title = request.title;
      found.value.updated = now().toISOString();
      return ok(toTaskList(found.value));
    }),

    deleteTaskList: withInjectedError((taskListId: TaskListId): Result<void, GTasksApiError> => {
      if (taskListId === '@default' || taskListId === 'list_default') {
        return err({ kind: 'http', status: 400, message: 'Cannot delete default task list' });
      }
      const index = lists.findIndex((item) => item.id === taskListId);
      if (index === -1) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${taskListId}` });
      }
      lists.splice(index, 1);
      tasks = tasks.filter((task) => task.taskListId !== taskListId);
      return ok(undefined);
    }),

    listTasks: withInjectedError((query: ListTasksQuery): Result<TaskPage, GTasksApiError> => {
      const listRes = requireList(query.taskListId);
      if (!listRes.ok) return listRes;
      const list = listRes.value;

      const offsetRes = parseOffset(query.pageToken);
      if (!offsetRes.ok) return offsetRes;
      const offset = offsetRes.value;
      if (emptyPagesForever) return ok({ items: [], nextPageToken: `page_${offset + query.maxResults}` });

      const filtered = tasks.filter((t) => {
        if (t.taskListId !== list.id) return false;
        if (t.deleted && !query.showDeleted) return false;
        if (t.status === 'completed' && !query.showCompleted) return false;
        if (t.hidden && !query.showHidden) return false;
        if (t.assignmentInfo !== undefined && !query.showAssigned) return false;
        if (query.dueMin !== undefined && (t.due === undefined || t.due < query.dueMin)) return false;
        if (query.dueMax !== undefined && (t.due === undefined || t.due > query.dueMax)) return false;
        if (query.completedMin !== undefined && (t.completed === undefined || t.completed < query.completedMin)) {
          return false;
        }
        if (query.completedMax !== undefined && (t.completed === undefined || t.completed > query.completedMax)) {
          return false;
        }
        if (query.updatedMin !== undefined && t.updated < query.updatedMin) return false;
        return true;
      });

      return ok(paginateSlice(filtered, offset, query.maxResults, toTask));
    }),

    getTask: withInjectedError((taskListId: TaskListId, taskId: TaskId): Result<Task, GTasksApiError> => {
      const listRes = requireList(taskListId);
      if (!listRes.ok) return listRes;
      const found = tasks.find((t) => t.taskListId === listRes.value.id && t.id === taskId && !t.deleted);
      if (!found) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${taskId}` });
      }
      return ok(toTask(found));
    }),

    createTask: withInjectedError((request: CreateTaskRequest): Result<Task, GTasksApiError> => {
      const listRes = requireList(request.taskListId);
      if (!listRes.ok) return listRes;
      const list = listRes.value;
      if (request.parent !== undefined) {
        const parentTask = tasks.find((t) => t.taskListId === list.id && t.id === request.parent && !t.deleted);
        if (!parentTask) {
          return err({ kind: 'http', status: 404, message: `Parent task not found: ${request.parent}` });
        }
      }
      const seq = nextTaskSeq++;
      const id = TaskId(`task_${seq}`);
      const created: MutableTask = {
        id,
        taskListId: list.id,
        title: request.title,
        status: 'needsAction',
        position: String(seq).padStart(20, '0'),
        webViewLink: `https://tasks.google.com/task/${id}`,
        updated: now().toISOString(),
        ...(request.notes !== undefined ? { notes: request.notes } : {}),
        ...(request.due !== undefined ? { due: request.due } : {}),
        ...(request.deadline !== undefined ? { deadline: request.deadline } : {}),
        ...(request.parent !== undefined ? { parent: request.parent } : {}),
      };
      if (request.previous !== undefined) {
        const prevIdx = tasks.findIndex((t) => t.taskListId === list.id && t.id === request.previous && !t.deleted);
        if (prevIdx !== -1) {
          tasks.splice(prevIdx + 1, 0, created);
        } else {
          tasks.push(created);
        }
      } else {
        tasks.push(created);
      }
      return ok(toTask(created));
    }),

    updateTask: withInjectedError((request: UpdateTaskRequest): Result<Task, GTasksApiError> => {
      const listRes = requireList(request.taskListId);
      if (!listRes.ok) return listRes;
      const restoring = request.patch.deleted === false;
      const found = tasks.find(
        (t) => t.taskListId === listRes.value.id && t.id === request.taskId && (restoring || !t.deleted),
      );
      if (!found) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${request.taskId}` });
      }
      if (restoring) delete found.deleted;
      const { patch } = request;
      if (patch.title !== undefined) found.title = patch.title;
      applyNullableField(found, 'notes', patch.notes);
      applyNullableField(found, 'due', patch.due);
      if (patch.status !== undefined) {
        found.status = patch.status;
        if (patch.status === 'completed' && found.completed === undefined) {
          found.completed = now().toISOString();
        }
      }
      applyNullableField(found, 'deadline', patch.deadline);
      if (patch.completed === null) delete found.completed;
      found.updated = now().toISOString();
      return ok(toTask(found));
    }),

    moveTask: withInjectedError((request: MoveTaskRequest): Result<Task, GTasksApiError> => {
      const sourceListRes = requireList(request.taskListId);
      if (!sourceListRes.ok) return sourceListRes;
      const sourceList = sourceListRes.value;
      const idx = tasks.findIndex((t) => t.taskListId === sourceList.id && t.id === request.taskId && !t.deleted);
      const found = idx !== -1 ? tasks[idx] : undefined;
      if (!found) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${request.taskId}` });
      }
      const destListRes =
        request.destinationTasklist !== undefined ? requireList(request.destinationTasklist) : ok(sourceList);
      if (!destListRes.ok) return destListRes;
      const destList = destListRes.value;
      if (request.parent !== undefined) {
        const parentTask = tasks.find((t) => t.taskListId === destList.id && t.id === request.parent && !t.deleted);
        if (!parentTask) {
          return err({ kind: 'http', status: 404, message: `Parent task not found: ${request.parent}` });
        }
        found.parent = request.parent;
      } else {
        delete found.parent;
      }

      found.taskListId = destList.id;
      found.updated = now().toISOString();

      tasks.splice(idx, 1);
      if (request.previous !== undefined) {
        const prevIdx = tasks.findIndex((t) => t.taskListId === destList.id && t.id === request.previous && !t.deleted);
        if (prevIdx !== -1) {
          tasks.splice(prevIdx + 1, 0, found);
        } else {
          tasks.unshift(found);
        }
      } else {
        tasks.unshift(found);
      }

      return ok(toTask(found));
    }),

    deleteTask: withInjectedError((taskListId: TaskListId, taskId: TaskId): Result<void, GTasksApiError> => {
      const listRes = requireList(taskListId);
      if (!listRes.ok) return listRes;
      const exists = tasks.some((t) => t.taskListId === listRes.value.id && t.id === taskId && !t.deleted);
      if (!exists) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${taskId}` });
      }
      // Google keeps a deleted Task (with its subtasks) flagged `deleted` until it is purged (D42).
      for (const t of tasks) {
        if (t.taskListId === listRes.value.id && (t.id === taskId || t.parent === taskId)) t.deleted = true;
      }
      return ok(undefined);
    }),

    clearTasks: withInjectedError((taskListId: TaskListId): Result<void, GTasksApiError> => {
      const listRes = requireList(taskListId);
      if (!listRes.ok) return listRes;
      for (const task of tasks) {
        if (task.taskListId === listRes.value.id && task.status === 'completed') {
          task.hidden = true;
        }
      }
      return ok(undefined);
    }),

    failNext: (error: GTasksApiError): void => {
      nextError = error;
    },

    clearLists: (): void => {
      lists = [];
      tasks = [];
    },

    endlessEmptyPages: (): void => {
      emptyPagesForever = true;
    },
  };
};
