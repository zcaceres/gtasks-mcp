import { CLI_VERSION, type CliRunResult } from '../cli/nouns.ts';
import { formatCliHelp, formatJsonOutput } from '../cli/queries.ts';
import { parseCliArgs } from '../cli/verbs.ts';
import type { AuthRuntime } from '../integrations/oauth/runtime.ts';
import { err, ok, type Result, type TaskListId } from '../shared/types.ts';
import { formatTaskListDetail, formatTaskListPage } from '../tasklists/queries.ts';
import {
  mapTaskListApiError,
  validateCreateTaskListRequest,
  validateDeleteTaskListRequest,
  validateGetTaskListRequest,
  validateListTaskListsRequest,
  validateUpdateTaskListRequest,
} from '../tasklists/verbs.ts';
import { MAX_SEARCH_SCAN_PAGES, type Task } from '../tasks/nouns.ts';
import { filterTasksByQuery, formatSearchResult, formatTaskDetail, formatTaskPage } from '../tasks/queries.ts';
import {
  mapTaskApiError,
  validateClearTasksRequest,
  validateCreateTaskRequest,
  validateDeleteTaskRequest,
  validateGetTaskRequest,
  validateListTasksRequest,
  validateMoveTaskRequest,
  validateSearchTasksRequest,
  validateUpdateTaskRequest,
} from '../tasks/verbs.ts';
import type { GTasksClientPorts } from './mcp-service.ts';

export type CliRunnerDeps = {
  readonly auth: Pick<AuthRuntime, 'getStatus' | 'getAccessMode' | 'login' | 'logout'>;
  readonly gtasks: GTasksClientPorts;
  readonly onAuthUrl?: (authUrl: string) => void;
};

const okOut = (stdout: string): CliRunResult => ({ exitCode: 0, stdout, stderr: '' });
const errOut = (stderr: string): CliRunResult => ({ exitCode: 1, stdout: '', stderr });

const CLI_MUTATING_OPS: Readonly<Partial<Record<string, string>>> = {
  'lists-create': 'tasklists_create',
  'lists-update': 'tasklists_update',
  'lists-delete': 'tasklists_delete',
  'tasks-create': 'tasks_create',
  'tasks-update': 'tasks_update',
  'tasks-move': 'tasks_move',
  'tasks-delete': 'tasks_delete',
  'tasks-clear': 'tasks_clear',
};

/**
 * App-level `gtasks` CLI executor linking `src/cli/`, `src/auth/`, `src/tasklists/`, and `src/tasks/`.
 * Shared by the DD harness (`run-cli`) and the real `src/cli.ts` binary.
 */
export const runCliCommand = async (argv: readonly string[], deps: CliRunnerDeps): Promise<CliRunResult> => {
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) return errOut(parsed.error);

  const cmd = parsed.value;
  const flagReadOnly = 'readOnly' in cmd && cmd.readOnly === true;
  const mutatingOp = CLI_MUTATING_OPS[cmd.kind];
  if (mutatingOp !== undefined) {
    const accessModeRes = await deps.auth.getAccessMode(flagReadOnly);
    if (!accessModeRes.ok) return errOut(accessModeRes.error.message);
    if (accessModeRes.value === 'read-only') {
      return errOut(`Read-only mode is active: mutating operation "${mutatingOp}" is refused.`);
    }
  } else if (cmd.kind.startsWith('lists-') || cmd.kind.startsWith('tasks-')) {
    const accessModeRes = await deps.auth.getAccessMode(flagReadOnly);
    if (!accessModeRes.ok) return errOut(accessModeRes.error.message);
  }
  const listAllTaskLists = async (): Promise<Result<readonly { readonly id: TaskListId }[], string>> => {
    const all: { readonly id: TaskListId }[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await deps.gtasks.listTaskLists({
        maxResults: 100,
        ...(pageToken !== undefined ? { pageToken } : {}),
      });
      if (!page.ok) return err(mapTaskListApiError(page.error).message);
      all.push(...page.value.items);
      if (page.value.nextPageToken === undefined) break;
      pageToken = page.value.nextPageToken;
    }
    return ok(all);
  };

  switch (cmd.kind) {
    case 'help':
      return okOut(formatCliHelp());
    case 'version':
      return okOut(`gtasks ${CLI_VERSION}`);

    case 'auth-status': {
      const statusRes = await deps.auth.getStatus(cmd.readOnly === true);
      if (!statusRes.ok) return errOut(statusRes.error.message);
      const status = statusRes.value;
      if (cmd.json) return okOut(formatJsonOutput(status));
      const lines = [
        `configured: ${status.configured}`,
        ...(status.configSource !== undefined ? [`configSource: ${status.configSource}`] : []),
        ...(status.configError !== undefined ? [`configError: ${status.configError}`] : []),
        `authenticated: ${status.authenticated}`,
        `credentialsPath: ${status.credentialsPath}`,
        ...(status.credentialsError !== undefined ? [`credentialsError: ${status.credentialsError}`] : []),
        `accessMode: ${status.accessMode}`,
        ...(status.expired !== undefined ? [`expired: ${status.expired}`] : []),
        ...(status.expiresAt !== undefined ? [`expiresAt: ${status.expiresAt}`] : []),
      ];
      return okOut(lines.join('\n'));
    }

    case 'auth-login': {
      const loggedIn = await deps.auth.login({
        noBrowser: cmd.noBrowser,
        ...(cmd.readOnly === true ? { readOnly: true } : {}),
        ...(deps.onAuthUrl !== undefined ? { onAuthUrl: deps.onAuthUrl } : {}),
      });
      if (!loggedIn.ok) return errOut(loggedIn.error.message);
      if (cmd.json) return okOut(formatJsonOutput(loggedIn.value));
      return okOut(
        `Authenticated (${loggedIn.value.scope}). Saved credentials to ${loggedIn.value.credentialsPath} (mode 0600).`,
      );
    }

    case 'auth-logout': {
      const loggedOut = await deps.auth.logout();
      if (!loggedOut.ok) return errOut(loggedOut.error.message);
      if (cmd.json) return okOut(formatJsonOutput(loggedOut.value));
      return okOut(
        `Logged out (revoked: ${loggedOut.value.revoked}, removed: ${loggedOut.value.removed}, path: ${loggedOut.value.credentialsPath}).`,
      );
    }

    case 'lists-list': {
      const validated = validateListTaskListsRequest({
        ...(cmd.maxResults !== undefined ? { maxResults: cmd.maxResults } : {}),
        ...(cmd.pageToken !== undefined ? { pageToken: cmd.pageToken } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const page = await deps.gtasks.listTaskLists(validated.value);
      if (!page.ok) return errOut(mapTaskListApiError(page.error).message);
      return okOut(cmd.json ? formatJsonOutput(page.value) : formatTaskListPage(page.value).join('\n'));
    }

    case 'lists-get': {
      const validated = validateGetTaskListRequest({ taskListId: cmd.taskListId });
      if (!validated.ok) return errOut(validated.error.message);
      const found = await deps.gtasks.getTaskList(validated.value.taskListId);
      if (!found.ok) return errOut(mapTaskListApiError(found.error, validated.value.taskListId).message);
      return okOut(cmd.json ? formatJsonOutput(found.value) : formatTaskListDetail(found.value).join('\n'));
    }

    case 'lists-create': {
      const validated = validateCreateTaskListRequest({ title: cmd.title });
      if (!validated.ok) return errOut(validated.error.message);
      const created = await deps.gtasks.createTaskList(validated.value);
      if (!created.ok) return errOut(mapTaskListApiError(created.error).message);
      return okOut(
        cmd.json ? formatJsonOutput(created.value) : `created ${created.value.title} (id: ${created.value.id})`,
      );
    }

    case 'lists-update': {
      const validated = validateUpdateTaskListRequest({ taskListId: cmd.taskListId, title: cmd.title });
      if (!validated.ok) return errOut(validated.error.message);
      const updated = await deps.gtasks.updateTaskList(validated.value);
      if (!updated.ok) return errOut(mapTaskListApiError(updated.error, validated.value.taskListId).message);
      return okOut(
        cmd.json ? formatJsonOutput(updated.value) : `updated ${updated.value.title} (id: ${updated.value.id})`,
      );
    }

    case 'lists-delete': {
      const validated = validateDeleteTaskListRequest({ taskListId: cmd.taskListId });
      if (!validated.ok) return errOut(validated.error.message);
      const deleted = await deps.gtasks.deleteTaskList(validated.value.taskListId);
      if (!deleted.ok) return errOut(mapTaskListApiError(deleted.error, validated.value.taskListId).message);
      return okOut(
        cmd.json
          ? formatJsonOutput({ deleted: true, taskListId: validated.value.taskListId })
          : `deleted ${validated.value.taskListId}`,
      );
    }

    case 'tasks-list': {
      const validated = validateListTasksRequest({
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
        ...(cmd.allLists ? { allLists: true } : {}),
        ...(cmd.includeCompleted ? { includeCompleted: true } : {}),
        ...(cmd.showDeleted ? { showDeleted: true } : {}),
        ...(cmd.showAssigned ? { showAssigned: true } : {}),
        ...(cmd.maxResults !== undefined ? { maxResults: cmd.maxResults } : {}),
        ...(cmd.pageToken !== undefined ? { pageToken: cmd.pageToken } : {}),
        ...(cmd.dueMin !== undefined ? { dueMin: cmd.dueMin } : {}),
        ...(cmd.dueMax !== undefined ? { dueMax: cmd.dueMax } : {}),
        ...(cmd.completedMin !== undefined ? { completedMin: cmd.completedMin } : {}),
        ...(cmd.completedMax !== undefined ? { completedMax: cmd.completedMax } : {}),
        ...(cmd.updatedMin !== undefined ? { updatedMin: cmd.updatedMin } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const req = validated.value;
      switch (req.kind) {
        case 'single-list': {
          const page = await deps.gtasks.listTasks(req);
          if (!page.ok) return errOut(mapTaskApiError(page.error, req.taskListId, 'task-list').message);
          return okOut(cmd.json ? formatJsonOutput(page.value) : formatTaskPage(page.value).join('\n'));
        }
        case 'all-lists': {
          const listsRes = await listAllTaskLists();
          if (!listsRes.ok) return errOut(listsRes.error);
          const combined: Task[] = [];
          for (const list of listsRes.value) {
            const remaining = req.maxResults - combined.length;
            if (remaining <= 0) break;
            const page = await deps.gtasks.listTasks({
              ...req,
              taskListId: list.id,
              maxResults: remaining,
            });
            if (!page.ok) return errOut(mapTaskApiError(page.error, list.id, 'task-list').message);
            combined.push(...page.value.items);
          }
          const resultPage = { items: combined };
          return okOut(
            cmd.json ? formatJsonOutput(resultPage) : formatTaskPage(resultPage, { includeListId: true }).join('\n'),
          );
        }
        default:
          return req satisfies never;
      }
    }

    case 'tasks-get': {
      const validated = validateGetTaskRequest({
        taskId: cmd.taskId,
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const found = await deps.gtasks.getTask(validated.value.taskListId, validated.value.taskId);
      if (!found.ok) return errOut(mapTaskApiError(found.error, validated.value.taskId).message);
      return okOut(cmd.json ? formatJsonOutput(found.value) : formatTaskDetail(found.value).join('\n'));
    }

    case 'tasks-search': {
      const validated = validateSearchTasksRequest({
        query: cmd.query,
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
        ...(cmd.allLists ? { allLists: true } : {}),
        ...(cmd.includeCompleted ? { includeCompleted: true } : {}),
        ...(cmd.maxResults !== undefined ? { maxResults: cmd.maxResults } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const req = validated.value;

      const collectInList = async (
        listId: TaskListId,
        remaining: number,
      ): Promise<Result<{ readonly items: readonly Task[]; readonly truncated: boolean }, string>> => {
        const matched: Task[] = [];
        let pageToken: string | undefined;
        let truncated = false;
        for (let pageIdx = 0; pageIdx < MAX_SEARCH_SCAN_PAGES; pageIdx++) {
          const page = await deps.gtasks.listTasks({
            taskListId: listId,
            maxResults: 100,
            showCompleted: req.includeCompleted,
            showHidden: req.includeCompleted,
            showDeleted: false,
            showAssigned: false,
            ...(pageToken !== undefined ? { pageToken } : {}),
          });
          if (!page.ok) return err(mapTaskApiError(page.error, listId, 'task-list').message);
          matched.push(...filterTasksByQuery(page.value.items, req.query, remaining - matched.length));
          if (matched.length >= remaining || page.value.nextPageToken === undefined) break;
          if (pageIdx === MAX_SEARCH_SCAN_PAGES - 1) {
            truncated = true;
            break;
          }
          pageToken = page.value.nextPageToken;
        }
        return ok({ items: matched, truncated });
      };

      switch (req.kind) {
        case 'single-list': {
          const matched = await collectInList(req.taskListId, req.maxResults);
          if (!matched.ok) return errOut(matched.error);
          const searchResult = {
            query: req.query,
            items: matched.value.items,
            ...(matched.value.truncated ? { truncated: true } : {}),
          };
          return okOut(cmd.json ? formatJsonOutput(searchResult) : formatSearchResult(searchResult).join('\n'));
        }
        case 'all-lists': {
          const listsRes = await listAllTaskLists();
          if (!listsRes.ok) return errOut(listsRes.error);
          const matched: Task[] = [];
          let truncated = false;
          for (const list of listsRes.value) {
            const remaining = req.maxResults - matched.length;
            if (remaining <= 0) break;
            const listMatches = await collectInList(list.id, remaining);
            if (!listMatches.ok) return errOut(listMatches.error);
            matched.push(...listMatches.value.items);
            if (listMatches.value.truncated) truncated = true;
          }
          const searchResult = {
            query: req.query,
            items: matched,
            ...(truncated ? { truncated: true } : {}),
          };
          return okOut(
            cmd.json
              ? formatJsonOutput(searchResult)
              : formatSearchResult(searchResult, { includeListId: true }).join('\n'),
          );
        }
        default:
          return req satisfies never;
      }
    }

    case 'tasks-create': {
      const validated = validateCreateTaskRequest({
        title: cmd.title,
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
        ...(cmd.notes !== undefined ? { notes: cmd.notes } : {}),
        ...(cmd.due !== undefined ? { due: cmd.due } : {}),
        ...(cmd.parent !== undefined ? { parent: cmd.parent } : {}),
        ...(cmd.previous !== undefined ? { previous: cmd.previous } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const created = await deps.gtasks.createTask(validated.value);
      if (!created.ok) return errOut(mapTaskApiError(created.error, validated.value.taskListId, 'task-list').message);
      return okOut(
        cmd.json ? formatJsonOutput(created.value) : `created ${created.value.title} (id: ${created.value.id})`,
      );
    }

    case 'tasks-update': {
      const validated = validateUpdateTaskRequest({
        taskId: cmd.taskId,
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
        ...(cmd.title !== undefined ? { title: cmd.title } : {}),
        ...(cmd.notes !== undefined ? { notes: cmd.notes } : {}),
        ...(cmd.due !== undefined ? { due: cmd.due } : {}),
        ...(cmd.status !== undefined ? { status: cmd.status } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const updated = await deps.gtasks.updateTask(validated.value);
      if (!updated.ok) return errOut(mapTaskApiError(updated.error, validated.value.taskId).message);
      return okOut(
        cmd.json ? formatJsonOutput(updated.value) : `updated ${updated.value.title} (id: ${updated.value.id})`,
      );
    }

    case 'tasks-move': {
      const validated = validateMoveTaskRequest({
        taskId: cmd.taskId,
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
        ...(cmd.destinationTasklist !== undefined ? { destinationTasklist: cmd.destinationTasklist } : {}),
        ...(cmd.parent !== undefined ? { parent: cmd.parent } : {}),
        ...(cmd.previous !== undefined ? { previous: cmd.previous } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const moved = await deps.gtasks.moveTask(validated.value);
      if (!moved.ok) return errOut(mapTaskApiError(moved.error, validated.value.taskId).message);
      return okOut(
        cmd.json
          ? formatJsonOutput(moved.value)
          : `moved ${moved.value.id} list=${moved.value.taskListId} parent=${moved.value.parent ?? 'none'}`,
      );
    }

    case 'tasks-delete': {
      const validated = validateDeleteTaskRequest({
        taskId: cmd.taskId,
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const deleted = await deps.gtasks.deleteTask(validated.value.taskListId, validated.value.taskId);
      if (!deleted.ok) return errOut(mapTaskApiError(deleted.error, validated.value.taskId).message);
      return okOut(
        cmd.json
          ? formatJsonOutput({
              deleted: true,
              taskListId: validated.value.taskListId,
              taskId: validated.value.taskId,
            })
          : `deleted ${validated.value.taskId}`,
      );
    }

    case 'tasks-clear': {
      const validated = validateClearTasksRequest({
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
      });
      if (!validated.ok) return errOut(validated.error.message);
      const cleared = await deps.gtasks.clearTasks(validated.value.taskListId);
      if (!cleared.ok) return errOut(mapTaskApiError(cleared.error, validated.value.taskListId, 'task-list').message);
      return okOut(
        cmd.json
          ? formatJsonOutput({ cleared: true, taskListId: validated.value.taskListId })
          : `cleared completed tasks from ${validated.value.taskListId}`,
      );
    }

    default:
      return cmd satisfies never;
  }
};
