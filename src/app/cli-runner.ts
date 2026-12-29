import { type AccountName, DEFAULT_ACCOUNT } from '../auth/nouns.ts';
import { parseAccountName } from '../auth/verbs.ts';
import { CLI_VERSION, type CliRunResult } from '../cli/nouns.ts';
import { formatCliHelp, formatJsonOutput } from '../cli/queries.ts';
import { parseCliArgs } from '../cli/verbs.ts';
import type { AuthRuntime } from '../integrations/oauth/runtime.ts';
import { rewriteAccountLoginHint } from '../shared/account-hint.ts';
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
import { formatSearchResult, formatTaskDetail, formatTaskPage } from '../tasks/queries.ts';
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
import { readAllListsPage } from './all-lists-page.ts';
import type { GTasksClientPorts } from './mcp-service.ts';
import { searchTasks } from './search-tasks.ts';
import {
  type AllTaskListsScan,
  listAllTaskLists as loadAllTaskLists,
  readOnlyRefusalMessage,
  TASK_LIST_SCAN_TRUNCATION_WARNING,
} from './shared.ts';

export type CliRunnerDeps = {
  readonly auth: Pick<AuthRuntime, 'getStatus' | 'getAccessMode' | 'login' | 'logout'>;
  readonly gtasks: GTasksClientPorts;
  readonly account?: AccountName;
  readonly onAuthUrl?: (authUrl: string) => void;
};

const okOut = (stdout: string): CliRunResult => ({ exitCode: 0, stdout, stderr: '' });
const formatAccountError = (stderr: string, account?: AccountName): string =>
  rewriteAccountLoginHint(stderr, account, DEFAULT_ACCOUNT);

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
  const errOut = (stderr: string): CliRunResult => ({
    exitCode: 1,
    stdout: '',
    stderr: formatAccountError(stderr, deps.account),
  });
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) return errOut(parsed.error);

  const cmd = parsed.value;
  const flagReadOnly = 'readOnly' in cmd && cmd.readOnly === true;
  const mutatingOp = CLI_MUTATING_OPS[cmd.kind];
  if (mutatingOp !== undefined) {
    const accessModeRes = await deps.auth.getAccessMode(flagReadOnly);
    if (!accessModeRes.ok) return errOut(accessModeRes.error.message);
    if (accessModeRes.value === 'read-only') {
      return errOut(readOnlyRefusalMessage(mutatingOp));
    }
  } else if (cmd.kind.startsWith('lists-') || cmd.kind.startsWith('tasks-')) {
    const accessModeRes = await deps.auth.getAccessMode(flagReadOnly);
    if (!accessModeRes.ok) return errOut(accessModeRes.error.message);
  }
  const listAllTaskLists = async (): Promise<Result<AllTaskListsScan, string>> => {
    const listed = await loadAllTaskLists(deps.gtasks.listTaskLists);
    return listed.ok ? ok(listed.value) : err(listed.error.message);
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
        ...(status.configPath !== undefined ? [`configPath: ${status.configPath}`] : []),
        ...(status.configError !== undefined ? [`configError: ${status.configError}`] : []),
        `authenticated: ${status.authenticated}`,
        ...(status.account !== undefined ? [`account: ${status.account}`] : []),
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
          const page = await readAllListsPage(req, listsRes.value.items, deps.gtasks.listTasks);
          if (!page.ok) {
            return errOut(
              page.error.kind === 'api'
                ? mapTaskApiError(page.error.error, page.error.taskListId, 'task-list').message
                : `Task list ${page.error.taskListId} is gone since the previous page: start again without --page-token`,
            );
          }
          const resultPage = page.value;
          const warning = listsRes.value.truncated ? TASK_LIST_SCAN_TRUNCATION_WARNING : undefined;
          const textLines = formatTaskPage(resultPage, { includeListId: true });
          return okOut(
            cmd.json
              ? formatJsonOutput({ ...resultPage, ...(warning !== undefined ? { warning } : {}) })
              : (warning !== undefined ? [...textLines, warning] : textLines).join('\n'),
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

      let lists: readonly { readonly id: TaskListId }[] = [];
      let taskListsTruncated = false;
      if (req.kind === 'all-lists') {
        const listsRes = await listAllTaskLists();
        if (!listsRes.ok) return errOut(listsRes.error);
        lists = listsRes.value.items;
        taskListsTruncated = listsRes.value.truncated;
      }
      const found = await searchTasks(req, lists, deps.gtasks.listTasks);
      if (!found.ok) return errOut(mapTaskApiError(found.error.error, found.error.taskListId, 'task-list').message);
      const stoppedBy = found.value.truncated ?? (taskListsTruncated ? 'scan-cap' : undefined);
      const warning = taskListsTruncated ? TASK_LIST_SCAN_TRUNCATION_WARNING : undefined;
      const textLines = formatSearchResult(found.value, { includeListId: req.kind === 'all-lists' });
      return okOut(
        cmd.json
          ? formatJsonOutput({
              query: found.value.query,
              items: found.value.items,
              ...(stoppedBy !== undefined ? { truncated: true, stoppedBy } : {}),
              ...(warning !== undefined ? { warning } : {}),
            })
          : (warning !== undefined ? [...textLines, warning] : textLines).join('\n'),
      );
    }

    case 'tasks-create': {
      const validated = validateCreateTaskRequest({
        title: cmd.title,
        ...(cmd.taskListId !== undefined ? { taskListId: cmd.taskListId } : {}),
        ...(cmd.notes !== undefined ? { notes: cmd.notes } : {}),
        ...(cmd.due !== undefined ? { due: cmd.due } : {}),
        ...(cmd.deadline !== undefined ? { deadline: cmd.deadline } : {}),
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
        ...(cmd.deadline !== undefined ? { deadline: cmd.deadline } : {}),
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

/**
 * Takes `--account <name>` (or `--account=<name>`) out of the arguments, anywhere among them, so every `gtasks`
 * command can act as a named Account (D43).
 */
export const splitAccountFlag = (
  argv: readonly string[],
): Result<{ readonly account?: AccountName; readonly argv: readonly string[] }, string> => {
  const rest: string[] = [];
  let raw: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (arg === '--account' || arg.startsWith('--account=')) {
      const value = arg === '--account' ? argv[++i] : arg.slice('--account='.length);
      if (value === undefined || value.length === 0) return err('--account needs a name');
      if (raw !== undefined) return err('--account given more than once');
      raw = value;
      continue;
    }
    rest.push(arg);
  }
  if (raw === undefined) return ok({ argv: rest });
  const account = parseAccountName(raw);
  if (!account.ok) return err(account.error.message);
  return ok({ account: account.value, argv: rest });
};
