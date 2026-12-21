import { APP_VERSION } from '../shared/version.ts';

export const CLI_VERSION = APP_VERSION;

export type CliCommand =
  | { readonly kind: 'help' }
  | { readonly kind: 'version' }
  | { readonly kind: 'auth-login'; readonly noBrowser: boolean; readonly readOnly?: boolean; readonly json: boolean }
  | { readonly kind: 'auth-status'; readonly readOnly?: boolean; readonly json: boolean }
  | { readonly kind: 'auth-logout'; readonly json: boolean }
  | {
      readonly kind: 'lists-list';
      readonly maxResults?: number;
      readonly pageToken?: string;
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | { readonly kind: 'lists-get'; readonly taskListId: string; readonly readOnly?: boolean; readonly json: boolean }
  | { readonly kind: 'lists-create'; readonly title: string; readonly readOnly?: boolean; readonly json: boolean }
  | {
      readonly kind: 'lists-update';
      readonly taskListId: string;
      readonly title: string;
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | { readonly kind: 'lists-delete'; readonly taskListId: string; readonly readOnly?: boolean; readonly json: boolean }
  | {
      readonly kind: 'tasks-list';
      readonly taskListId?: string;
      readonly allLists: boolean;
      readonly includeCompleted: boolean;
      readonly showDeleted: boolean;
      readonly showAssigned: boolean;
      readonly maxResults?: number;
      readonly pageToken?: string;
      readonly dueMin?: string;
      readonly dueMax?: string;
      readonly completedMin?: string;
      readonly completedMax?: string;
      readonly updatedMin?: string;
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: 'tasks-get';
      readonly taskId: string;
      readonly taskListId?: string;
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: 'tasks-search';
      readonly query: string;
      readonly taskListId?: string;
      readonly allLists: boolean;
      readonly includeCompleted: boolean;
      readonly maxResults?: number;
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: 'tasks-create';
      readonly title: string;
      readonly taskListId?: string;
      readonly notes?: string;
      readonly due?: string;
      readonly deadline?: string;
      readonly parent?: string;
      readonly previous?: string;
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: 'tasks-update';
      readonly taskId: string;
      readonly taskListId?: string;
      readonly title?: string;
      readonly notes?: string | null;
      readonly due?: string | null;
      readonly deadline?: string | null;
      readonly status?: 'needsAction' | 'completed';
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: 'tasks-move';
      readonly taskId: string;
      readonly taskListId?: string;
      readonly destinationTasklist?: string;
      readonly parent?: string;
      readonly previous?: string;
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: 'tasks-delete';
      readonly taskId: string;
      readonly taskListId?: string;
      readonly readOnly?: boolean;
      readonly json: boolean;
    }
  | { readonly kind: 'tasks-clear'; readonly taskListId?: string; readonly readOnly?: boolean; readonly json: boolean };

export type CliRunResult = {
  readonly exitCode: 0 | 1;
  readonly stdout: string;
  readonly stderr: string;
};
