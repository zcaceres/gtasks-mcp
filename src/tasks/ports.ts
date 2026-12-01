import type { GTasksApiError, Result, TaskId, TaskListId } from '../shared/types.ts';
import type {
  CreateTaskRequest,
  MoveTaskRequest,
  Task,
  TaskListFilterOptions,
  TaskPage,
  UpdateTaskRequest,
} from './nouns.ts';

export type ListTasksQuery = TaskListFilterOptions & {
  readonly taskListId: TaskListId;
  readonly pageToken?: string;
};

export type ListTasksPort = (query: ListTasksQuery) => Promise<Result<TaskPage, GTasksApiError>>;

export type GetTaskPort = (taskListId: TaskListId, taskId: TaskId) => Promise<Result<Task, GTasksApiError>>;

export type CreateTaskPort = (request: CreateTaskRequest) => Promise<Result<Task, GTasksApiError>>;

export type UpdateTaskPort = (request: UpdateTaskRequest) => Promise<Result<Task, GTasksApiError>>;

export type MoveTaskPort = (request: MoveTaskRequest) => Promise<Result<Task, GTasksApiError>>;

export type DeleteTaskPort = (taskListId: TaskListId, taskId: TaskId) => Promise<Result<void, GTasksApiError>>;

export type ClearTasksPort = (taskListId: TaskListId) => Promise<Result<void, GTasksApiError>>;
