import { type AccountName, DEFAULT_ACCOUNT } from '../auth/nouns.ts';
import { parseAccountName } from '../auth/verbs.ts';
import {
  DEFAULT_RESOURCE_PAGE_SIZE,
  MCP_TOOL_CALL_TIME_LIMIT_MS,
  MCP_TOOL_NAMES,
  type McpError,
  type McpStructuredContent,
  type McpToolName,
  type McpToolResult,
  type TaskResourceContent,
  type TaskResourceItem,
  type TaskResourcePage,
} from '../mcp/nouns.ts';
import type { McpService, Now } from '../mcp/ports.ts';
import {
  encodeResourceCursor,
  formatTaskResourceUri,
  isMutatingMcpTool,
  taskListTitleArgs,
  toolCallTimeLimitMessage,
  toolCallTimeLimitPassed,
} from '../mcp/queries.ts';
import { decodeResourceCursor, parseMcpToolCall, parseTaskResourceUri } from '../mcp/verbs.ts';
import { runWithCallTimeLimit } from '../shared/time-limit.ts';
import { err, type GTasksApiError, ok, type Result, type TaskId, type TaskListId } from '../shared/types.ts';
import type { TaskList } from '../tasklists/nouns.ts';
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
import { MAX_SEARCH_SCAN_PAGES, type Task, type TaskTreeNode } from '../tasks/nouns.ts';
import type {
  ClearTasksPort,
  CreateTaskPort,
  DeleteTaskPort,
  GetTaskPort,
  ListTasksPort,
  MoveTaskPort,
  UpdateTaskPort,
} from '../tasks/ports.ts';
import {
  formatSearchResult,
  formatTaskDetail,
  formatTaskPage,
  formatTaskTree,
  subtasksOf,
  taskTree,
} from '../tasks/queries.ts';
import {
  mapTaskApiError,
  parseTaskOutline,
  planCompleteTree,
  planMoveTree,
  validateClearTasksRequest,
  validateCreateTaskRequest,
  validateDeleteTaskRequest,
  validateGetTaskRequest,
  validateListTasksRequest,
  validateMoveTaskRequest,
  validateGetTaskRequest as validateOneTaskRequest,
  validateSearchTasksRequest,
  validateTaskTreeRequest,
  validateUndeleteTaskRequest,
  validateUpdateTaskRequest,
} from '../tasks/verbs.ts';
import { readAllListsPage } from './all-lists-page.ts';
import { searchTasks } from './search-tasks.ts';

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
  /** Refuses every mutation, whatever Account it names (D30). */
  readonly readOnly?: boolean;
  /** Refuses mutations on this service's own Account only, as an Access Policy may grant it (D48). */
  readonly accountReadOnly?: boolean;
  readonly getAccessMode?: () => Promise<Result<'read-only' | 'read-write', string>>;
  /** The Account this service acts as when a call names none: `default` when omitted, or a caller's own (D43, D48). */
  readonly account?: AccountName;
  /** The other signed-in Accounts; without it only `default` exists (D43). */
  readonly accounts?: McpAccounts;
  /** The clock a tool call's time limit is measured on (D44); the real clock when left out. */
  readonly now?: Now;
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

const mapErrorCode = (code: string): McpError['code'] => {
  if (code === 'not_found') return 'not_found';
  if (code === 'unauthorized') return 'unauthorized';
  if (code === 'invalid_request') return 'invalid_request';
  return 'upstream_error';
};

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
 * App-level MCP dispatcher linking `src/mcp/`, `src/tasklists/`, and `src/tasks/` over port interfaces.
 * Shared by the DD harness, MCP `stdio` server, and Streamable HTTP server. Each tool call gets its own time limit
 * (D44), checked before every Google Tasks API call and threaded into REST retries; resources make one bounded call per list.
 */
export const createMcpService = (options: CreateMcpServiceOptions): McpService => {
  const now: Now = options.now ?? (() => new Date());
  const service = createUnguardedMcpService(options);
  return {
    ...service,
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
        const res = await createUnguardedMcpService({ ...options, gtasks }).callTool(name, rawArgs);
        if (res.isError && options.account !== undefined && options.account !== DEFAULT_ACCOUNT) {
          return {
            isError: true,
            text: res.text.replaceAll('`gtasks auth login`', `\`gtasks auth login --account ${options.account}\``),
          };
        }
        return res;
      });
    },
  };
};

const createUnguardedMcpService = (options: CreateMcpServiceOptions): McpService => {
  const { gtasks } = options;
  const selfAccount = options.account ?? DEFAULT_ACCOUNT;
  const defaultPageSize = options.defaultResourcePageSize ?? DEFAULT_RESOURCE_PAGE_SIZE;

  const listAllTaskLists = async (): Promise<Result<readonly TaskList[], McpError>> => {
    const all: TaskList[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await gtasks.listTaskLists({
        maxResults: 100,
        ...(pageToken !== undefined ? { pageToken } : {}),
      });
      if (!page.ok) {
        const mapped = mapTaskListApiError(page.error);
        return err({ code: mapErrorCode(mapped.code), message: mapped.message });
      }
      all.push(...page.value.items);
      if (page.value.nextPageToken === undefined) break;
      pageToken = page.value.nextPageToken;
    }
    return ok(all);
  };

  /**
   * Replaces each task list title argument the tool accepts with the id it resolves to (D38), so the strict tool
   * parser only ever sees ids. Arguments and conflicting flags are validated locally before listing Task Lists.
   */
  const resolveTitleArgs = async (tool: McpToolName, rawArgs: unknown): Promise<Result<unknown, string>> => {
    if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs)) return ok(rawArgs);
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
    if (pending.length === 0) return ok(rawArgs);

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

    const listed = await listAllTaskLists();
    if (!listed.ok) return err(listed.error.message);
    const resolvedArgs: Record<string, unknown> = { ...placeholderArgs };
    for (const item of pending) {
      const resolved = resolveTaskListTitle(listed.value, item.value);
      if (!resolved.ok) return err(resolved.error.message);
      resolvedArgs[item.idArg] = resolved.value;
    }
    return ok(resolvedArgs);
  };

  /** Reads every open and completed (not hidden) task of a list, for the tree mutation tools (D40). */
  const readAllTasks = async (taskListId: TaskListId): Promise<Result<readonly Task[], string>> => {
    const items: Task[] = [];
    let pageToken: string | undefined;
    for (let pageIdx = 0; pageIdx < MAX_SEARCH_SCAN_PAGES; pageIdx++) {
      const page = await gtasks.listTasks({
        taskListId,
        maxResults: 100,
        showCompleted: true,
        showHidden: false,
        showDeleted: false,
        showAssigned: false,
        ...(pageToken !== undefined ? { pageToken } : {}),
      });
      if (!page.ok) return err(mapTaskApiError(page.error, taskListId, 'task-list').message);
      items.push(...page.value.items);
      if (page.value.nextPageToken === undefined) return ok(items);
      pageToken = page.value.nextPageToken;
    }
    return err(
      `Task list ${taskListId} has more than ${MAX_SEARCH_SCAN_PAGES} pages of tasks; too many to plan this change safely`,
    );
  };

  const describeTask = (task: Task): string => `${task.title} (id: ${task.id})`;

  const refuseIfReadOnly = async (tool: McpToolName): Promise<McpToolResult | undefined> => {
    if (!isMutatingMcpTool(tool)) return undefined;
    const refusal = errText(`Read-only mode is active: mutating operation "${tool}" is refused.`);
    if (options.readOnly === true || options.accountReadOnly === true) return refusal;
    if (options.getAccessMode !== undefined) {
      const modeRes = await options.getAccessMode();
      if (!modeRes.ok) return errText(modeRes.error);
      if (modeRes.value === 'read-only') return refusal;
    }
    return undefined;
  };

  return {
    callTool: async (name: string, rawArgsWithAccount: unknown): Promise<McpToolResult> => {
      const tool = MCP_TOOL_NAMES.find((candidate) => candidate === name);
      if (tool === undefined) {
        return errText(`Unknown tool: ${name}`);
      }
      // Enforce server-wide read-only refusal before account lookup so blocked writes never enumerate accounts (I1, D43).
      if (options.readOnly === true && isMutatingMcpTool(tool)) {
        return errText(`Read-only mode is active: mutating operation "${tool}" is refused.`);
      }
      // Another Account's call goes to a service acting as it, which applies every rule below itself (D43).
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
      const refused = await refuseIfReadOnly(tool);
      if (refused !== undefined) return refused;
      const titled = await resolveTitleArgs(tool, rawArgs);
      if (!titled.ok) return errText(titled.error);
      const parsed = parseMcpToolCall(name, titled.value);
      if (!parsed.ok) {
        return errText(parsed.error.message);
      }
      const call = parsed.value;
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
              const listsRes = await listAllTaskLists();
              if (!listsRes.ok) return errText(listsRes.error.message);
              const page = await readAllListsPage(req, listsRes.value, gtasks.listTasks);
              if (!page.ok) {
                return errText(
                  page.error.kind === 'api'
                    ? mapTaskApiError(page.error.error, page.error.taskListId, 'task-list').message
                    : `Task list ${page.error.taskListId} is gone since the previous page: start again without pageToken`,
                );
              }
              return okResult(formatTaskPage(page.value, { includeListId: true }), {
                tasks: page.value.items,
                ...(page.value.nextPageToken !== undefined ? { nextPageToken: page.value.nextPageToken } : {}),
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
          if (req.kind === 'all-lists') {
            const listsRes = await listAllTaskLists();
            if (!listsRes.ok) return errText(listsRes.error.message);
            lists = listsRes.value;
          }
          const found = await searchTasks(req, lists, gtasks.listTasks);
          if (!found.ok)
            return errText(mapTaskApiError(found.error.error, found.error.taskListId, 'task-list').message);
          return okResult(formatSearchResult(found.value, { includeListId: req.kind === 'all-lists' }), {
            query: req.query,
            tasks: found.value.items,
            truncated: found.value.truncated !== undefined,
            ...(found.value.truncated !== undefined ? { stoppedBy: found.value.truncated } : {}),
          });
        }
        case 'tasks_tree': {
          const validated = validateTaskTreeRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const req = validated.value;

          const readList = async (
            listId: TaskListId,
          ): Promise<Result<{ readonly items: readonly Task[]; readonly truncated: boolean }, string>> => {
            const items: Task[] = [];
            let pageToken: string | undefined;
            // At most MAX_SEARCH_SCAN_PAGES pages, however many tasks they hold, empty ones included (D39).
            for (let pageIdx = 0; pageIdx < MAX_SEARCH_SCAN_PAGES; pageIdx++) {
              const page = await gtasks.listTasks({
                taskListId: listId,
                maxResults: 100,
                showCompleted: req.includeCompleted,
                showHidden: req.includeCompleted,
                showDeleted: false,
                showAssigned: false,
                ...(pageToken !== undefined ? { pageToken } : {}),
              });
              if (!page.ok) return err(mapTaskApiError(page.error, listId, 'task-list').message);
              items.push(...page.value.items);
              if (page.value.nextPageToken === undefined) return ok({ items, truncated: false });
              pageToken = page.value.nextPageToken;
            }
            return ok({ items, truncated: true });
          };

          let lists: readonly TaskList[];
          switch (req.kind) {
            case 'single-list': {
              const found = await gtasks.getTaskList(req.taskListId);
              if (!found.ok) return errText(mapTaskListApiError(found.error, req.taskListId).message);
              lists = [found.value];
              break;
            }
            case 'all-lists': {
              const listed = await listAllTaskLists();
              if (!listed.ok) return errText(listed.error.message);
              lists = listed.value;
              break;
            }
            default:
              return req satisfies never;
          }

          const sections: {
            readonly taskList: TaskList;
            readonly nodes: readonly TaskTreeNode[];
            readonly truncated: boolean;
          }[] = [];
          for (const list of lists) {
            // Read through the list's own id: @default resolves to the real id in getTaskList.
            const read = await readList(req.kind === 'single-list' ? req.taskListId : list.id);
            if (!read.ok) return errText(read.error);
            sections.push({ taskList: list, nodes: taskTree(read.value.items), truncated: read.value.truncated });
          }
          const toJson = (node: TaskTreeNode): Readonly<Record<string, unknown>> => ({
            ...node.task,
            subtasks: node.subtasks.map(toJson),
          });
          return okResult(formatTaskTree(sections), {
            taskLists: sections.map((section) => ({
              taskList: section.taskList,
              tasks: section.nodes.map(toJson),
              truncated: section.truncated,
            })),
          });
        }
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
        case 'tasks_move_tree': {
          const validated = validateMoveTaskRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const { taskListId, taskId, destinationTasklist, previous } = validated.value;
          if (destinationTasklist === undefined) return errText('destinationTasklist is required');
          const all = await readAllTasks(taskListId);
          if (!all.ok) return errText(all.error);
          const plan = planMoveTree(all.value, taskId);
          if (!plan.ok) return errText(plan.error.message);
          const moved = await gtasks.moveTask({
            taskListId,
            taskId,
            destinationTasklist,
            ...(previous !== undefined ? { previous } : {}),
          });
          if (!moved.ok) return errText(mapTaskApiError(moved.error, taskId).message);
          // Google may or may not carry subtasks along; whatever is still in the source list moves one by one.
          const after = await readAllTasks(taskListId);
          if (!after.ok)
            return errText(`Moved ${describeTask(moved.value)}, but could not check its subtasks: ${after.error}`);
          const left = subtasksOf(after.value, taskId);
          const carried = plan.value.filter((child) => !left.some((l) => l.id === child.id));
          const movedChildren: Task[] = [];
          let lastId: TaskId | undefined;
          if (carried.length > 0) {
            const dest = await readAllTasks(moved.value.taskListId);
            if (dest.ok) {
              const nested = subtasksOf(dest.value, moved.value.id);
              movedChildren.push(...nested);
              lastId = nested.at(-1)?.id;
            }
          }
          for (const [index, child] of left.entries()) {
            const res = await gtasks.moveTask({
              taskListId,
              taskId: child.id,
              destinationTasklist,
              parent: moved.value.id,
              ...(lastId !== undefined ? { previous: lastId } : {}),
            });
            if (!res.ok) {
              const stuck = left.slice(index).map(describeTask).join(', ');
              return errText(
                `Moved ${describeTask(moved.value)} and ${movedChildren.length} subtask(s) to ${moved.value.taskListId}, then failed: ${mapTaskApiError(res.error, child.id).message}. Still in ${taskListId}: ${stuck}.`,
              );
            }
            movedChildren.push(res.value);
            lastId = res.value.id;
          }
          return okResult(
            [`moved ${describeTask(moved.value)} with ${movedChildren.length} subtask(s) to ${moved.value.taskListId}`],
            { task: moved.value, subtasks: movedChildren },
          );
        }
        case 'tasks_complete_tree': {
          const validated = validateOneTaskRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const { taskListId, taskId } = validated.value;
          const all = await readAllTasks(taskListId);
          if (!all.ok) return errText(all.error);
          const plan = planCompleteTree(all.value, taskId);
          if (!plan.ok) return errText(plan.error.message);
          const done: Task[] = [];
          for (const [index, task] of plan.value.entries()) {
            const res = await gtasks.updateTask({ taskListId, taskId: task.id, patch: { status: 'completed' } });
            if (!res.ok) {
              const open = plan.value.slice(index).map(describeTask).join(', ');
              return errText(
                `Completed ${done.length} task(s), then failed: ${mapTaskApiError(res.error, task.id).message}. Still open: ${open}.`,
              );
            }
            done.push(res.value);
          }
          return okResult([`completed ${done.length} task(s): ${done.map(describeTask).join(', ')}`], {
            tasks: done,
          });
        }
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
        case 'tasks_create_many': {
          const listRes = validateTaskTreeRequest({
            ...(call.args.taskListId !== undefined ? { taskListId: call.args.taskListId } : {}),
          });
          if (!listRes.ok) return errText(listRes.error.message);
          if (listRes.value.kind !== 'single-list') return errText('taskListId is required');
          const taskListId = listRes.value.taskListId;
          const outline = parseTaskOutline(call.args.outline);
          if (!outline.ok) return errText(outline.error.message);
          const created: { readonly task: Task; readonly subtasks: Task[] }[] = [];
          const lines: string[] = [];
          const createdCount = (): number => created.reduce((n, c) => n + 1 + c.subtasks.length, 0);
          const failed = (title: string, message: string): McpToolResult =>
            errText(
              [
                `Created ${createdCount()} task(s), then failed on "${title}": ${message}. Nothing after it was created.`,
                ...lines,
              ].join('\n'),
            );
          for (const item of outline.value) {
            const previous = created.at(-1)?.task.id;
            const top = await gtasks.createTask({
              taskListId,
              title: item.title,
              ...(previous !== undefined ? { previous } : {}),
            });
            if (!top.ok) return failed(item.title, mapTaskApiError(top.error, taskListId, 'task-list').message);
            const entry: { readonly task: Task; readonly subtasks: Task[] } = { task: top.value, subtasks: [] };
            created.push(entry);
            lines.push(`- ${describeTask(top.value)}`);
            for (const title of item.subtasks) {
              const prevSub = entry.subtasks.at(-1)?.id;
              const sub = await gtasks.createTask({
                taskListId,
                title,
                parent: top.value.id,
                ...(prevSub !== undefined ? { previous: prevSub } : {}),
              });
              if (!sub.ok) return failed(title, mapTaskApiError(sub.error, taskListId, 'task-list').message);
              entry.subtasks.push(sub.value);
              lines.push(`  - ${describeTask(sub.value)}`);
            }
          }
          return okResult([`created ${createdCount()} task(s):`, ...lines], {
            tasks: created.map((c) => ({ ...c.task, subtasks: c.subtasks })),
          });
        }
        default:
          return call satisfies never;
      }
    },

    listTaskResources: async (cursor?: string, pageSize?: number): Promise<Result<TaskResourcePage, McpError>> => {
      const limit = pageSize ?? defaultPageSize;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        return err({ code: 'invalid_request', message: 'pageSize must be an integer between 1 and 100' });
      }

      let startListIndex = 0;
      let startTaskToken: string | undefined;
      if (cursor !== undefined) {
        const decoded = decodeResourceCursor(cursor);
        if (!decoded.ok) return decoded;
        startListIndex = decoded.value.l;
        startTaskToken = decoded.value.t;
      }

      const listsRes = await listAllTaskLists();
      if (!listsRes.ok) return listsRes;
      const lists = listsRes.value;

      const resources: TaskResourceItem[] = [];
      let nextCursor: string | undefined;

      for (let listIndex = startListIndex; listIndex < lists.length; listIndex++) {
        const list = lists[listIndex];
        if (!list) break;
        const remaining = limit - resources.length;
        if (remaining <= 0) {
          nextCursor = encodeResourceCursor({ l: listIndex });
          break;
        }

        const page = await gtasks.listTasks({
          taskListId: list.id,
          maxResults: remaining,
          showCompleted: false,
          showHidden: false,
          showDeleted: false,
          showAssigned: false,
          ...(listIndex === startListIndex && startTaskToken !== undefined ? { pageToken: startTaskToken } : {}),
        });
        if (!page.ok) {
          const mapped = mapTaskApiError(page.error, list.id, 'task-list');
          return err({ code: mapErrorCode(mapped.code), message: mapped.message });
        }

        for (const task of page.value.items) {
          resources.push({
            uri: formatTaskResourceUri(task.taskListId, task.id),
            name: task.title || '(Untitled task)',
            mimeType: 'text/plain',
          });
        }

        if (page.value.nextPageToken !== undefined) {
          nextCursor = encodeResourceCursor({ l: listIndex, t: page.value.nextPageToken });
          break;
        }

        if (resources.length >= limit) {
          if (listIndex + 1 < lists.length) {
            nextCursor = encodeResourceCursor({ l: listIndex + 1 });
          }
          break;
        }
      }

      return ok({
        resources,
        ...(nextCursor !== undefined ? { nextCursor } : {}),
      });
    },

    readTaskResource: async (uri: string): Promise<Result<TaskResourceContent, McpError>> => {
      const parsed = parseTaskResourceUri(uri);
      if (!parsed.ok) return parsed;
      const found = await gtasks.getTask(parsed.value.taskListId, parsed.value.taskId);
      if (!found.ok) {
        const mapped = mapTaskApiError(found.error, parsed.value.taskId);
        return err({ code: mapErrorCode(mapped.code), message: mapped.message });
      }
      return ok({
        uri,
        mimeType: 'text/plain',
        text: formatTaskDetail(found.value).join('\n'),
      });
    },
  };
};
