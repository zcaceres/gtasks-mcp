import type { TaskId, TaskListId } from '../shared/types.ts';

export const DEFAULT_TASKS_LIST_ID = '@default' as const;
export const DEFAULT_TASKS_MAX_RESULTS = 20;
export const MAX_TASKS_RESULTS = 100;
export const MAX_SEARCH_SCAN_PAGES = 20;
export const MAX_TASK_TITLE_LENGTH = 1024;
export const MAX_TASK_NOTES_LENGTH = 8192;

export type TaskStatus = 'needsAction' | 'completed';

/** Normalized RFC 3339 calendar-date midnight UTC Due Date (`YYYY-MM-DDT00:00:00.000Z`, D10). */
export type DueDate = string;

/** A Task's Deadline: a calendar date `YYYY-MM-DD`, distinct from its Due Date (D41). */
export type Deadline = string;

export type AssignmentInfo = {
  readonly surfaceType?: string;
  readonly linkToTask?: string;
  readonly driveResourceInfo?: {
    readonly driveFileId?: string;
    readonly resourceKey?: string;
  };
  readonly spaceInfo?: {
    readonly space?: string;
  };
};

export type TaskLink = {
  readonly type?: string;
  readonly description?: string;
  readonly link?: string;
};

export type Task = {
  readonly id: TaskId;
  readonly taskListId: TaskListId;
  readonly title: string;
  readonly notes?: string;
  readonly status: TaskStatus;
  readonly due?: DueDate;
  readonly deadline?: Deadline;
  readonly completed?: string;
  readonly parent?: TaskId;
  readonly position?: string;
  readonly hidden?: boolean;
  readonly deleted?: boolean;
  readonly links?: readonly TaskLink[];
  readonly webViewLink?: string;
  readonly assignmentInfo?: AssignmentInfo;
  readonly updated?: string;
  readonly etag?: string;
};

export type TaskPage = {
  readonly items: readonly Task[];
  readonly nextPageToken?: string;
};

export type TaskListFilterOptions = {
  readonly maxResults: number;
  readonly showCompleted: boolean;
  readonly showHidden: boolean;
  readonly showDeleted: boolean;
  readonly showAssigned: boolean;
  readonly dueMin?: string;
  readonly dueMax?: string;
  readonly completedMin?: string;
  readonly completedMax?: string;
  readonly updatedMin?: string;
};

export type ListTasksRequest =
  | (TaskListFilterOptions & {
      readonly kind: 'single-list';
      readonly taskListId: TaskListId;
      readonly pageToken?: string;
    })
  | (TaskListFilterOptions & {
      readonly kind: 'all-lists';
      /** Where an earlier page stopped (D61): the Task List to go on in, and its own page token there. */
      readonly resume?: AllListsPosition;
    });

/** A place in an all-lists read (D61): a Task List, and how far into it, or its start when no pageToken. */
export type AllListsPosition = {
  readonly taskListId: TaskListId;
  readonly pageToken?: string;
};

export type GetTaskRequest = {
  readonly taskListId: TaskListId;
  readonly taskId: TaskId;
};

export type SearchTasksRequest =
  | {
      readonly kind: 'single-list';
      readonly taskListId: TaskListId;
      readonly query: string;
      readonly includeCompleted: boolean;
      readonly maxResults: number;
    }
  | {
      readonly kind: 'all-lists';
      readonly query: string;
      readonly includeCompleted: boolean;
      readonly maxResults: number;
    };

export type TaskSearchResult = {
  readonly query: string;
  readonly items: readonly Task[];
  /** Why the search stopped before reading every task (D20, D61); absent when it read them all. */
  readonly truncated?: SearchStop;
};

/** What stopped a search early (D61): the per-list scan cap, or maxResults matches found with tasks left unread. */
export type SearchStop = 'scan-cap' | 'max-results';

export type ClearTasksRequest = {
  readonly taskListId: TaskListId;
};

export type CreateTaskRequest = {
  readonly taskListId: TaskListId;
  readonly title: string;
  readonly notes?: string;
  readonly due?: DueDate;
  readonly deadline?: Deadline;
  readonly parent?: TaskId;
  readonly previous?: TaskId;
};

export type UpdateTaskPatch = {
  readonly title?: string;
  readonly notes?: string | null;
  readonly due?: DueDate | null;
  readonly deadline?: Deadline | null;
  /** `false` restores a deleted Task (D42). */
  readonly deleted?: false;
  readonly status?: TaskStatus;
  readonly completed?: null;
};

export type UpdateTaskRequest = {
  readonly taskListId: TaskListId;
  readonly taskId: TaskId;
  readonly patch: UpdateTaskPatch;
};

export type MoveTaskRequest = {
  readonly taskListId: TaskListId;
  readonly taskId: TaskId;
  readonly destinationTasklist?: TaskListId;
  readonly parent?: TaskId;
  readonly previous?: TaskId;
};

export type DeleteTaskRequest = {
  readonly taskListId: TaskListId;
  readonly taskId: TaskId;
};

export type TaskErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'timeout'
  | 'upstream_error';

export type TaskError = {
  readonly code: TaskErrorCode;
  readonly message: string;
};

/** Most tasks `tasks_tree` reads from one Task List: MAX_SEARCH_SCAN_PAGES pages of 100 (D36). */
export const MAX_TASK_TREE_TASKS = MAX_SEARCH_SCAN_PAGES * MAX_TASKS_RESULTS;

/** One Task in a Task Tree, with its subtasks in position order (D36). */
export type TaskTreeNode = {
  readonly task: Task;
  readonly subtasks: readonly TaskTreeNode[];
};

export type TaskTreeRequest =
  | { readonly kind: 'single-list'; readonly taskListId: TaskListId; readonly includeCompleted: boolean }
  | { readonly kind: 'all-lists'; readonly includeCompleted: boolean };

/** Most tasks one `tasks_create_many` call creates, subtasks included (D40). */
export const MAX_CREATE_MANY_TASKS = 50;

/** Where `tasks_indent` puts a task: under the top-level task above it, after that task's last subtask (D37). */
export type IndentPlan = { readonly parent: TaskId; readonly previous?: TaskId };

/** One top-level task of a `tasks_create_many` outline, with its subtasks' titles in order (D40). */
export type OutlineItem = { readonly title: string; readonly subtasks: readonly string[] };
