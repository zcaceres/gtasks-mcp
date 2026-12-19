import { err, type GTasksApiError, ok, type Result, type TaskListId } from '../shared/types.ts';
import { MAX_SEARCH_SCAN_PAGES, type SearchTasksRequest, type Task, type TaskSearchResult } from '../tasks/nouns.ts';
import type { ListTasksPort } from '../tasks/ports.ts';
import { filterTasksByQuery } from '../tasks/queries.ts';

/** Google refused to list one Task List during a search. */
export type SearchTasksError = { readonly taskListId: TaskListId; readonly error: GTasksApiError };

/**
 * Searches one Task List, or every list in order (D20, D61): reads each list page by page up to the scan cap, and stops
 * at maxResults matches. Whenever it stops with tasks left unread, it says why, so a short answer is never mistaken
 * for a complete one.
 */
export const searchTasks = async (
  req: SearchTasksRequest,
  lists: readonly { readonly id: TaskListId }[],
  listTasks: ListTasksPort,
): Promise<Result<TaskSearchResult, SearchTasksError>> => {
  const matched: Task[] = [];
  let scanCapped = false;
  const searchList = async (taskListId: TaskListId): Promise<Result<'read-all' | 'full', SearchTasksError>> => {
    let pageToken: string | undefined;
    for (let pageIdx = 0; pageIdx < MAX_SEARCH_SCAN_PAGES; pageIdx++) {
      const page = await listTasks({
        taskListId,
        maxResults: 100,
        showCompleted: req.includeCompleted,
        showHidden: req.includeCompleted,
        showDeleted: false,
        showAssigned: false,
        ...(pageToken !== undefined ? { pageToken } : {}),
      });
      if (!page.ok) return err({ taskListId, error: page.error });
      const remaining = req.maxResults - matched.length;
      const pageMatches = filterTasksByQuery(page.value.items, req.query, remaining + 1);
      matched.push(...pageMatches.slice(0, remaining));
      // Asking for one match more than fits tells whether this page holds more than are kept.
      if (pageMatches.length > remaining) return ok('full');
      if (page.value.nextPageToken === undefined) return ok('read-all');
      if (matched.length >= req.maxResults) return ok('full');
      pageToken = page.value.nextPageToken;
    }
    scanCapped = true;
    return ok('read-all');
  };

  const targets = req.kind === 'single-list' ? [{ id: req.taskListId }] : lists;
  let stoppedAtMax = false;
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (target === undefined) break;
    if (matched.length >= req.maxResults) {
      stoppedAtMax = true;
      break;
    }
    const outcome = await searchList(target.id);
    if (!outcome.ok) return outcome;
    if (outcome.value === 'full') {
      stoppedAtMax = true;
      break;
    }
  }
  const truncated = scanCapped ? 'scan-cap' : stoppedAtMax ? 'max-results' : undefined;
  return ok({ query: req.query, items: matched, ...(truncated !== undefined ? { truncated } : {}) });
};
