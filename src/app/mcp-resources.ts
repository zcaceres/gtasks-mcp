import {
  DEFAULT_RESOURCE_PAGE_SIZE,
  type McpError,
  type TaskResourceContent,
  type TaskResourceItem,
  type TaskResourcePage,
} from '../mcp/nouns.ts';
import type { McpService } from '../mcp/ports.ts';
import { encodeResourceCursor, formatTaskResourceUri } from '../mcp/queries.ts';
import { decodeResourceCursor, parseTaskResourceUri } from '../mcp/verbs.ts';
import { err, ok, type Result } from '../shared/types.ts';
import { formatTaskDetail } from '../tasks/queries.ts';
import { mapTaskApiError } from '../tasks/verbs.ts';
import type { GTasksClientPorts } from './mcp-service.ts';
import { listAllTaskLists, TASK_LIST_SCAN_TRUNCATION_WARNING } from './shared.ts';

const mapErrorCode = (code: string): McpError['code'] => {
  if (code === 'not_found') return 'not_found';
  if (code === 'unauthorized') return 'unauthorized';
  if (code === 'invalid_request') return 'invalid_request';
  return 'upstream_error';
};

/** App-level MCP Task Resource handlers (`resources/list` pagination and O(1) `resources/read`) (D9, D25). */
export const createTaskResourceHandlers = (
  gtasks: Pick<GTasksClientPorts, 'listTaskLists' | 'listTasks' | 'getTask'>,
  defaultResourcePageSize: number = DEFAULT_RESOURCE_PAGE_SIZE,
  onWarning?: (message: string) => void,
): Pick<McpService, 'listTaskResources' | 'readTaskResource'> => ({
  listTaskResources: async (cursor?: string, pageSize?: number): Promise<Result<TaskResourcePage, McpError>> => {
    const limit = pageSize ?? defaultResourcePageSize;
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

    const listsRes = await listAllTaskLists(gtasks.listTaskLists);
    if (!listsRes.ok) {
      return err({ code: mapErrorCode(listsRes.error.code), message: listsRes.error.message });
    }
    if (listsRes.value.truncated) {
      onWarning?.(TASK_LIST_SCAN_TRUNCATION_WARNING);
    }
    const lists = listsRes.value.items;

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
});
