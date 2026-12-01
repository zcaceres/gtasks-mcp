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

type MutableTaskList = {
  id: TaskListId;
  title: string;
  updated: string;
};

export type GTasksMock = {
  readonly listTaskLists: ListTaskListsPort;
  readonly getTaskList: GetTaskListPort;
  readonly createTaskList: CreateTaskListPort;
  readonly updateTaskList: UpdateTaskListPort;
  readonly deleteTaskList: DeleteTaskListPort;
  readonly failNext: (error: GTasksApiError) => void;
  readonly clearLists: () => void;
};

const defaultFixtures = (): MutableTaskList[] => [
  { id: TaskListId('list_default'), title: 'My Tasks', updated: '2026-01-05T08:00:00.000Z' },
  { id: TaskListId('list_work'), title: 'Work', updated: '2026-01-05T08:15:00.000Z' },
  { id: TaskListId('list_groceries'), title: 'Groceries', updated: '2026-01-05T08:30:00.000Z' },
];

const toTaskList = (entry: MutableTaskList): TaskList => ({
  id: entry.id,
  title: entry.title,
  updated: entry.updated,
});

export const createGTasksMock = (now: () => Date = () => new Date('2026-01-05T09:00:00.000Z')): GTasksMock => {
  let lists: MutableTaskList[] = defaultFixtures();
  let nextListSeq = 4;
  let nextError: GTasksApiError | undefined;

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

  return {
    listTaskLists: async (request: ListTaskListsRequest): Promise<Result<TaskListPage, GTasksApiError>> => {
      const injected = consumeError();
      if (injected) return err(injected);

      let offset = 0;
      if (request.pageToken !== undefined) {
        const match = /^page_(\d+)$/.exec(request.pageToken);
        const parsed = match?.[1] ? Number.parseInt(match[1], 10) : Number.NaN;
        if (!Number.isInteger(parsed) || parsed < 0) {
          return err({ kind: 'http', status: 400, message: `Invalid pageToken: ${request.pageToken}` });
        }
        offset = parsed;
      }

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
      return ok(undefined);
    },

    failNext: (error: GTasksApiError): void => {
      nextError = error;
    },

    clearLists: (): void => {
      lists = [];
    },
  };
};
