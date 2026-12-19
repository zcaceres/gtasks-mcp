import type { TaskListId } from '../shared/types.ts';

export const DEFAULT_TASK_LIST_ID = '@default' as const;
export const DEFAULT_MAX_RESULTS = 20;
export const MAX_TASK_LIST_RESULTS = 100;
export const MAX_TASK_LIST_TITLE_LENGTH = 1024;
/** How many titles a not-found task list title error lists (D35). */
export const MAX_LISTED_TITLES = 20;

export type TaskList = {
  readonly id: TaskListId;
  readonly title: string;
  readonly updated?: string;
  readonly selfLink?: string;
  readonly etag?: string;
};

export type TaskListPage = {
  readonly items: readonly TaskList[];
  readonly nextPageToken?: string;
};

export type ListTaskListsRequest = {
  readonly maxResults: number;
  readonly pageToken?: string;
};

export type GetTaskListRequest = {
  readonly taskListId: TaskListId;
};

export type CreateTaskListRequest = {
  readonly title: string;
};

export type UpdateTaskListRequest = {
  readonly taskListId: TaskListId;
  readonly title: string;
};

export type DeleteTaskListRequest = {
  readonly taskListId: TaskListId;
};

export type TaskListErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'timeout'
  | 'upstream_error';

export type TaskListError = {
  readonly code: TaskListErrorCode;
  readonly message: string;
};
