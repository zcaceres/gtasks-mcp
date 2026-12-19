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
  TaskPage,
  TaskStatus,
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

type MutableTaskList = {
  id: TaskListId;
  title: string;
  updated: string;
};

type MutableTask = {
  id: TaskId;
  taskListId: TaskListId;
  title: string;
  notes?: string;
  status: TaskStatus;
  due?: string;
  deadline?: string;
  completed?: string;
  parent?: TaskId;
  position: string;
  hidden?: boolean;
  deleted?: boolean;
  webViewLink?: string;
  assignmentInfo?: AssignmentInfo;
  updated: string;
};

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
  /** From now on every tasks.list page is empty yet names a next page, as a misbehaving server might (D20, D36). */
  readonly endlessEmptyPages: () => void;
};

const defaultListFixtures = (): MutableTaskList[] => [
  { id: TaskListId('list_default'), title: 'My Tasks', updated: '2026-01-05T08:00:00.000Z' },
  { id: TaskListId('list_work'), title: 'Work', updated: '2026-01-05T08:15:00.000Z' },
  { id: TaskListId('list_groceries'), title: 'Groceries', updated: '2026-01-05T08:30:00.000Z' },
];

const defaultTaskFixtures = (): MutableTask[] => [
  {
    id: TaskId('task_1'),
    taskListId: TaskListId('list_default'),
    title: 'Buy milk',
    notes: 'Whole milk',
    status: 'needsAction',
    due: '2026-01-10T00:00:00.000Z',
    position: '00000000000000000001',
    webViewLink: 'https://tasks.google.com/task/task_1',
    updated: '2026-01-05T08:05:00.000Z',
  },
  {
    id: TaskId('task_2'),
    taskListId: TaskListId('list_default'),
    title: 'Pay rent',
    status: 'completed',
    completed: '2026-01-04T15:00:00.000Z',
    hidden: true,
    position: '00000000000000000002',
    updated: '2026-01-04T15:00:00.000Z',
  },
  {
    id: TaskId('task_3'),
    taskListId: TaskListId('list_default'),
    title: 'Check pantry',
    status: 'needsAction',
    parent: TaskId('task_1'),
    position: '00000000000000000001',
    updated: '2026-01-05T08:06:00.000Z',
  },
  {
    id: TaskId('task_4'),
    taskListId: TaskListId('list_default'),
    title: 'Review Q1 doc',
    status: 'needsAction',
    position: '00000000000000000003',
    webViewLink: 'https://docs.google.com/document/d/doc_1',
    assignmentInfo: {
      surfaceType: 'DOCUMENT',
      linkToTask: 'https://docs.google.com/document/d/doc_1',
      driveResourceInfo: { driveFileId: 'doc_1', resourceKey: 'rk_1' },
    },
    updated: '2026-01-05T08:07:00.000Z',
  },
  {
    id: TaskId('task_w1'),
    taskListId: TaskListId('list_work'),
    title: 'Ship v2 release',
    notes: 'Coordinate milk-run smoke check',
    status: 'needsAction',
    due: '2026-01-15T00:00:00.000Z',
    position: '00000000000000000001',
    webViewLink: 'https://tasks.google.com/task/task_w1',
    updated: '2026-01-05T08:20:00.000Z',
  },
  {
    id: TaskId('task_g1'),
    taskListId: TaskListId('list_groceries'),
    title: 'Oat milk',
    status: 'needsAction',
    position: '00000000000000000001',
    updated: '2026-01-05T08:35:00.000Z',
  },
];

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

  const resolveList = (id: TaskListId): MutableTaskList | undefined => {
    if (id === '@default') {
      return lists.find((item) => item.id === 'list_default') ?? lists[0];
    }
    return lists.find((item) => item.id === id);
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
    listTaskLists: async (request: ListTaskListsRequest): Promise<Result<TaskListPage, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);

      const offsetRes = parseOffset(request.pageToken);
      if (!offsetRes.ok) return offsetRes;
      const offset = offsetRes.value;

      const slice = lists.slice(offset, offset + request.maxResults).map(toTaskList);
      const nextOffset = offset + request.maxResults;
      const nextPageToken = nextOffset < lists.length ? `page_${nextOffset}` : undefined;
      return ok({
        items: slice,
        ...(nextPageToken !== undefined ? { nextPageToken } : {}),
      });
    },

    getTaskList: async (taskListId: TaskListId): Promise<Result<TaskList, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const found = resolveList(taskListId);
      if (!found) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${taskListId}` });
      }
      return ok(toTaskList(found));
    },

    createTaskList: async (request: CreateTaskListRequest): Promise<Result<TaskList, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const created: MutableTaskList = {
        id: TaskListId(`list_${nextListSeq++}`),
        title: request.title,
        updated: now().toISOString(),
      };
      lists.push(created);
      return ok(toTaskList(created));
    },

    updateTaskList: async (request: UpdateTaskListRequest): Promise<Result<TaskList, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const found = resolveList(request.taskListId);
      if (!found) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${request.taskListId}` });
      }
      found.title = request.title;
      found.updated = now().toISOString();
      return ok(toTaskList(found));
    },

    deleteTaskList: async (taskListId: TaskListId): Promise<Result<void, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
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
    },

    listTasks: async (query: ListTasksQuery): Promise<Result<TaskPage, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);

      const list = resolveList(query.taskListId);
      if (!list) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${query.taskListId}` });
      }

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

      const slice = filtered.slice(offset, offset + query.maxResults).map(toTask);
      const nextOffset = offset + query.maxResults;
      const nextPageToken = nextOffset < filtered.length ? `page_${nextOffset}` : undefined;
      return ok({
        items: slice,
        ...(nextPageToken !== undefined ? { nextPageToken } : {}),
      });
    },

    getTask: async (taskListId: TaskListId, taskId: TaskId): Promise<Result<Task, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const list = resolveList(taskListId);
      if (!list) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${taskListId}` });
      }
      const found = tasks.find((t) => t.taskListId === list.id && t.id === taskId && !t.deleted);
      if (!found) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${taskId}` });
      }
      return ok(toTask(found));
    },

    createTask: async (request: CreateTaskRequest): Promise<Result<Task, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const list = resolveList(request.taskListId);
      if (!list) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${request.taskListId}` });
      }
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
    },

    updateTask: async (request: UpdateTaskRequest): Promise<Result<Task, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const list = resolveList(request.taskListId);
      if (!list) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${request.taskListId}` });
      }
      const restoring = request.patch.deleted === false;
      const found = tasks.find((t) => t.taskListId === list.id && t.id === request.taskId && (restoring || !t.deleted));
      if (!found) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${request.taskId}` });
      }
      if (restoring) delete found.deleted;
      const { patch } = request;
      if (patch.title !== undefined) {
        found.title = patch.title;
      }
      if (patch.notes !== undefined) {
        if (patch.notes === null) {
          delete found.notes;
        } else {
          found.notes = patch.notes;
        }
      }
      if (patch.due !== undefined) {
        if (patch.due === null) {
          delete found.due;
        } else {
          found.due = patch.due;
        }
      }
      if (patch.status !== undefined) {
        found.status = patch.status;
        if (patch.status === 'completed' && found.completed === undefined) {
          found.completed = now().toISOString();
        }
      }
      if (patch.deadline !== undefined) {
        if (patch.deadline === null) {
          delete found.deadline;
        } else {
          found.deadline = patch.deadline;
        }
      }
      if (patch.completed === null) {
        delete found.completed;
      }
      found.updated = now().toISOString();
      return ok(toTask(found));
    },

    moveTask: async (request: MoveTaskRequest): Promise<Result<Task, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const sourceList = resolveList(request.taskListId);
      if (!sourceList) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${request.taskListId}` });
      }
      const idx = tasks.findIndex((t) => t.taskListId === sourceList.id && t.id === request.taskId && !t.deleted);
      if (idx === -1) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${request.taskId}` });
      }
      const found = tasks[idx];
      if (!found) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${request.taskId}` });
      }
      const destList =
        request.destinationTasklist !== undefined ? resolveList(request.destinationTasklist) : sourceList;
      if (!destList) {
        return err({
          kind: 'http',
          status: 404,
          message: `Task list not found: ${request.destinationTasklist ?? request.taskListId}`,
        });
      }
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
    },

    deleteTask: async (taskListId: TaskListId, taskId: TaskId): Promise<Result<void, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const list = resolveList(taskListId);
      if (!list) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${taskListId}` });
      }
      const exists = tasks.some((t) => t.taskListId === list.id && t.id === taskId && !t.deleted);
      if (!exists) {
        return err({ kind: 'http', status: 404, message: `Task not found: ${taskId}` });
      }
      // Google keeps a deleted Task (with its subtasks) flagged `deleted` until it is purged (D42).
      for (const t of tasks) {
        if (t.taskListId === list.id && (t.id === taskId || t.parent === taskId)) t.deleted = true;
      }
      return ok(undefined);
    },

    clearTasks: async (taskListId: TaskListId): Promise<Result<void, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);
      const list = resolveList(taskListId);
      if (!list) {
        return err({ kind: 'http', status: 404, message: `Task list not found: ${taskListId}` });
      }
      for (const task of tasks) {
        if (task.taskListId === list.id && task.status === 'completed') {
          task.hidden = true;
        }
      }
      return ok(undefined);
    },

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
