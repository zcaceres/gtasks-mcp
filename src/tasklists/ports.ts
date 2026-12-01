import type { GTasksApiError, Result, TaskListId } from '../shared/types.ts';
import type {
  CreateTaskListRequest,
  ListTaskListsRequest,
  TaskList,
  TaskListPage,
  UpdateTaskListRequest,
} from './nouns.ts';

export type ListTaskListsPort = (request: ListTaskListsRequest) => Promise<Result<TaskListPage, GTasksApiError>>;

export type GetTaskListPort = (taskListId: TaskListId) => Promise<Result<TaskList, GTasksApiError>>;

export type CreateTaskListPort = (request: CreateTaskListRequest) => Promise<Result<TaskList, GTasksApiError>>;

export type UpdateTaskListPort = (request: UpdateTaskListRequest) => Promise<Result<TaskList, GTasksApiError>>;

export type DeleteTaskListPort = (taskListId: TaskListId) => Promise<Result<void, GTasksApiError>>;
