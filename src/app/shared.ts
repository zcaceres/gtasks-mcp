import { err, ok, type Result } from '../shared/types.ts';
import { MAX_TASK_LIST_RESULTS, type TaskList, type TaskListError } from '../tasklists/nouns.ts';
import type { ListTaskListsPort } from '../tasklists/ports.ts';
import { mapTaskListApiError } from '../tasklists/verbs.ts';

export const MAX_TASK_LIST_SCAN_PAGES = 20;

export const TASK_LIST_SCAN_TRUNCATION_WARNING = `Warning: task list scan stopped at the ${MAX_TASK_LIST_SCAN_PAGES}-page (${MAX_TASK_LIST_SCAN_PAGES * MAX_TASK_LIST_RESULTS}-list) limit; additional task lists were not read.`;

export type AllTaskListsScan = {
  readonly items: readonly TaskList[];
  readonly truncated: boolean;
};

/**
 * Reads Task Lists page by page up to `MAX_TASK_LIST_SCAN_PAGES` pages of `MAX_TASK_LIST_RESULTS`,
 * reporting `truncated: true` when more pages remain so no read stops silently (D35).
 */
export const listAllTaskLists = async (
  listTaskListsPort: ListTaskListsPort,
): Promise<Result<AllTaskListsScan, TaskListError>> => {
  const all: TaskList[] = [];
  let pageToken: string | undefined;
  let truncated = false;
  for (let i = 0; i < MAX_TASK_LIST_SCAN_PAGES; i++) {
    const page = await listTaskListsPort({
      maxResults: MAX_TASK_LIST_RESULTS,
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
    if (!page.ok) return err(mapTaskListApiError(page.error));
    all.push(...page.value.items);
    if (page.value.nextPageToken === undefined) {
      truncated = false;
      break;
    }
    pageToken = page.value.nextPageToken;
    truncated = true;
  }
  return ok({ items: all, truncated });
};

/** Canonical refusal text when a mutating operation is blocked in `read-only` Access Mode (D30, I1). */
export const readOnlyRefusalMessage = (operation: string): string =>
  `Read-only mode is active: mutating operation "${operation}" is refused.`;
