import { type AccountName, DEFAULT_ACCOUNT } from '../auth/nouns.ts';
import { parseAccountName } from '../auth/verbs.ts';
import {
  MCP_TOOL_CALL_TIME_LIMIT_MS,
  MCP_TOOL_NAMES,
  type McpStructuredContent,
  type McpToolName,
  type McpToolResult,
} from '../mcp/nouns.ts';
import type { McpService, Now } from '../mcp/ports.ts';
import {
  isMutatingMcpTool,
  taskListTitleArgs,
  toolCallTimeLimitMessage,
  toolCallTimeLimitPassed,
} from '../mcp/queries.ts';
import { parseMcpToolCall } from '../mcp/verbs.ts';
import { rewriteAccountLoginHint } from '../shared/account-hint.ts';
import { runWithCallTimeLimit } from '../shared/time-limit.ts';
import { err, type GTasksApiError, ok, type Result, type TaskListId } from '../shared/types.ts';
import type {
  CreateTaskListPort,
  DeleteTaskListPort,
  GetTaskListPort,
  ListTaskListsPort,
  UpdateTaskListPort,
} from '../tasklists/ports.ts';
import { formatTaskListDetail, formatTaskListPage } from '../tasklists/queries.ts';
import {
  mapTaskListApiError,
  resolveTaskListTitle,
  validateCreateTaskListRequest,
  validateDeleteTaskListRequest,
  validateGetTaskListRequest,
  validateListTaskListsRequest,
  validateUpdateTaskListRequest,
} from '../tasklists/verbs.ts';
import type {
  ClearTasksPort,
  CreateTaskPort,
  DeleteTaskPort,
  GetTaskPort,
  ListTasksPort,
  MoveTaskPort,
  UpdateTaskPort,
} from '../tasks/ports.ts';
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
  validateUndeleteTaskRequest,
  validateUpdateTaskRequest,
} from '../tasks/verbs.ts';
import { readAllListsPage } from './all-lists-page.ts';
import { createTaskResourceHandlers } from './mcp-resources.ts';
import {
  describeTask,
  handleTasksCompleteTree,
  handleTasksCreateMany,
  handleTasksMoveTree,
  handleTasksTree,
} from './mcp-tree-tools.ts';
import { searchTasks } from './search-tasks.ts';
import { listAllTaskLists, readOnlyRefusalMessage, TASK_LIST_SCAN_TRUNCATION_WARNING } from './shared.ts';

export type GTasksClientPorts = {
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
};

export type CreateMcpServiceOptions = {
  readonly gtasks: GTasksClientPorts;
  readonly defaultResourcePageSize?: number;
  /** Server-wide read-only mode refusing mutations across every Account (D30, I1). */
  readonly readOnly?: boolean;
  /** Per-Account read-only mode (e.g. a Grant's read-only Account cap) refusing mutations on this Account only (D46, I7). */
  readonly accountReadOnly?: boolean;
  readonly getAccessMode?: () => Promise<Result<'read-only' | 'read-write', string>>;
  /** The Account this service acts as when a call omits `account`: `default` or a Principal's `defaultAccount` (D43, D46). */
  readonly account?: AccountName;
  /** The other signed-in Accounts; without it only `selfAccount` exists (D43, D46). */
  readonly accounts?: McpAccounts;
  /** The clock a tool call's time limit is measured on (D44); the real clock when left out. */
  readonly now?: Now;
  /** Optional sink for non-fatal warnings (e.g. `resources/list` 20-page task-list scan cap, D35). */
  readonly onWarning?: (message: string) => void;
};

/** How the service reaches other Accounts (D43): which exist, and a service acting as one of them. */
export type McpAccounts = {
  readonly list: () => Promise<Result<readonly string[], string>>;
  readonly serviceFor: (account: string) => Promise<Result<McpService, string>>;
};

/** Splits the `account` argument (D43) off a tool call's arguments, leaving the tool's own. */
const splitAccountArg = (rawArgs: unknown): Result<{ readonly account?: string; readonly rest: unknown }, string> => {
  if (typeof rawArgs !== 'object' || rawArgs === null || !Object.hasOwn(rawArgs, 'account')) {
    return ok({ rest: rawArgs });
  }
  const entries = Object.entries(rawArgs);
  const account = entries.find(([key]) => key === 'account')?.[1];
  if (typeof account !== 'string') return err('account must be a string');
  return ok({ account, rest: Object.fromEntries(entries.filter(([key]) => key !== 'account')) });
};

const okResult = (lines: readonly string[], structured: McpStructuredContent): McpToolResult => ({
  isError: false,
  text: lines.join('\n'),
  structured,
});

const errText = (message: string): McpToolResult => ({
  isError: true,
  text: message,
});

type GoogleCall<A extends unknown[], T> = (...args: A) => Promise<Result<T, GTasksApiError>>;

/** A Google Tasks API call that first asks `before` whether it may go ahead; a returned error is answered instead. */
const guarded =
  <A extends unknown[], T>(call: GoogleCall<A, T>, before: () => GTasksApiError | undefined): GoogleCall<A, T> =>
  async (...args: A): Promise<Result<T, GTasksApiError>> => {
    const stop = before();
    return stop !== undefined ? err(stop) : call(...args);
  };

/** Every Google Tasks API port, each asking `before` whether it may go ahead. */
export const beforeEachGoogleCall = (
  ports: GTasksClientPorts,
  before: () => GTasksApiError | undefined,
): GTasksClientPorts => ({
  listTaskLists: guarded(ports.listTaskLists, before),
  getTaskList: guarded(ports.getTaskList, before),
  createTaskList: guarded(ports.createTaskList, before),
  updateTaskList: guarded(ports.updateTaskList, before),
  deleteTaskList: guarded(ports.deleteTaskList, before),
  listTasks: guarded(ports.listTasks, before),
  getTask: guarded(ports.getTask, before),
  createTask: guarded(ports.createTask, before),
  updateTask: guarded(ports.updateTask, before),
  moveTask: guarded(ports.moveTask, before),
  deleteTask: guarded(ports.deleteTask, before),
  clearTasks: guarded(ports.clearTasks, before),
});

/**
 * Replaces each task list title argument the tool accepts with the id it resolves to (D38), so the strict tool
 * parser only ever sees ids. Arguments and conflicting flags are validated locally before listing Task Lists.
 */
const resolveTitleArgs = async (
  tool: McpToolName,
  rawArgs: unknown,
  listTaskListsPort: ListTaskListsPort,
): Promise<Result<{ readonly args: unknown; readonly warning?: string }, string>> => {
  if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs)) return ok({ args: rawArgs });
  const titleArgs = taskListTitleArgs(tool);
  const pending: { readonly titleArg: string; readonly idArg: string; readonly value: string }[] = [];
  const placeholderArgs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawArgs)) {
    const titleArg = titleArgs.find((arg) => arg.titleArg === key);
    if (titleArg === undefined) {
      placeholderArgs[key] = value;
      continue;
    }
    if (typeof value !== 'string') return err(`Invalid arguments for ${tool}: ${key}: expected a string`);
    if (Object.hasOwn(rawArgs, titleArg.idArg)) return err(`Cannot combine ${key} with ${titleArg.idArg}`);
    if (value.trim().length === 0) return err(`${key} must not be blank`);
    pending.push({ titleArg: key, idArg: titleArg.idArg, value });
    placeholderArgs[titleArg.idArg] = '__pending_title_lookup__';
  }
  if (pending.length === 0) return ok({ args: rawArgs });

  const precheck = parseMcpToolCall(tool, placeholderArgs);
  if (!precheck.ok) return err(precheck.error.message);
  if (
    (precheck.value.tool === 'tasks_list' ||
      precheck.value.tool === 'tasks_search' ||
      precheck.value.tool === 'tasks_tree') &&
    precheck.value.args.allLists === true &&
    pending.some((item) => item.titleArg === 'taskListTitle')
  ) {
    return err('Cannot combine allLists with taskListTitle');
  }

  const listed = await listAllTaskLists(listTaskListsPort);
  if (!listed.ok) return err(listed.error.message);
  const resolvedArgs: Record<string, unknown> = { ...placeholderArgs };
  for (const item of pending) {
    const resolved = resolveTaskListTitle(listed.value.items, item.value);
    if (!resolved.ok) {
      const suffix = listed.value.truncated ? ` (${TASK_LIST_SCAN_TRUNCATION_WARNING})` : '';
      return err(`${resolved.error.message}${suffix}`);
    }
    resolvedArgs[item.idArg] = resolved.value;
  }
  return ok({
    args: resolvedArgs,
    ...(listed.value.truncated ? { warning: TASK_LIST_SCAN_TRUNCATION_WARNING } : {}),
  });
};

const refuseIfReadOnly = async (
  tool: McpToolName,
  options: Pick<CreateMcpServiceOptions, 'readOnly' | 'accountReadOnly' | 'getAccessMode'>,
): Promise<McpToolResult | undefined> => {
  if (!isMutatingMcpTool(tool)) return undefined;
  const refusal = errText(readOnlyRefusalMessage(tool));
  if (options.readOnly === true || options.accountReadOnly === true) return refusal;
  if (options.getAccessMode !== undefined) {
    const modeRes = await options.getAccessMode();
    if (!modeRes.ok) return errText(modeRes.error);
    if (modeRes.value === 'read-only') return refusal;
  }
  return undefined;
};

const dispatchToolCall = async (
  name: string,
  rawArgsWithAccount: unknown,
  gtasks: GTasksClientPorts,
  options: Pick<CreateMcpServiceOptions, 'readOnly' | 'accountReadOnly' | 'getAccessMode' | 'account' | 'accounts'>,
): Promise<McpToolResult> => {
  const selfAccount = options.account ?? DEFAULT_ACCOUNT;
  const tool = MCP_TOOL_NAMES.find((candidate) => candidate === name);
  if (tool === undefined) {
    return errText(`Unknown tool: ${name}`);
  }
  // Enforce server-wide read-only refusal before account lookup so blocked writes never enumerate accounts (I1, D43).
  if (options.readOnly === true && isMutatingMcpTool(tool)) {
    return errText(readOnlyRefusalMessage(tool));
  }
  // Another Account's call goes to a service acting as it, which applies every rule below itself (D43, D46).
  const split = splitAccountArg(rawArgsWithAccount);
  if (!split.ok) return errText(split.error);
  if (split.value.account !== undefined && tool !== 'accounts_list') {
    const account = parseAccountName(split.value.account);
    if (!account.ok) return errText(account.error.message);
    if (account.value !== selfAccount) {
      if (options.accounts === undefined) {
        return errText(`Account "${account.value}" not found. Available: ${selfAccount}`);
      }
      const other = await options.accounts.serviceFor(account.value);
      if (!other.ok) return errText(other.error);
      return other.value.callTool(name, split.value.rest);
    }
  }
  const rawArgs = tool === 'accounts_list' ? rawArgsWithAccount : split.value.rest;
  // Refuse mutations before any Google Tasks API call, title lookups included (I1).
  const refused = await refuseIfReadOnly(tool, options);
  if (refused !== undefined) return refused;
  const titled = await resolveTitleArgs(tool, rawArgs, gtasks.listTaskLists);
  if (!titled.ok) return errText(titled.error);
  const parsed = parseMcpToolCall(name, titled.value.args);
  if (!parsed.ok) {
    return errText(parsed.error.message);
  }
  const titleWarning = titled.value.warning;
  const withTitleWarning = (result: McpToolResult): McpToolResult => {
    if (titleWarning === undefined || result.isError) return result;
    return {
      isError: false,
      text: `${result.text}\n${titleWarning}`,
      structured:
        result.structured.warning !== undefined ? result.structured : { ...result.structured, warning: titleWarning },
    };
  };
  const call = parsed.value;
  const execute = async (): Promise<McpToolResult> => {
    switch (call.tool) {
      case 'tasklists_list': {
        const validated = validateListTaskListsRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const page = await gtasks.listTaskLists(validated.value);
        if (!page.ok) return errText(mapTaskListApiError(page.error).message);
        return okResult(formatTaskListPage(page.value), {
          taskLists: page.value.items,
          ...(page.value.nextPageToken !== undefined ? { nextPageToken: page.value.nextPageToken } : {}),
        });
      }
      case 'tasklists_get': {
        const validated = validateGetTaskListRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const found = await gtasks.getTaskList(validated.value.taskListId);
        if (!found.ok) return errText(mapTaskListApiError(found.error, validated.value.taskListId).message);
        return okResult(formatTaskListDetail(found.value), { taskList: found.value });
      }
      case 'tasklists_create': {
        const validated = validateCreateTaskListRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const created = await gtasks.createTaskList(validated.value);
        if (!created.ok) return errText(mapTaskListApiError(created.error).message);
        return okResult([`created ${created.value.title} (id: ${created.value.id})`], { taskList: created.value });
      }
      case 'tasklists_update': {
        const validated = validateUpdateTaskListRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const updated = await gtasks.updateTaskList(validated.value);
        if (!updated.ok) return errText(mapTaskListApiError(updated.error, validated.value.taskListId).message);
        return okResult([`updated ${updated.value.title} (id: ${updated.value.id})`], { taskList: updated.value });
      }
      case 'tasklists_delete': {
        const validated = validateDeleteTaskListRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const deleted = await gtasks.deleteTaskList(validated.value.taskListId);
        if (!deleted.ok) return errText(mapTaskListApiError(deleted.error, validated.value.taskListId).message);
        return okResult([`deleted ${validated.value.taskListId}`], {
          deleted: { taskListId: validated.value.taskListId },
        });
      }
      case 'tasks_list': {
        const validated = validateListTasksRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const req = validated.value;
        switch (req.kind) {
          case 'single-list': {
            const page = await gtasks.listTasks(req);
            if (!page.ok) return errText(mapTaskApiError(page.error, req.taskListId, 'task-list').message);
            return okResult(formatTaskPage(page.value), {
              tasks: page.value.items,
              ...(page.value.nextPageToken !== undefined ? { nextPageToken: page.value.nextPageToken } : {}),
            });
          }
          case 'all-lists': {
            const listsRes = await listAllTaskLists(gtasks.listTaskLists);
            if (!listsRes.ok) return errText(listsRes.error.message);
            const page = await readAllListsPage(req, listsRes.value.items, gtasks.listTasks);
            if (!page.ok) {
              return errText(
                page.error.kind === 'api'
                  ? mapTaskApiError(page.error.error, page.error.taskListId, 'task-list').message
                  : `Task list ${page.error.taskListId} is gone since the previous page: start again without pageToken`,
              );
            }
            const lines = formatTaskPage(page.value, { includeListId: true });
            const warning = listsRes.value.truncated ? TASK_LIST_SCAN_TRUNCATION_WARNING : undefined;
            return okResult(warning !== undefined ? [...lines, warning] : lines, {
              tasks: page.value.items,
              ...(page.value.nextPageToken !== undefined ? { nextPageToken: page.value.nextPageToken } : {}),
              ...(warning !== undefined ? { warning } : {}),
            });
          }
          default:
            return req satisfies never;
        }
      }
      case 'tasks_get': {
        const validated = validateGetTaskRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const found = await gtasks.getTask(validated.value.taskListId, validated.value.taskId);
        if (!found.ok) return errText(mapTaskApiError(found.error, validated.value.taskId).message);
        return okResult(formatTaskDetail(found.value), { task: found.value });
      }
      case 'tasks_search': {
        const validated = validateSearchTasksRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const req = validated.value;
        let lists: readonly { readonly id: TaskListId }[] = [];
        let taskListsTruncated = false;
        if (req.kind === 'all-lists') {
          const listsRes = await listAllTaskLists(gtasks.listTaskLists);
          if (!listsRes.ok) return errText(listsRes.error.message);
          lists = listsRes.value.items;
          taskListsTruncated = listsRes.value.truncated;
        }
        const found = await searchTasks(req, lists, gtasks.listTasks);
        if (!found.ok) return errText(mapTaskApiError(found.error.error, found.error.taskListId, 'task-list').message);
        const stoppedBy = found.value.truncated ?? (taskListsTruncated ? 'scan-cap' : undefined);
        const lines = formatSearchResult(found.value, { includeListId: req.kind === 'all-lists' });
        const warning = taskListsTruncated ? TASK_LIST_SCAN_TRUNCATION_WARNING : undefined;
        return okResult(warning !== undefined ? [...lines, warning] : lines, {
          query: req.query,
          tasks: found.value.items,
          truncated: stoppedBy !== undefined,
          ...(stoppedBy !== undefined ? { stoppedBy } : {}),
          ...(warning !== undefined ? { warning } : {}),
        });
      }
      case 'tasks_tree':
        return handleTasksTree(call.args, gtasks);
      case 'tasks_create': {
        const validated = validateCreateTaskRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const created = await gtasks.createTask(validated.value);
        if (!created.ok)
          return errText(mapTaskApiError(created.error, validated.value.taskListId, 'task-list').message);
        return okResult([`created ${created.value.title} (id: ${created.value.id})`], { task: created.value });
      }
      case 'tasks_update': {
        const validated = validateUpdateTaskRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const updated = await gtasks.updateTask(validated.value);
        if (!updated.ok) return errText(mapTaskApiError(updated.error, validated.value.taskId).message);
        return okResult([`updated ${updated.value.title} (id: ${updated.value.id})`], { task: updated.value });
      }
      case 'tasks_move': {
        const validated = validateMoveTaskRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const moved = await gtasks.moveTask(validated.value);
        if (!moved.ok) return errText(mapTaskApiError(moved.error, validated.value.taskId).message);
        return okResult(
          [`moved ${moved.value.id} list=${moved.value.taskListId} parent=${moved.value.parent ?? 'none'}`],
          { task: moved.value },
        );
      }
      case 'tasks_delete': {
        const validated = validateDeleteTaskRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const deleted = await gtasks.deleteTask(validated.value.taskListId, validated.value.taskId);
        if (!deleted.ok) return errText(mapTaskApiError(deleted.error, validated.value.taskId).message);
        return okResult([`deleted ${validated.value.taskId}`], {
          deleted: { taskListId: validated.value.taskListId, taskId: validated.value.taskId },
        });
      }
      case 'tasks_clear': {
        const validated = validateClearTasksRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const cleared = await gtasks.clearTasks(validated.value.taskListId);
        if (!cleared.ok)
          return errText(mapTaskApiError(cleared.error, validated.value.taskListId, 'task-list').message);
        return okResult([`cleared completed tasks from ${validated.value.taskListId}`], {
          cleared: { taskListId: validated.value.taskListId },
        });
      }
      case 'tasks_move_tree':
        return handleTasksMoveTree(call.args, gtasks);
      case 'tasks_complete_tree':
        return handleTasksCompleteTree(call.args, gtasks);
      case 'accounts_list': {
        const listed = options.accounts !== undefined ? await options.accounts.list() : ok([selfAccount]);
        if (!listed.ok) return errText(listed.error);
        const accounts = listed.value.map((accountName) => ({
          name: accountName,
          isDefault: accountName === selfAccount,
        }));
        if (accounts.length === 0) {
          return okResult(['No accounts are signed in. Run `gtasks auth login` first.'], { accounts });
        }
        return okResult(
          [
            `Found ${accounts.length} account${accounts.length === 1 ? '' : 's'}:`,
            ...accounts.map((a) => `- ${a.name}${a.isDefault ? ' (used when no account is given)' : ''}`),
          ],
          { accounts },
        );
      }
      case 'tasks_undelete': {
        const validated = validateUndeleteTaskRequest(call.args);
        if (!validated.ok) return errText(validated.error.message);
        const res = await gtasks.updateTask(validated.value);
        if (!res.ok) {
          const mapped = mapTaskApiError(res.error, validated.value.taskId);
          return errText(
            mapped.code === 'not_found'
              ? `${mapped.message}. Google may have purged it, or the task list is wrong.`
              : mapped.message,
          );
        }
        return okResult([`restored ${describeTask(res.value)}`], { task: res.value });
      }
      case 'tasks_create_many':
        return handleTasksCreateMany(call.args, gtasks);
      default:
        return call satisfies never;
    }
  };
  return withTitleWarning(await execute());
};

/**
 * App-level MCP dispatcher linking `src/mcp/`, `src/tasklists/`, and `src/tasks/` over port interfaces.
 * Shared by the DD harness, MCP `stdio` server, and Streamable HTTP server. Each tool call gets its own time limit
 * (D44), checked before every Google Tasks API call and threaded into REST retries; resources make one bounded call per list.
 */
export const createMcpService = (options: CreateMcpServiceOptions): McpService => {
  const now: Now = options.now ?? (() => new Date());
  const resources = createTaskResourceHandlers(options.gtasks, options.defaultResourcePageSize, options.onWarning);
  return {
    ...resources,
    callTool: (name: string, rawArgs: unknown): Promise<McpToolResult> => {
      const startedAt = now();
      const timeLimitAtMs = startedAt.getTime() + MCP_TOOL_CALL_TIME_LIMIT_MS;
      let googleCalls = 0;
      const gtasks = beforeEachGoogleCall(options.gtasks, () => {
        if (toolCallTimeLimitPassed(startedAt, now())) {
          return { kind: 'time_limit', message: toolCallTimeLimitMessage(googleCalls) };
        }
        googleCalls += 1;
        return undefined;
      });
      return runWithCallTimeLimit(timeLimitAtMs, async () => {
        const res = await dispatchToolCall(name, rawArgs, gtasks, options);
        if (res.isError && options.account !== undefined && options.account !== DEFAULT_ACCOUNT) {
          return {
            isError: true,
            text: rewriteAccountLoginHint(res.text, options.account, DEFAULT_ACCOUNT),
          };
        }
        return res;
      });
    },
  };
};
