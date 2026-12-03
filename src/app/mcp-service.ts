import {
  DEFAULT_RESOURCE_PAGE_SIZE,
  type McpError,
  type McpToolResult,
  type TaskResourceContent,
  type TaskResourceItem,
  type TaskResourcePage,
} from '../mcp/nouns.ts';
import type { McpService } from '../mcp/ports.ts';
import { encodeResourceCursor, formatTaskResourceUri, isMutatingMcpTool } from '../mcp/queries.ts';
import { decodeResourceCursor, parseMcpToolCall, parseTaskResourceUri } from '../mcp/verbs.ts';
import { err, ok, type Result, type TaskListId } from '../shared/types.ts';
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
  validateCreateTaskListRequest,
  validateDeleteTaskListRequest,
  validateGetTaskListRequest,
  validateListTaskListsRequest,
  validateUpdateTaskListRequest,
} from '../tasklists/verbs.ts';
import { MAX_SEARCH_SCAN_PAGES, type Task } from '../tasks/nouns.ts';
import type {
  ClearTasksPort,
  CreateTaskPort,
  DeleteTaskPort,
  GetTaskPort,
  ListTasksPort,
  MoveTaskPort,
  UpdateTaskPort,
} from '../tasks/ports.ts';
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
  readonly readOnly?: boolean;
  readonly getAccessMode?: () => Promise<Result<'read-only' | 'read-write', string>>;
};

const okText = (lines: readonly string[]): McpToolResult => ({
  isError: false,
  text: lines.join('\n'),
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

/**
 * App-level MCP dispatcher linking `src/mcp/`, `src/tasklists/`, and `src/tasks/` over port interfaces.
 * Shared by the DD harness, MCP `stdio` server, and Streamable HTTP server.
 */
export const createMcpService = (options: CreateMcpServiceOptions): McpService => {
  const { gtasks } = options;
  const defaultPageSize = options.defaultResourcePageSize ?? DEFAULT_RESOURCE_PAGE_SIZE;

  const listAllTaskLists = async (): Promise<Result<readonly { readonly id: TaskListId }[], McpError>> => {
    const all: { readonly id: TaskListId }[] = [];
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

  return {
    callTool: async (name: string, rawArgs: unknown): Promise<McpToolResult> => {
      const parsed = parseMcpToolCall(name, rawArgs);
      if (!parsed.ok) {
        return errText(parsed.error.message);
      }
      const call = parsed.value;
      if (isMutatingMcpTool(call.tool)) {
        if (options.readOnly === true) {
          return errText(`Read-only mode is active: mutating operation "${call.tool}" is refused.`);
        }
        if (options.getAccessMode !== undefined) {
          const modeRes = await options.getAccessMode();
          if (!modeRes.ok) return errText(modeRes.error);
          if (modeRes.value === 'read-only') {
            return errText(`Read-only mode is active: mutating operation "${call.tool}" is refused.`);
          }
        }
      }
      switch (call.tool) {
        case 'tasklists_list': {
          const validated = validateListTaskListsRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const page = await gtasks.listTaskLists(validated.value);
          if (!page.ok) return errText(mapTaskListApiError(page.error).message);
          return okText(formatTaskListPage(page.value));
        }
        case 'tasklists_get': {
          const validated = validateGetTaskListRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const found = await gtasks.getTaskList(validated.value.taskListId);
          if (!found.ok) return errText(mapTaskListApiError(found.error, validated.value.taskListId).message);
          return okText(formatTaskListDetail(found.value));
        }
        case 'tasklists_create': {
          const validated = validateCreateTaskListRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const created = await gtasks.createTaskList(validated.value);
          if (!created.ok) return errText(mapTaskListApiError(created.error).message);
          return okText([`created ${created.value.title} (id: ${created.value.id})`]);
        }
        case 'tasklists_update': {
          const validated = validateUpdateTaskListRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const updated = await gtasks.updateTaskList(validated.value);
          if (!updated.ok) return errText(mapTaskListApiError(updated.error, validated.value.taskListId).message);
          return okText([`updated ${updated.value.title} (id: ${updated.value.id})`]);
        }
        case 'tasklists_delete': {
          const validated = validateDeleteTaskListRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const deleted = await gtasks.deleteTaskList(validated.value.taskListId);
          if (!deleted.ok) return errText(mapTaskListApiError(deleted.error, validated.value.taskListId).message);
          return okText([`deleted ${validated.value.taskListId}`]);
        }
        case 'tasks_list': {
          const validated = validateListTasksRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const req = validated.value;
          switch (req.kind) {
            case 'single-list': {
              const page = await gtasks.listTasks(req);
              if (!page.ok) return errText(mapTaskApiError(page.error, req.taskListId, 'task-list').message);
              return okText(formatTaskPage(page.value));
            }
            case 'all-lists': {
              const listsRes = await listAllTaskLists();
              if (!listsRes.ok) return errText(listsRes.error.message);
              const combined: Task[] = [];
              for (const list of listsRes.value) {
                const remaining = req.maxResults - combined.length;
                if (remaining <= 0) break;
                const page = await gtasks.listTasks({
                  ...req,
                  taskListId: list.id,
                  maxResults: remaining,
                });
                if (!page.ok) return errText(mapTaskApiError(page.error, list.id, 'task-list').message);
                combined.push(...page.value.items);
              }
              return okText(formatTaskPage({ items: combined }, { includeListId: true }));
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
          return okText(formatTaskDetail(found.value));
        }
        case 'tasks_search': {
          const validated = validateSearchTasksRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const req = validated.value;

          const collectInList = async (
            listId: TaskListId,
            remaining: number,
          ): Promise<Result<{ readonly items: readonly Task[]; readonly truncated: boolean }, string>> => {
            const matched: Task[] = [];
            let pageToken: string | undefined;
            let truncated = false;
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
              if (!matched.ok) return errText(matched.error);
              return okText(
                formatSearchResult({
                  query: req.query,
                  items: matched.value.items,
                  ...(matched.value.truncated ? { truncated: true } : {}),
                }),
              );
            }
            case 'all-lists': {
              const listsRes = await listAllTaskLists();
              if (!listsRes.ok) return errText(listsRes.error.message);
              const matched: Task[] = [];
              let truncated = false;
              for (const list of listsRes.value) {
                const remaining = req.maxResults - matched.length;
                if (remaining <= 0) break;
                const listMatches = await collectInList(list.id, remaining);
                if (!listMatches.ok) return errText(listMatches.error);
                matched.push(...listMatches.value.items);
                if (listMatches.value.truncated) truncated = true;
              }
              return okText(
                formatSearchResult(
                  { query: req.query, items: matched, ...(truncated ? { truncated: true } : {}) },
                  { includeListId: true },
                ),
              );
            }
            default:
              return req satisfies never;
          }
        }
        case 'tasks_create': {
          const validated = validateCreateTaskRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const created = await gtasks.createTask(validated.value);
          if (!created.ok)
            return errText(mapTaskApiError(created.error, validated.value.taskListId, 'task-list').message);
          return okText([`created ${created.value.title} (id: ${created.value.id})`]);
        }
        case 'tasks_update': {
          const validated = validateUpdateTaskRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const updated = await gtasks.updateTask(validated.value);
          if (!updated.ok) return errText(mapTaskApiError(updated.error, validated.value.taskId).message);
          return okText([`updated ${updated.value.title} (id: ${updated.value.id})`]);
        }
        case 'tasks_move': {
          const validated = validateMoveTaskRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const moved = await gtasks.moveTask(validated.value);
          if (!moved.ok) return errText(mapTaskApiError(moved.error, validated.value.taskId).message);
          return okText([
            `moved ${moved.value.id} list=${moved.value.taskListId} parent=${moved.value.parent ?? 'none'}`,
          ]);
        }
        case 'tasks_delete': {
          const validated = validateDeleteTaskRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const deleted = await gtasks.deleteTask(validated.value.taskListId, validated.value.taskId);
          if (!deleted.ok) return errText(mapTaskApiError(deleted.error, validated.value.taskId).message);
          return okText([`deleted ${validated.value.taskId}`]);
        }
        case 'tasks_clear': {
          const validated = validateClearTasksRequest(call.args);
          if (!validated.ok) return errText(validated.error.message);
          const cleared = await gtasks.clearTasks(validated.value.taskListId);
          if (!cleared.ok)
            return errText(mapTaskApiError(cleared.error, validated.value.taskListId, 'task-list').message);
          return okText([`cleared completed tasks from ${validated.value.taskListId}`]);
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
